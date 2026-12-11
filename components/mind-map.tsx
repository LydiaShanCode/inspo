'use client';

import Link from 'next/link';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, Scan, Search, X } from 'lucide-react';
import { Entry } from '@/lib/types';
import { COLORS, NO_IMAGE, STYLES, UNSORTED, colorsFor, stylesFor } from '@/lib/facets';

// ---------------------------------------------------------------------------
// A "Canvas"-style map: one cluster of tiny thumbnails per group, scattered
// across a warm grey canvas, with hairline threads between related clusters.
// Every thumbnail is absolutely positioned in world space and moved only with
// CSS transforms, so Grid <-> Mass, hover and regrouping all animate cheaply.
// ---------------------------------------------------------------------------

type GroupKey = 'category' | 'color' | 'style';
type Mode = 'grid' | 'mass';

const GROUPINGS: { key: GroupKey; label: string }[] = [
  { key: 'category', label: 'Category' },
  { key: 'color', label: 'Colour' },
  { key: 'style', label: 'Style' },
];

/** Base tile size in world units (4:3), and the gap in grid mode. */
const CW = 48;
const CH = 36;
const GAP = 4;
/** A 2x2 "featured" tile is the base tile scaled up to span two cells. */
const BIG = (2 * CW + GAP) / CW;
/** Hover: the tile swells to about this many times its base size. */
const SWELL = 3.4;
const LABEL_H = 30;
const CLUSTER_PAD = 52;
const MIN_K = 0.08;
const MAX_K = 4;

interface Item {
  key: string;
  entry: Entry;
  cluster: number;
  /** Index inside its cluster (for the stagger). */
  idx: number;
  big: boolean;
  /** Grid centre and scale, relative to the cluster centre. */
  gx: number;
  gy: number;
  gs: number;
  /** Mass centre and scale, relative to the cluster centre. */
  mx: number;
  my: number;
  ms: number;
  /** Lowercased text the search runs against. */
  hay: string;
}

interface Cluster {
  id: string;
  label: string;
  swatch?: string;
  entries: Entry[];
  gridW: number;
  gridH: number;
  massR: number;
  /** Bounding box of the mass cloud, relative to the cluster centre. */
  mass: { left: number; top: number; w: number; h: number };
  x: number;
  y: number;
}

interface Thread {
  a: number;
  b: number;
  w: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hash(str: string) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function groupBy(entries: Entry[], keysOf: (e: Entry) => string[]) {
  const map = new Map<string, Entry[]>();
  for (const e of entries) {
    for (const k of keysOf(e)) {
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(e);
    }
  }
  return map;
}

function buildGroups(entries: Entry[], key: GroupKey) {
  if (key === 'category') {
    return [...groupBy(entries, (e) => [e.category]).entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([k, list]) => ({ id: `category:${k}`, label: k.toLowerCase(), entries: list, swatch: undefined as string | undefined }));
  }
  if (key === 'color') {
    const by = groupBy(entries, colorsFor);
    return [
      ...COLORS.filter((c) => by.has(c.name)).map((c) => ({
        id: `color:${c.name}`,
        label: c.label.toLowerCase(),
        entries: by.get(c.name)!,
        swatch: c.swatch as string | undefined,
      })),
      ...(by.has(NO_IMAGE) ? [{ id: `color:${NO_IMAGE}`, label: 'no image', entries: by.get(NO_IMAGE)!, swatch: undefined }] : []),
    ];
  }
  const by = groupBy(entries, stylesFor);
  return [
    ...STYLES.filter((s) => by.has(s.name))
      .map((s) => ({ id: `style:${s.name}`, label: s.name.toLowerCase(), entries: by.get(s.name)!, swatch: undefined as string | undefined }))
      .sort((a, b) => b.entries.length - a.entries.length),
    ...(by.has(UNSORTED) ? [{ id: `style:${UNSORTED}`, label: 'unsorted', entries: by.get(UNSORTED)!, swatch: undefined }] : []),
  ];
}

/** Grid: pack 2x2 featured tiles first, then 1x1 tiles, first-fit, row-major. */
function packGrid(n: number, bigs: number) {
  const cells = n + bigs * 3;
  let cols = Math.max(bigs > 0 ? 2 : 1, Math.round(Math.sqrt((cells * (CH + GAP)) / (CW + GAP))));
  cols = Math.min(cols, Math.max(1, cells));
  const occ: boolean[][] = [];
  const taken = (r: number, c: number) => !!occ[r]?.[c];
  const take = (r: number, c: number) => {
    (occ[r] ??= [])[c] = true;
  };
  const out: { c: number; r: number }[] = [];
  for (let i = 0; i < n; i++) {
    const big = i < bigs;
    let placed = false;
    for (let r = 0; !placed; r++) {
      for (let c = 0; c < cols && !placed; c++) {
        if (big) {
          if (c + 1 >= cols || taken(r, c) || taken(r, c + 1) || taken(r + 1, c) || taken(r + 1, c + 1)) continue;
          take(r, c);
          take(r, c + 1);
          take(r + 1, c);
          take(r + 1, c + 1);
        } else {
          if (taken(r, c)) continue;
          take(r, c);
        }
        out.push({ c, r });
        placed = true;
      }
    }
  }
  const rows = occ.length;
  const usedCols = Math.min(cols, n === 1 ? 1 : cols);
  return {
    cells: out,
    w: usedCols * (CW + GAP) - GAP,
    h: rows * (CH + GAP) - GAP,
  };
}

function haystack(e: Entry) {
  return [e.title, e.category, e.note ?? '', ...e.tags, ...colorsFor(e), ...stylesFor(e)].join(' ').toLowerCase();
}

function buildLayout(entries: Entry[], key: GroupKey, aspect: number) {
  const groups = buildGroups(entries, key);
  const items: Item[] = [];
  const seen = new Map<string, number>();

  const clusters: Cluster[] = groups.map((g, ci) => {
    // Covers first so the featured tiles and the cloud's centre have images.
    const ordered = [...g.entries.filter((e) => e.images[0]), ...g.entries.filter((e) => !e.images[0])];
    const n = ordered.length;
    const withImg = g.entries.filter((e) => e.images[0]).length;
    const bigs = n >= 9 ? Math.min(withImg, 6, Math.max(1, Math.round(n / 16))) : 0;
    const grid = packGrid(n, bigs);

    // Mass: a sunflower cloud, bigger tiles near the middle, loose jitter.
    const spacing = Math.sqrt((CW * CH * 0.5) / Math.PI);
    const rMax = spacing * Math.sqrt(n + 3 * bigs) + CW * 0.35;

    ordered.forEach((e, i) => {
      const big = i < bigs;
      const cell = grid.cells[i];
      const span = big ? 2 : 1;
      const gx = cell.c * (CW + GAP) + (span * (CW + GAP) - GAP) / 2 - grid.w / 2;
      const gy = cell.r * (CH + GAP) + (span * (CH + GAP) - GAP) / 2 - grid.h / 2;

      const h1 = hash(e.id + g.id);
      const h2 = hash(g.id + e.id + 'm');
      const slot = big ? i * 2 : i + bigs * 3;
      const r = spacing * Math.sqrt(slot + 0.5);
      const a = slot * 2.39996323 + (h1 - 0.5) * 0.9;
      const jr = (h2 - 0.5) * spacing * 0.8;
      const mx = Math.cos(a) * (r + jr);
      const my = Math.sin(a) * (r + jr) * 0.92;
      const t = Math.min(1, r / Math.max(rMax, 1));
      const ms = (big ? 1.5 : 1) * (1.02 - 0.36 * t + (h1 - 0.5) * 0.16);

      const occ = seen.get(e.id) ?? 0;
      seen.set(e.id, occ + 1);
      items.push({
        key: `${e.id}#${occ}`,
        entry: e,
        cluster: ci,
        idx: i,
        big,
        gx,
        gy,
        gs: big ? BIG : 1,
        mx,
        my,
        ms,
        hay: '',
      });
    });

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = items.length - n; k < items.length; k++) {
      const it = items[k];
      x0 = Math.min(x0, it.mx - (CW * it.ms) / 2);
      x1 = Math.max(x1, it.mx + (CW * it.ms) / 2);
      y0 = Math.min(y0, it.my - (CH * it.ms) / 2);
      y1 = Math.max(y1, it.my + (CH * it.ms) / 2);
    }
    return {
      id: g.id,
      label: g.label,
      swatch: g.swatch,
      entries: g.entries,
      gridW: grid.w,
      gridH: grid.h,
      massR: Math.max(x1 - x0, y1 - y0) / 2,
      mass: { left: x0, top: y0, w: x1 - x0, h: y1 - y0 },
      x: 0,
      y: 0,
    };
  });

  // Threads: tag similarity (cosine of tag counts) plus shared entries.
  const tagVecs = clusters.map((c) => {
    const m = new Map<string, number>();
    for (const e of c.entries) for (const t of e.tags) m.set(t, (m.get(t) ?? 0) + 1);
    return m;
  });
  const norms = tagVecs.map((m) => Math.sqrt([...m.values()].reduce((a, v) => a + v * v, 0)) || 1);
  const idSets = clusters.map((c) => new Set(c.entries.map((e) => e.id)));
  const sim = (i: number, j: number) => {
    let dot = 0;
    const [small, big] = tagVecs[i].size < tagVecs[j].size ? [tagVecs[i], tagVecs[j]] : [tagVecs[j], tagVecs[i]];
    for (const [t, v] of small) dot += v * (big.get(t) ?? 0);
    const cos = dot / (norms[i] * norms[j]);
    let shared = 0;
    for (const id of idSets[i]) if (idSets[j].has(id)) shared++;
    const ov = shared / Math.max(1, Math.min(idSets[i].size, idSets[j].size));
    return 0.65 * cos + 0.35 * ov;
  };
  const threads: Thread[] = [];
  const have = new Set<string>();
  for (let i = 0; i < clusters.length; i++) {
    const ranked = clusters
      .map((_, j) => ({ j, w: j === i ? -1 : sim(i, j) }))
      .filter((x) => x.w > 0.06)
      .sort((a, b) => b.w - a.w)
      .slice(0, 2);
    for (const { j, w } of ranked) {
      const k = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (have.has(k)) continue;
      have.add(k);
      threads.push({ a: Math.min(i, j), b: Math.max(i, j), w });
    }
  }

  // Constellation: start on a golden-angle spiral, then relax. Boxes push
  // apart, a soft pull keeps them together (weaker along the wide axis of the
  // screen), and threads pull related clusters a little closer.
  // Labels keep a readable screen size, so at overview zoom they are wide in
  // world units; reserve room for them (about 12 world units per character).
  const boxes = clusters.map((c) => ({
    w: Math.max(c.gridW, c.massR * 2, (c.label.length + String(c.entries.length).length + 2) * 12) + CLUSTER_PAD,
    h: Math.max(c.gridH, c.massR * 2) + LABEL_H + CLUSTER_PAD,
  }));
  const order = clusters.map((_, i) => i).sort((a, b) => clusters[b].entries.length - clusters[a].entries.length);
  const pos = clusters.map(() => ({ x: 0, y: 0 }));
  const avg = boxes.reduce((a, b) => a + Math.max(b.w, b.h), 0) / Math.max(1, boxes.length);
  order.forEach((ci, rank) => {
    const a = rank * 2.39996323 + hash(clusters[ci].id) * 0.6;
    const r = avg * 0.62 * Math.sqrt(rank);
    pos[ci] = { x: Math.cos(a) * r * Math.sqrt(aspect), y: Math.sin(a) * r / Math.sqrt(aspect) };
  });
  const ax = 1 / aspect;
  const ay = aspect;
  for (let it = 0; it < 420; it++) {
    const settle = it > 300;
    if (!settle) {
      for (let i = 0; i < pos.length; i++) {
        pos[i].x -= pos[i].x * 0.03 * ax;
        pos[i].y -= pos[i].y * 0.03 * ay;
      }
      for (const t of threads) {
        const dx = pos[t.b].x - pos[t.a].x;
        const dy = pos[t.b].y - pos[t.a].y;
        const f = 0.012 * Math.min(1, t.w * 2);
        pos[t.a].x += dx * f;
        pos[t.a].y += dy * f;
        pos[t.b].x -= dx * f;
        pos[t.b].y -= dy * f;
      }
    }
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const dx = pos[j].x - pos[i].x;
        const dy = pos[j].y - pos[i].y;
        const ox = (boxes[i].w + boxes[j].w) / 2 - Math.abs(dx);
        const oy = (boxes[i].h + boxes[j].h) / 2 - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        if (ox < oy) {
          const s = (dx >= 0 ? 1 : -1) * ox * 0.5;
          pos[i].x -= s;
          pos[j].x += s;
        } else {
          const s = (dy >= 0 ? 1 : -1) * oy * 0.5;
          pos[i].y -= s;
          pos[j].y += s;
        }
      }
    }
  }
  clusters.forEach((c, i) => {
    c.x = Math.round(pos[i].x);
    c.y = Math.round(pos[i].y);
  });

  for (const it of items) it.hay = haystack(it.entry);
  return { clusters, items, threads };
}

function footprint(c: Cluster, mode: Mode) {
  if (mode === 'mass') return { left: c.x + c.mass.left, top: c.y + c.mass.top, w: c.mass.w, h: c.mass.h };
  return { left: c.x - c.gridW / 2, top: c.y - c.gridH / 2, w: c.gridW, h: c.gridH };
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

// ---------------------------------------------------------------------------

interface Camera {
  x: number;
  y: number;
  k: number;
}

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

export function MindMap({ entries }: { entries: Entry[] }) {
  const [group, setGroup] = useState<GroupKey>('category');
  const [mode, setMode] = useState<Mode>('grid');
  const [query, setQuery] = useState('');
  const [hover, setHover] = useState<string | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const [morphing, setMorphing] = useState(false);
  // Keep a hovered tile above its neighbours until it has shrunk back.
  const liftTimer = useRef<number | undefined>(undefined);
  const setHoverLifted = useCallback((key: string | null) => {
    setHover(key);
    window.clearTimeout(liftTimer.current);
    if (key) setLifted(key);
    else liftTimer.current = window.setTimeout(() => setLifted(null), 320);
  }, []);
  const reduced = useReducedMotion();

  const viewportRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [aspect, setAspect] = useState(1.5);
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, k: 0.6 });
  const [animating, setAnimating] = useState(false);
  const camRef = useRef(cam);
  useLayoutEffect(() => {
    camRef.current = cam;
  }, [cam]);
  const modeRef = useRef(mode);
  const groupRef = useRef(group);
  useLayoutEffect(() => {
    modeRef.current = mode;
    groupRef.current = group;
  }, [mode, group]);

  // Measure the viewport once before laying out, so the constellation
  // spreads along the screen's long side (tall on a phone, wide on desktop).
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const a = el.clientWidth / Math.max(1, el.clientHeight);
    setAspect(a < 0.85 ? 0.6 : a > 1.25 ? 1.6 : 1);
  }, []);

  const layout = useMemo(() => buildLayout(entries, group, aspect), [entries, group, aspect]);
  const { clusters, items, threads } = layout;

  // --- Search -------------------------------------------------------------
  const tokens = useMemo(
    () => query.toLowerCase().split(/\s+/).map((t) => t.trim()).filter(Boolean),
    [query],
  );
  const matches = useMemo(() => {
    if (!tokens.length) return null;
    const s = new Set<string>();
    for (const it of items) if (tokens.every((t) => it.hay.includes(t))) s.add(it.key);
    return s;
  }, [items, tokens]);
  const matchCounts = useMemo(() => {
    if (!matches) return null;
    const c = clusters.map(() => 0);
    for (const it of items) if (matches.has(it.key)) c[it.cluster]++;
    return c;
  }, [matches, items, clusters]);
  const matchedEntries = useMemo(() => {
    if (!matches) return null;
    return new Set(items.filter((it) => matches.has(it.key)).map((it) => it.entry.id)).size;
  }, [matches, items]);

  // --- Camera -------------------------------------------------------------
  const flyTo = useCallback(
    (next: Camera) => {
      if (reduced) {
        setCam(next);
        return;
      }
      setAnimating(true);
      setCam(next);
      window.setTimeout(() => setAnimating(false), 560);
    },
    [reduced],
  );

  const fit = useCallback(
    (animate = true, m: Mode = mode) => {
      const el = viewportRef.current;
      if (!el || !clusters.length) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const c of clusters) {
        const f = footprint(c, m);
        x0 = Math.min(x0, f.left);
        y0 = Math.min(y0, f.top - LABEL_H);
        x1 = Math.max(x1, f.left + f.w);
        y1 = Math.max(y1, f.top + f.h);
      }
      const w = el.clientWidth;
      const h = el.clientHeight;
      const padX = w < 640 ? 20 : 64;
      const padTop = w < 640 ? 64 : 72;
      const padBottom = w < 640 ? 64 : 64;
      const k = clampK(Math.min((w - padX * 2) / (x1 - x0), (h - padTop - padBottom) / (y1 - y0), 1.4));
      const next = {
        k,
        x: w / 2 - ((x0 + x1) / 2) * k,
        y: padTop + (h - padTop - padBottom) / 2 - ((y0 + y1) / 2) * k,
      };
      if (animate) flyTo(next);
      else setCam(next);
    },
    [clusters, mode, flyTo],
  );

  // Fit when the layout changes (first load, regrouping).
  const firstFit = useRef(true);
  useLayoutEffect(() => {
    fit(!firstFit.current);
    firstFit.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  // Refit on real resizes only (iOS fires resize as its toolbars slide).
  useEffect(() => {
    let lastW = viewportRef.current?.clientWidth ?? 0;
    const onResize = () => {
      const w = viewportRef.current?.clientWidth ?? 0;
      if (Math.abs(w - lastW) < 2) return;
      lastW = w;
      fit(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fit]);

  const zoomAt = useCallback((px: number, py: number, k: number, animate: boolean) => {
    const c = camRef.current;
    const nk = clampK(k);
    const next = { k: nk, x: px - ((px - c.x) / c.k) * nk, y: py - ((py - c.y) / c.k) * nk };
    if (animate) flyTo(next);
    else setCam(next);
  }, [flyTo]);

  const zoomBy = useCallback(
    (f: number) => {
      const el = viewportRef.current;
      if (!el) return;
      zoomAt(el.clientWidth / 2, el.clientHeight / 2, camRef.current.k * f, true);
    },
    [zoomAt],
  );

  // Wheel / trackpad: pinch (ctrlKey) or wheel zooms, two-finger scroll pans.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      setCam((c) => {
        if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.5) {
          return { ...c, x: c.x - e.deltaX, y: c.y - e.deltaY };
        }
        const k = clampK(c.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
        return { k, x: px - ((px - c.x) / c.k) * k, y: py - ((py - c.y) / c.k) * k };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Pointer pan + two-finger pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    kind: 'pan' | 'pinch';
    moved: boolean;
    sx: number;
    sy: number;
    cam: Camera;
    dist?: number;
    wx?: number;
    wy?: number;
  } | null>(null);

  const startGesture = () => {
    const pts = [...pointers.current.values()];
    const rect = viewportRef.current!.getBoundingClientRect();
    const moved = gesture.current?.moved ?? false;
    if (pts.length >= 2) {
      const [a, b] = pts;
      const mx = (a.x + b.x) / 2 - rect.left;
      const my = (a.y + b.y) / 2 - rect.top;
      const c = camRef.current;
      gesture.current = {
        kind: 'pinch',
        moved: true,
        sx: mx,
        sy: my,
        cam: c,
        dist: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)),
        wx: (mx - c.x) / c.k,
        wy: (my - c.y) / c.k,
      };
    } else if (pts.length === 1) {
      gesture.current = { kind: 'pan', moved, sx: pts[0].x, sy: pts[0].y, cam: camRef.current };
    } else {
      gesture.current = null;
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) gesture.current = null;
    startGesture();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.kind === 'pan') {
      const dx = e.clientX - g.sx;
      const dy = e.clientY - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < 5) return;
      if (!g.moved) {
        try {
          viewportRef.current?.setPointerCapture(e.pointerId);
        } catch {}
        setHoverLifted(null);
      }
      g.moved = true;
      setCam({ ...g.cam, x: g.cam.x + dx, y: g.cam.y + dy });
    } else {
      const pts = [...pointers.current.values()];
      if (pts.length < 2) return;
      const [a, b] = pts;
      const rect = viewportRef.current!.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - rect.left;
      const my = (a.y + b.y) / 2 - rect.top;
      const k = clampK(g.cam.k * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist!));
      setCam({ k, x: mx - g.wx! * k, y: my - g.wy! * k });
    }
  };
  const endPointer = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size === 0) {
      gesture.current = null;
      if (g?.moved && e.type === 'pointerup') {
        // Swallow the click that follows a drag so tiles don't open.
        const stop = (ev: MouseEvent) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        window.addEventListener('click', stop, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
      }
    } else {
      startGesture();
    }
  };

  // --- Mode toggle (with a short window where the stagger applies) ---------
  const morphTimer = useRef<number | undefined>(undefined);
  const startMorph = useCallback(() => {
    setHoverLifted(null);
    setMorphing(true);
    window.clearTimeout(morphTimer.current);
    morphTimer.current = window.setTimeout(() => setMorphing(false), 1300);
  }, [setHoverLifted]);
  const switchMode = useCallback(
    (m: Mode) => {
      if (modeRef.current === m) return;
      modeRef.current = m;
      startMorph();
      setMode(m);
    },
    [startMorph],
  );
  const switchGroup = useCallback(
    (g: GroupKey) => {
      if (groupRef.current === g) return;
      groupRef.current = g;
      startMorph();
      setGroup(g);
    },
    [startMorph],
  );

  // --- Keyboard -------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.key === 'Escape') {
        if (typing) (target as HTMLInputElement).blur();
        if (query) setQuery('');
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === '0') {
        fit(true);
      } else if (e.key === 'v' || e.key === 'V') {
        switchMode(mode === 'grid' ? 'mass' : 'grid');
      } else if (e.key === 's' || e.key === 'S') {
        const i = GROUPINGS.findIndex((g) => g.key === group);
        switchGroup(GROUPINGS[(i + 1) % GROUPINGS.length].key);
      } else if (e.key === '+' || e.key === '=') {
        zoomBy(1.25);
      } else if (e.key === '-' || e.key === '_') {
        zoomBy(0.8);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fit, mode, group, query, switchMode, switchGroup, zoomBy]);

  // --- Positions ------------------------------------------------------------
  const hoverItem = hover ? items.find((it) => it.key === hover) ?? null : null;

  const positions = useMemo(() => {
    const out = new Map<string, { x: number; y: number; s: number }>();
    for (const it of items) {
      const c = clusters[it.cluster];
      out.set(
        it.key,
        mode === 'grid'
          ? { x: c.x + it.gx, y: c.y + it.gy, s: it.gs }
          : { x: c.x + it.mx, y: c.y + it.my, s: it.ms },
      );
    }
    if (!hoverItem) return out;
    // Swell the hovered tile and let its cluster-mates flow aside.
    const h = out.get(hoverItem.key)!;
    const hw = (CW * SWELL) / 2;
    const hh = (CH * SWELL) / 2;
    out.set(hoverItem.key, { ...h, s: SWELL });
    for (const it of items) {
      if (it.cluster !== hoverItem.cluster || it.key === hoverItem.key) continue;
      const p = out.get(it.key)!;
      let dx = p.x - h.x;
      let dy = p.y - h.y;
      const e = Math.hypot(dx / hw, dy / hh);
      const reach = 2.1;
      if (e >= reach) continue;
      if (e < 1e-3) {
        const a = hash(it.key) * Math.PI * 2;
        dx = Math.cos(a);
        dy = Math.sin(a);
      }
      const len = Math.hypot(dx, dy) || 1;
      const f = (reach - e) / reach;
      const push = f * f * hw * 0.95 + f * 6;
      out.set(it.key, {
        x: p.x + (dx / len) * push,
        y: p.y + (dy / len) * push * 0.85,
        s: p.s * (1 - 0.22 * f),
      });
    }
    return out;
  }, [items, clusters, mode, hoverItem]);

  const onHover = useCallback(
    (key: string | null) => {
      if (key && gesture.current?.moved) return;
      setHoverLifted(key);
    },
    [setHoverLifted],
  );

  // --- Render ------------------------------------------------------------------
  const hoverPos = hoverItem ? positions.get(hoverItem.key) : null;
  const total = entries.length;

  return (
    <div className="absolute inset-0 bg-[#f2f2f0] text-neutral-900">
      <div
        ref={viewportRef}
        className="absolute inset-0 overflow-hidden cursor-grab active:cursor-grabbing touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setHoverLifted(null);
        }}
      >
        <div
          className={`cv-world absolute left-0 top-0 origin-top-left ${
            animating ? 'transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none' : ''
          }`}
          style={{
            transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`,
            ['--k' as string]: cam.k,
          }}
        >
          {/* Threads */}
          <svg className="absolute left-0 top-0 overflow-visible pointer-events-none" width="1" height="1" aria-hidden="true">
            {threads.map((t) => {
              const a = clusters[t.a];
              const b = clusters[t.b];
              const dim = matchCounts && (matchCounts[t.a] === 0 || matchCounts[t.b] === 0);
              return (
                <line
                  key={`${a.id}-${b.id}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke="#1c1c1a"
                  strokeOpacity={dim ? 0.05 : 0.13 + Math.min(0.12, t.w * 0.2)}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  className="transition-[stroke-opacity] duration-300"
                />
              );
            })}
          </svg>

          {/* Labels */}
          {clusters.map((c, i) => {
            const f = footprint(c, mode);
            const count = matchCounts ? matchCounts[i] : null;
            return (
              <button
                key={c.id}
                type="button"
                className="cv-label absolute left-0 top-0 whitespace-nowrap text-left"
                style={{
                  transform: `translate(${f.left}px, ${f.top - 6}px) translateY(-100%)`,
                  opacity: count === 0 ? 0.35 : 1,
                  transitionDelay: morphing && !reduced ? `${Math.min(i * 25, 300)}ms` : '0ms',
                }}
                onClick={() => {
                  const el = viewportRef.current;
                  if (!el) return;
                  const k = clampK(Math.min((el.clientWidth - 48) / (f.w + 40), (el.clientHeight - 140) / (f.h + 60), 2.2));
                  flyTo({ k, x: el.clientWidth / 2 - c.x * k, y: el.clientHeight / 2 + 20 - c.y * k });
                }}
                title={`Zoom to ${c.label}`}
              >
                <span className="cv-label-text inline-flex items-baseline gap-[0.45em] text-neutral-800 hover:text-black">
                  {c.swatch && (
                    <span
                      className="inline-block w-[0.6em] h-[0.6em] rounded-full self-center ring-1 ring-black/10"
                      style={{ background: c.swatch }}
                    />
                  )}
                  <span>{c.label}</span>
                  <span className="text-neutral-400 tabular-nums">
                    {count !== null ? `${count}/${c.entries.length}` : c.entries.length}
                  </span>
                </span>
              </button>
            );
          })}

          {/* Thumbnails */}
          {items.map((it) => {
            const p = positions.get(it.key)!;
            const ghost = matches ? !matches.has(it.key) : false;
            const delay = morphing && !reduced ? Math.min(it.idx * 6, 320) + Math.min(it.cluster * 30, 240) : 0;
            return (
              <Thumb
                key={it.key}
                itemKey={it.key}
                entry={it.entry}
                x={p.x}
                y={p.y}
                s={p.s}
                ghost={ghost}
                lifted={lifted === it.key}
                hovered={hover === it.key}
                delay={delay}
                slow={morphing}
                onHover={onHover}
              />
            );
          })}

          {/* Caption under the hovered tile */}
          {hoverItem && hoverPos && (
            <div
              className="cv-caption absolute left-0 top-0 pointer-events-none"
              style={{ transform: `translate(${hoverPos.x}px, ${hoverPos.y + (CH * SWELL) / 2 + 6}px)` }}
            >
              <span className="cv-caption-text block -translate-x-1/2 max-w-[24em] truncate rounded-[4px] bg-neutral-900/90 text-white px-[0.6em] py-[0.25em]">
                {hoverItem.entry.title}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Top: search + Grid/Mass */}
      <div className="absolute inset-x-0 top-0 z-30 flex items-center gap-2 p-3 sm:p-4 pointer-events-none">
        <label className="pointer-events-auto flex items-center gap-2 h-8 px-3 rounded-full bg-white/80 backdrop-blur border border-black/[0.06] text-[12px] text-neutral-500 flex-1 min-w-0 sm:flex-none sm:w-64 focus-within:bg-white focus-within:border-black/10">
          <Search className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            aria-label="Search the map"
            className="flex-1 min-w-0 bg-transparent outline-none text-neutral-900 placeholder:text-neutral-400 text-[16px] sm:text-[12px]"
          />
          {query ? (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="text-neutral-400 hover:text-neutral-900">
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="hidden sm:inline text-[10px] text-neutral-400 font-sans border border-black/10 rounded px-1 leading-4">/</kbd>
          )}
        </label>
        <div className="pointer-events-auto shrink-0 sm:absolute sm:left-1/2 sm:-translate-x-1/2">
          <Segmented
            value={mode}
            onChange={(v) => switchMode(v as Mode)}
            options={[
              { value: 'grid', label: 'Grid' },
              { value: 'mass', label: 'Mass' },
            ]}
            title="Grid or mass (v)"
          />
        </div>
      </div>

      {/* Bottom left: grouping + status */}
      <div className="absolute left-3 sm:left-4 bottom-3 sm:bottom-4 z-30 flex flex-col items-start gap-1.5">
        <Segmented
          value={group}
          onChange={(v) => switchGroup(v as GroupKey)}
          options={GROUPINGS.map((g) => ({ value: g.key, label: g.label }))}
          title="Group by (s)"
        />
        <p className="hidden sm:block pl-1 text-[10px] text-neutral-400 tabular-nums">
          {matchedEntries !== null ? `${matchedEntries} of ${total} saves match` : `${total} saves · ${clusters.length} groups`}
          <span className="hidden md:inline"> · / search · 0 fit · v grid/mass · s group</span>
        </p>
      </div>

      {/* Bottom right: zoom */}
      <div className="absolute right-3 sm:right-4 bottom-3 sm:bottom-4 z-30 flex items-center h-8 rounded-full bg-white/80 backdrop-blur border border-black/[0.06] text-neutral-500">
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(0.8)} className="h-8 w-8 flex items-center justify-center hover:text-neutral-900">
          <Minus className="w-3.5 h-3.5" />
        </button>
        <span className="hidden sm:inline w-10 text-center text-[11px] tabular-nums">{Math.round(cam.k * 100)}%</span>
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)} className="h-8 w-8 flex items-center justify-center hover:text-neutral-900">
          <Plus className="w-3.5 h-3.5" />
        </button>
        <button type="button" aria-label="Fit to screen (0)" title="Fit (0)" onClick={() => fit(true)} className="h-8 w-8 flex items-center justify-center hover:text-neutral-900 border-l border-black/[0.06]">
          <Scan className="w-3.5 h-3.5" />
        </button>
      </div>

      {matchedEntries === 0 && (
        <p className="absolute left-1/2 top-16 -translate-x-1/2 z-20 text-[11px] text-neutral-400 pointer-events-none">
          Nothing matches “{query}”
        </p>
      )}
    </div>
  );
}

function Segmented({
  value,
  onChange,
  options,
  title,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  title?: string;
}) {
  return (
    <div className="flex items-center h-8 p-[3px] rounded-full bg-white/80 backdrop-blur border border-black/[0.06]" role="group" title={title}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-full px-3 rounded-full text-[11px] transition-colors ${
            value === o.value ? 'bg-neutral-900 text-white' : 'text-neutral-500 hover:text-neutral-900'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const Thumb = memo(function Thumb({
  itemKey,
  entry,
  x,
  y,
  s,
  ghost,
  lifted,
  hovered,
  delay,
  slow,
  onHover,
}: {
  itemKey: string;
  entry: Entry;
  x: number;
  y: number;
  s: number;
  ghost: boolean;
  lifted: boolean;
  hovered: boolean;
  delay: number;
  slow: boolean;
  onHover: (key: string | null) => void;
}) {
  const [broken, setBroken] = useState(false);
  const src = entry.thumb ?? entry.images[0];
  const showImg = !!src && !broken;
  return (
    <Link
      href={`/entry/${entry.id}`}
      prefetch={false}
      title={entry.title}
      draggable={false}
      aria-label={entry.title}
      tabIndex={ghost ? -1 : 0}
      className={`cv-thumb ${slow ? 'cv-slow' : ''} ${ghost ? 'cv-ghost' : ''} ${hovered ? 'cv-hovered' : ''}`}
      style={{
        transform: `translate(${x - CW / 2}px, ${y - CH / 2}px) scale(${s})`,
        transitionDelay: `${delay}ms`,
        zIndex: lifted ? 50 : undefined,
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') onHover(itemKey);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') onHover(null);
      }}
      onFocus={() => onHover(itemKey)}
      onBlur={() => onHover(null)}
    >
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
          className="cv-img"
        />
      ) : (
        <span className="cv-text">
          <span>{entry.title}</span>
        </span>
      )}
    </Link>
  );
});
