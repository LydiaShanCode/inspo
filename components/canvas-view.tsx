'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Maximize, Minus, Moon, PanelLeft, Plus, Search, Sun, X } from 'lucide-react';
import { Entry } from '@/lib/types';
import { COLORS, NO_IMAGE, STYLES, UNSORTED, colorsFor, stylesFor } from '@/lib/facets';

// ---------------------------------------------------------------------------
// A dark, zoomable canvas: every save is a small tile, saves are packed into
// one block per group (category / colour / style), and thin threads join the
// blocks whose saves share the most tags. Blocks can be packed grids or loose
// "mass" clouds. Drawn on a single <canvas> for speed.
// ---------------------------------------------------------------------------

type GroupBy = 'category' | 'color' | 'style';
type View = 'grid' | 'mass';

interface Rect { x: number; y: number; w: number; h: number }

interface Tile {
  e: Entry;
  block: Block;
  big: boolean;
  G: Rect; // block-local, grid view
  M: Rect; // block-local, mass view
  ripple: number; // 0 (block centre) .. 1 (edge): when it joins a morph
  // fluid hover springs
  s: number; vs: number; ox: number; oy: number; vx: number; vy: number;
  // mass drift
  w1: number; w2: number; p1: number; p2: number;
  // computed each frame (world space)
  r: Rect;
  match: number; // eased search match, 0..1
}

interface Block {
  id: string;
  label: string;
  swatch?: string;
  tiles: Tile[];
  G: { w: number; h: number };
  M: { w: number; h: number };
  w: number; h: number;
  x: number; y: number; vx: number; vy: number;
  labelW: number;
}

interface Thread { a: Block; b: Block; w: number }

const CW = 40, CH = 25, GAP = 3;
const MW = 26, MH = 16.25;
const PAD = 54;
const GENERIC_TAGS = new Set(['arena', 'reference', 'inspiration', 'inspo', 'resource', 'resources', 'design', 'web-design', 'website-designs-that-make-me-go-wow']);

const PALETTES = {
  dark: { bg: '#0a0a0a', ground: '#0a0a0a', empty: '#171717', ink: '#ededed', mute: 'rgba(237,237,237,.38)', thread: '255,255,255', shade: 'rgba(0,0,0,.65)', tileText: 'rgba(237,237,237,.55)' },
  light: { bg: '#f4f4f1', ground: '#f4f4f1', empty: '#e4e4df', ink: '#151515', mute: 'rgba(21,21,21,.42)', thread: '0,0,0', shade: 'rgba(40,36,20,.25)', tileText: 'rgba(21,21,21,.55)' },
};

function hash(str: string) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// --- grouping ---------------------------------------------------------------

function groupEntries(entries: Entry[], by: GroupBy) {
  const groups = new Map<string, Entry[]>();
  const keyOf = (e: Entry) => (by === 'category' ? e.category : by === 'color' ? colorsFor(e)[0] : stylesFor(e)[0]);
  for (const e of entries) {
    const k = keyOf(e);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(e);
  }
  const meta = (k: string) => {
    if (by === 'color') {
      const c = COLORS.find((c) => c.name === k);
      return { label: k === NO_IMAGE ? 'No image' : c?.label ?? k, swatch: c?.swatch };
    }
    return { label: k };
  };
  const order = (k: string) =>
    by === 'color' ? (k === NO_IMAGE ? 99 : COLORS.findIndex((c) => c.name === k)) : by === 'style' ? (k === UNSORTED ? 99 : STYLES.findIndex((s) => s.name === k)) : 0;
  return [...groups.entries()]
    .sort((a, b) => order(a[0]) - order(b[0]) || b[1].length - a[1].length)
    .map(([k, list]) => ({ id: k, ...meta(k), entries: list }));
}

// --- layout -----------------------------------------------------------------

function packGrid(tiles: Tile[]) {
  const cells = tiles.reduce((n, t) => n + (t.big ? 4 : 1), 0);
  const cols = Math.max(tiles.some((t) => t.big) ? 2 : 1, Math.round(Math.sqrt(cells * 1.1)));
  const used: number[][] = [];
  const free = (r: number, c: number, w: number) => {
    for (let y = r; y < r + w; y++) for (let x = c; x < c + w; x++) if (x >= cols || used[y]?.[x]) return false;
    return true;
  };
  let rows = 0;
  for (const t of tiles) {
    const w = t.big ? 2 : 1;
    for (let r = 0; ; r++) {
      let hit = -1;
      for (let c = 0; c <= cols - w; c++) if (free(r, c, w)) { hit = c; break; }
      if (hit < 0) continue;
      for (let y = r; y < r + w; y++) for (let x = hit; x < hit + w; x++) (used[y] ||= [])[x] = 1;
      t.G = { x: hit * (CW + GAP), y: r * (CH + GAP), w: w * CW + (w - 1) * GAP, h: w * CH + (w - 1) * GAP };
      rows = Math.max(rows, r + w);
      break;
    }
  }
  return { w: cols * (CW + GAP) - GAP, h: rows * (CH + GAP) - GAP };
}

// Mass: tiles of slightly varied size settle onto a golden-angle spiral,
// each taking the first free spot from the middle out, so the cloud is round.
function packMass(tiles: Tile[]) {
  const items = tiles.map((t) => {
    const k = (t.big ? 1.7 : 1) * (0.8 + 0.4 * hash(t.e.id));
    return { t, w: MW * k, h: MH * k, x: 0, y: 0 };
  });
  items.sort((a, b) => b.w - a.w);
  const placed: typeof items = [];
  const clear = (x: number, y: number, w: number, h: number) =>
    placed.every((o) => Math.abs(o.x - x) >= (o.w + w) / 2 + GAP || Math.abs(o.y - y) >= (o.h + h) / 2 + GAP);
  for (const it of items) {
    for (let i = 0; ; i++) {
      const r = 3.2 * Math.sqrt(i);
      const a = i * 2.39996 + hash(it.t.e.id + 'a') * 6.283;
      const x = Math.cos(a) * r * 1.25;
      const y = Math.sin(a) * r * 0.85;
      if (clear(x, y, it.w, it.h)) { it.x = x; it.y = y; placed.push(it); break; }
    }
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    x0 = Math.min(x0, it.x - it.w / 2); x1 = Math.max(x1, it.x + it.w / 2);
    y0 = Math.min(y0, it.y - it.h / 2); y1 = Math.max(y1, it.y + it.h / 2);
  }
  for (const it of items) it.t.M = { x: it.x - it.w / 2 - x0, y: it.y - it.h / 2 - y0, w: it.w, h: it.h };
  return { w: x1 - x0, h: y1 - y0 };
}

function buildScene(entries: Entry[], by: GroupBy) {
  const groups = groupEntries(entries, by);
  const blocks: Block[] = groups.map((g) => {
    const block = { id: g.id, label: g.label, swatch: g.swatch, tiles: [] as Tile[] } as Block;
    // images first, then text-only saves; the newest image and any videos get a double cell
    const withImg = g.entries.filter((e) => e.thumb || e.images[0]);
    const noImg = g.entries.filter((e) => !(e.thumb || e.images[0]));
    block.tiles = [...withImg, ...noImg].map((e, i) => ({
      e, block,
      big: g.entries.length > 6 && ((i === 0 && withImg.length > 0) || (!!e.videos?.length && i < withImg.length && i < 6)),
      G: { x: 0, y: 0, w: CW, h: CH }, M: { x: 0, y: 0, w: MW, h: MH }, ripple: 0,
      s: 1, vs: 0, ox: 0, oy: 0, vx: 0, vy: 0,
      w1: 0.35 + 0.5 * hash(e.id + 'w1'), w2: 0.35 + 0.5 * hash(e.id + 'w2'), p1: hash(e.id + 'p1') * 6.283, p2: hash(e.id + 'p2') * 6.283,
      r: { x: 0, y: 0, w: 0, h: 0 }, match: 1,
    }));
    block.G = packGrid(block.tiles);
    block.M = packMass(block.tiles);
    for (const t of block.tiles) {
      const dx = t.G.x + t.G.w / 2 - block.G.w / 2, dy = t.G.y + t.G.h / 2 - block.G.h / 2;
      t.ripple = Math.hypot(dx, dy) / (Math.hypot(block.G.w, block.G.h) / 2 || 1);
    }
    block.w = block.G.w; block.h = block.G.h;
    block.x = block.y = block.vx = block.vy = 0;
    block.labelW = (g.label.length + String(g.entries.length).length) * 7.2 + 26;
    return block;
  });

  // threads: blocks whose saves share specific tags
  const freq = blocks.map((b) => {
    const m = new Map<string, number>();
    for (const t of b.tiles) for (const tag of t.e.tags) if (!GENERIC_TAGS.has(tag)) m.set(tag, (m.get(tag) ?? 0) + 1);
    return m;
  });
  const scores: Thread[] = [];
  for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
    let s = 0;
    for (const [tag, n] of freq[i]) { const m = freq[j].get(tag); if (m) s += Math.min(n, m); }
    const w = s / Math.sqrt(blocks[i].tiles.length * blocks[j].tiles.length);
    if (w > 0) scores.push({ a: blocks[i], b: blocks[j], w });
  }
  scores.sort((a, b) => b.w - a.w);
  const keep = new Set<Thread>();
  for (const b of blocks) scores.filter((s) => s.a === b || s.b === b).slice(0, 2).forEach((s) => keep.add(s));
  const threads = [...keep];
  const maxW = Math.max(...threads.map((t) => t.w), 1e-6);
  for (const t of threads) t.w /= maxW;

  // start on a loose golden spiral, biggest in the middle
  [...blocks].sort((a, b) => b.w * b.h - a.w * a.h).forEach((b, i) => {
    const r = 110 * Math.sqrt(i + 0.5), a = i * 2.39996;
    b.x = Math.cos(a) * r * 1.5; b.y = Math.sin(a) * r;
  });

  return { blocks, threads, tiles: blocks.flatMap((b) => b.tiles) };
}

type Scene = ReturnType<typeof buildScene>;

// Rectangles that won't overlap, pulled together by their threads and gently
// towards the middle. `heat` cools so it comes to rest.
function physicsStep(scene: Scene, heat: number, aspect: number) {
  const { blocks, threads } = scene;
  for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
    const A = blocks[i], B = blocks[j];
    const aw = Math.max(A.w, A.labelW), bw = Math.max(B.w, B.labelW);
    let dx = B.x - A.x;
    const dy = B.y - A.y;
    if (!dx && !dy) dx = 0.5 - hash(A.id + B.id);
    const ox = (aw + bw) / 2 + PAD - Math.abs(dx);
    const oy = (A.h + B.h) / 2 + PAD + 14 - Math.abs(dy);
    const ma = Math.sqrt(A.w * A.h), mb = Math.sqrt(B.w * B.h), sa = mb / (ma + mb), sb = ma / (ma + mb);
    if (ox > 0 && oy > 0) {
      if (ox < oy) { const s = Math.sign(dx) * ox; A.x -= s * sa; B.x += s * sb; }
      else { const s = Math.sign(dy) * oy; A.y -= s * sa; B.y += s * sb; }
    } else {
      const d2 = dx * dx + dy * dy, f = (1200 * heat) / Math.max(d2, 400);
      A.vx -= dx * f * sa * 0.02; A.vy -= dy * f * sa * 0.02;
      B.vx += dx * f * sb * 0.02; B.vy += dy * f * sb * 0.02;
    }
  }
  for (const L of threads) {
    const dx = L.b.x - L.a.x, dy = L.b.y - L.a.y, d = Math.hypot(dx, dy) || 1;
    const rest = (Math.hypot(L.a.w, L.a.h) + Math.hypot(L.b.w, L.b.h)) * 0.36 + 60;
    const f = ((d - rest) / d) * 0.01 * (0.4 + L.w) * heat;
    L.a.vx += dx * f; L.a.vy += dy * f; L.b.vx -= dx * f; L.b.vy -= dy * f;
  }
  const asp = Math.max(1, Math.min(2.2, aspect));
  for (const b of blocks) {
    b.vx -= b.x * 0.0014 * heat; b.vy -= b.y * 0.0014 * asp * asp * heat;
    b.vx *= 0.82; b.vy *= 0.82;
    b.x += b.vx; b.y += b.vy;
  }
}

// ---------------------------------------------------------------------------

const GROUPS: { key: GroupBy; label: string }[] = [
  { key: 'category', label: 'Category' },
  { key: 'color', label: 'Colour' },
  { key: 'style', label: 'Style' },
];

export function CanvasView({ entries }: { entries: Entry[] }) {
  const [groupBy, setGroupBy] = useState<GroupBy>('category');
  const [view, setView] = useState<View>('grid');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [panel, setPanel] = useState(true);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Entry | null>(null);
  const [zoomPct, setZoomPct] = useState(100);

  const scene = useMemo(() => buildScene(entries, groupBy), [entries, groupBy]);
  const groupCounts = useMemo(
    () => Object.fromEntries(GROUPS.map((g) => [g.key, groupEntries(entries, g.key).length])) as Record<GroupBy, number>,
    [entries],
  );

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Everything the render loop reads lives in one mutable ref.
  const st = useRef({
    scene,
    cam: { x: 0, y: 0, z: 1 },
    goal: null as null | { x: number; y: number; z: number },
    vw: 0, vh: 0, dpr: 1,
    heat: 1,
    massAmt: 0, massGoal: 0,
    T: 0,
    hover: null as Tile | null,
    pointer: null as null | { x: number; y: number },
    drag: null as null | { px: number; py: number; cx: number; cy: number; moved: boolean },
    query: '',
    theme: 'dark' as 'dark' | 'light',
    open: null as Entry | null,
    images: new Map<string, HTMLImageElement>(),
    raf: 0,
    last: 0,
    wake: () => {},
  });

  // --- image loading: a steady queue rather than hundreds at once ---
  const loadImages = useCallback((tiles: Tile[]) => {
    const s = st.current;
    const queue = tiles.map((t) => t.e.thumb || t.e.images[0]).filter((src): src is string => !!src && !s.images.has(src));
    let active = 0;
    const pump = () => {
      while (active < 8 && queue.length) {
        const src = queue.shift()!;
        if (s.images.has(src)) continue;
        const img = new Image();
        img.decoding = 'async';
        s.images.set(src, img);
        active++;
        img.onload = img.onerror = () => { active--; s.wake(); pump(); };
        img.src = src;
      }
    };
    pump();
  }, []);

  // --- camera helpers ---
  const bounds = useCallback(() => {
    const { blocks } = st.current.scene;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of blocks) {
      x0 = Math.min(x0, b.x - Math.max(b.w, b.labelW) / 2); x1 = Math.max(x1, b.x + Math.max(b.w, b.labelW) / 2);
      y0 = Math.min(y0, b.y - b.h / 2 - 22); y1 = Math.max(y1, b.y + b.h / 2);
    }
    return { x0, y0, x1, y1 };
  }, []);

  const fit = useCallback((now = false) => {
    const s = st.current;
    const b = bounds();
    if (!Number.isFinite(b.x0) || !s.vw) return;
    const z = Math.min(4, 0.88 * Math.min(s.vw / (b.x1 - b.x0), (s.vh - 60) / (b.y1 - b.y0)));
    const goal = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 - 18 / z, z };
    if (now) { s.cam = goal; s.goal = null; } else s.goal = goal;
    s.wake();
  }, [bounds]);

  const flyToBlock = useCallback((id: string) => {
    const s = st.current;
    const b = s.scene.blocks.find((x) => x.id === id);
    if (!b) return;
    const z = Math.min(6, 0.7 * Math.min(s.vw / Math.max(b.w, 1), s.vh / Math.max(b.h + 40, 1)));
    s.goal = { x: b.x, y: b.y - 10 / z, z };
    s.wake();
  }, []);

  const zoomBy = useCallback((f: number) => {
    const s = st.current;
    const base = s.goal ?? s.cam;
    s.goal = { ...base, z: Math.min(12, Math.max(0.15, base.z * f)) };
    s.wake();
  }, []);

  // keep ref state in sync with React state
  useEffect(() => {
    const s = st.current;
    s.scene = scene;
    s.heat = 1;
    s.hover = null;
    const aspect = s.vw / (s.vh || 1) || 1.6;
    for (let i = 0; i < 260; i++) { physicsStep(scene, s.heat, aspect); s.heat = Math.max(0, s.heat * 0.99 - 0.0005); }
    loadImages(scene.tiles);
    fit(true);
  }, [scene, fit, loadImages]);

  useEffect(() => { st.current.massGoal = view === 'mass' ? 1 : 0; st.current.wake(); }, [view]);
  useEffect(() => { st.current.query = query.trim().toLowerCase(); st.current.wake(); }, [query]);
  useEffect(() => { st.current.theme = theme; st.current.wake(); }, [theme]);
  useEffect(() => { st.current.open = open; st.current.wake(); }, [open]);

  // --- render loop ---
  useEffect(() => {
    const canvas = canvasRef.current!;
    const wrap = wrapRef.current!;
    const ctx = canvas.getContext('2d')!;
    const s = st.current;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const resize = () => {
      s.dpr = Math.min(2, window.devicePixelRatio || 1);
      s.vw = wrap.clientWidth; s.vh = wrap.clientHeight;
      canvas.width = Math.round(s.vw * s.dpr); canvas.height = Math.round(s.vh * s.dpr);
      canvas.style.width = `${s.vw}px`; canvas.style.height = `${s.vh}px`;
      s.wake();
    };

    const sx = (x: number) => (x - s.cam.x) * s.cam.z + s.vw / 2;
    const sy = (y: number) => (y - s.cam.y) * s.cam.z + s.vh / 2;

    const matches = (e: Entry, q: string) =>
      !q || e.title.toLowerCase().includes(q) || e.note.toLowerCase().includes(q) || e.tags.some((t) => t.includes(q)) || e.category.toLowerCase().includes(q);

    // The hovered tile swells to a readable size; neighbours in its block
    // shrink and flow outward with a short Gaussian reach. Springs settle it.
    const fluid = (dt: number) => {
      const h = s.hover && !s.drag?.moved ? s.hover : null;
      let hs = 1, hx = 0, hy = 0, swell = 0;
      if (h) {
        const w = h.r.w / Math.max(h.s, 0.01) * s.cam.z;
        hs = Math.max(1.15, Math.min(150, w * 3.4) / Math.max(w, 1));
        swell = ((hs - 1) * Math.max(h.r.w, h.r.h)) / Math.max(h.s, 0.01) / 2;
        hx = h.r.x + h.r.w / 2 - h.ox; hy = h.r.y + h.r.h / 2 - h.oy;
      }
      let moving = false;
      const K = 300, DAMP = 24;
      for (const t of s.scene.tiles) {
        let ts = 1, tx = 0, ty = 0;
        if (h && t.block === h.block) {
          if (t === h) ts = hs;
          else {
            const cx = t.r.x + t.r.w / 2 - t.ox, cy = t.r.y + t.r.h / 2 - t.oy;
            const dx = cx - hx, dy = cy - hy, d = Math.hypot(dx, dy) || 1;
            const u = d / (swell * 0.7 + CW), k = Math.exp(-0.6 * u * u);
            tx = (dx / d) * swell * 0.62 * k; ty = (dy / d) * swell * 0.62 * k; ts = 1 - 0.42 * k;
          }
        }
        if (ts === 1 && !tx && !ty && t.s === 1 && !t.ox && !t.oy && !t.vs && !t.vx && !t.vy) continue;
        if (reduced) { t.s = ts; t.ox = tx; t.oy = ty; continue; }
        t.vs += (ts - t.s) * K * dt; t.vs *= Math.exp(-DAMP * dt); t.s += t.vs * dt;
        t.vx += (tx - t.ox) * K * dt; t.vx *= Math.exp(-DAMP * dt); t.ox += t.vx * dt;
        t.vy += (ty - t.oy) * K * dt; t.vy *= Math.exp(-DAMP * dt); t.oy += t.vy * dt;
        if (Math.abs(ts - t.s) < 0.002 && Math.abs(t.vs) < 0.01 && Math.abs(tx - t.ox) < 0.05 && Math.abs(ty - t.oy) < 0.05 && Math.abs(t.vx) + Math.abs(t.vy) < 0.1) {
          t.s = ts; t.ox = tx; t.oy = ty; t.vs = t.vx = t.vy = 0;
        } else moving = true;
      }
      return moving;
    };

    const layoutTiles = () => {
      const m = s.massAmt;
      for (const b of s.scene.blocks) {
        b.w = mix(b.G.w, b.M.w, ease(m)); b.h = mix(b.G.h, b.M.h, ease(m));
        for (const t of b.tiles) {
          // ripple: tiles near the middle cross over first
          const lm = ease(Math.min(1, Math.max(0, m * 1.45 - t.ripple * 0.45)));
          const w = mix(t.G.w, t.M.w, lm), h = mix(t.G.h, t.M.h, lm);
          const gx = t.G.x + t.G.w / 2 - b.G.w / 2, gy = t.G.y + t.G.h / 2 - b.G.h / 2;
          const mx = t.M.x + t.M.w / 2 - b.M.w / 2, my = t.M.y + t.M.h / 2 - b.M.h / 2;
          const cx = b.x + mix(gx, mx, lm), cy = b.y + mix(gy, my, lm);
          let dx = t.ox, dy = t.oy;
          if (m > 0.001 && !reduced) {
            const a = 2.2 * m * (t === s.hover ? 0.15 : 1);
            dx += Math.sin(s.T * t.w1 + t.p1) * a; dy += Math.cos(s.T * t.w2 + t.p2) * a;
          }
          t.r = { x: cx + dx - (w * t.s) / 2, y: cy + dy - (h * t.s) / 2, w: w * t.s, h: h * t.s };
        }
      }
    };

    const drawCover = (img: HTMLImageElement, x: number, y: number, w: number, h: number) => {
      const iw = img.naturalWidth, ih = img.naturalHeight;
      if (!iw || !ih) return false;
      const r = w / h, ir = iw / ih;
      let sw = iw, sh = ih, sx0 = 0, sy0 = 0;
      if (ir > r) { sw = ih * r; sx0 = (iw - sw) / 2; } else { sh = iw / r; sy0 = (ih - sh) * 0.2; }
      ctx.drawImage(img, sx0, sy0, sw, sh, x, y, w, h);
      return true;
    };

    const draw = () => {
      const P = PALETTES[s.theme];
      const z = s.cam.z;
      ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      ctx.fillStyle = P.bg;
      ctx.fillRect(0, 0, s.vw, s.vh);

      const hoverBlock = s.hover?.block;
      // threads
      ctx.lineCap = 'round';
      for (const L of s.scene.threads) {
        const lit = hoverBlock && (L.a === hoverBlock || L.b === hoverBlock);
        ctx.strokeStyle = `rgba(${P.thread},${lit ? 0.38 : 0.06 + 0.1 * L.w})`;
        ctx.lineWidth = lit ? 1.4 : 0.6 + L.w;
        ctx.beginPath();
        ctx.moveTo(sx(L.a.x), sy(L.a.y));
        ctx.lineTo(sx(L.b.x), sy(L.b.y));
        ctx.stroke();
      }

      for (const b of s.scene.blocks) {
        const x0 = sx(b.x - b.w / 2), y0 = sy(b.y - b.h / 2), gw = b.w * z, gh = b.h * z;
        if (x0 > s.vw + 200 || y0 > s.vh + 200 || x0 + gw < -200 || y0 + gh < -200) continue;
        // a quiet ground under the block so threads stop at its edge
        ctx.fillStyle = P.ground;
        ctx.beginPath();
        const m = ease(s.massAmt);
        ctx.roundRect(x0 - 3, y0 - 3, gw + 6, gh + 6, m * Math.min(gw, gh) / 2 + 2);
        ctx.fill();

        let blockMatch = 0;
        for (const t of b.tiles) blockMatch = Math.max(blockMatch, t.match);

        // label
        ctx.font = '500 13px Inter, ui-sans-serif, system-ui, sans-serif';
        ctx.textBaseline = 'alphabetic';
        ctx.globalAlpha = 0.25 + 0.75 * blockMatch;
        let lx = x0;
        if (b.swatch) {
          ctx.fillStyle = b.swatch;
          ctx.beginPath(); ctx.arc(x0 + 4, y0 - 12, 4, 0, Math.PI * 2); ctx.fill();
          lx += 13;
        }
        ctx.fillStyle = P.ink;
        ctx.fillText(b.label, lx, y0 - 8);
        const lw = ctx.measureText(b.label).width;
        ctx.font = '400 11px Inter, ui-sans-serif, system-ui, sans-serif';
        ctx.fillStyle = P.mute;
        ctx.fillText(String(b.tiles.length), lx + lw + 6, y0 - 8);
        ctx.globalAlpha = 1;

        const hovered = s.hover && s.hover.block === b ? s.hover : null;
        for (const t of b.tiles) if (t !== hovered) drawTile(t, P);
        if (hovered) {
          // lift the hovered tile with a soft shadow and its title underneath
          ctx.save();
          ctx.shadowColor = P.shade; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
          const r = hovered.r;
          ctx.fillStyle = P.empty;
          ctx.fillRect(sx(r.x), sy(r.y), r.w * z, r.h * z);
          ctx.restore();
          drawTile(hovered, P);
          ctx.font = '400 12px Inter, ui-sans-serif, system-ui, sans-serif';
          ctx.fillStyle = P.ink;
          const label = hovered.e.title.length > 48 ? hovered.e.title.slice(0, 46) + '…' : hovered.e.title;
          ctx.fillText(label, sx(r.x), sy(r.y + r.h) + 16);
        }
      }
    };

    const drawTile = (t: Tile, P: (typeof PALETTES)['dark']) => {
      const z = s.cam.z;
      const x = sx(t.r.x), y = sy(t.r.y), w = t.r.w * z, h = t.r.h * z;
      if (x > s.vw || y > s.vh || x + w < 0 || y + h < 0) return;
      ctx.globalAlpha = 0.1 + 0.9 * t.match;
      const src = t.e.thumb || t.e.images[0];
      const img = src ? s.images.get(src) : undefined;
      let drawn = false;
      if (img && img.complete && img.naturalWidth) drawn = drawCover(img, x, y, w, h);
      if (!drawn) {
        ctx.fillStyle = P.empty;
        ctx.fillRect(x, y, w, h);
        if (!src && w > 46) {
          // text-only saves: show the start of the title
          const fs = Math.max(6, Math.min(12, w / 9));
          ctx.font = `400 ${fs}px Inter, ui-sans-serif, system-ui, sans-serif`;
          ctx.fillStyle = P.tileText;
          const words = t.e.title.split(/\s+/);
          let line = '', ly = y + fs + 3;
          const maxLines = Math.floor((h - 4) / (fs * 1.25));
          let lines = 0;
          ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
          for (const word of words) {
            const test = line ? `${line} ${word}` : word;
            if (ctx.measureText(test).width > w - 8 && line) {
              ctx.fillText(line, x + 4, ly); ly += fs * 1.25; line = word;
              if (++lines >= maxLines) break;
            } else line = test;
          }
          if (lines < maxLines && line) ctx.fillText(line, x + 4, ly);
          ctx.restore();
        }
      }
      if (s.open && t.e.id === s.open.id) {
        ctx.strokeStyle = P.ink; ctx.lineWidth = 1.5;
        ctx.strokeRect(x - 2, y - 2, w + 4, h + 4);
      }
      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      s.raf = 0;
      const dt = Math.min(0.05, s.last ? (now - s.last) / 1000 : 0.016);
      s.last = now;
      s.T += dt;
      let busy = false;

      if (s.heat > 0.001) {
        physicsStep(s.scene, s.heat, s.vw / (s.vh || 1));
        s.heat = Math.max(0, s.heat * 0.99 - 0.0005);
        busy = true;
      }
      if (s.goal) {
        const k = reduced ? 1 : 1 - Math.exp(-dt * 9);
        s.cam.x += (s.goal.x - s.cam.x) * k; s.cam.y += (s.goal.y - s.cam.y) * k;
        s.cam.z *= Math.pow(s.goal.z / s.cam.z, k);
        if (Math.abs(s.goal.z / s.cam.z - 1) < 0.002 && Math.hypot(s.goal.x - s.cam.x, s.goal.y - s.cam.y) * s.cam.z < 0.5) { s.cam = s.goal; s.goal = null; }
        busy = true;
      }
      const mk = reduced ? 1 : 1 - Math.exp(-dt * 3.2);
      s.massAmt += (s.massGoal - s.massAmt) * mk;
      if (Math.abs(s.massGoal - s.massAmt) < 0.001) s.massAmt = s.massGoal;
      if (s.massAmt > 0.001 || s.massAmt !== s.massGoal) busy = true;

      for (const t of s.scene.tiles) {
        const goal = matches(t.e, s.query) ? 1 : 0;
        if (t.match !== goal) {
          t.match += (goal - t.match) * (reduced ? 1 : 1 - Math.exp(-dt * 10));
          if (Math.abs(goal - t.match) < 0.01) t.match = goal;
          busy = true;
        }
      }

      layoutTiles();
      if (fluid(dt)) busy = true;
      layoutTiles();
      draw();
      setZoomPct(Math.round(s.cam.z * 100));
      if (busy) s.raf = requestAnimationFrame(tick);
      else s.last = 0;
    };

    s.wake = () => { if (!s.raf) s.raf = requestAnimationFrame(tick); };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();
    fit(true);

    // --- input ---
    const toWorld = (px: number, py: number) => ({ x: (px - s.vw / 2) / s.cam.z + s.cam.x, y: (py - s.vh / 2) / s.cam.z + s.cam.y });
    const tileAt = (px: number, py: number) => {
      const w = toWorld(px, py);
      // the hovered tile first (it's drawn on top), then the rest
      if (s.hover) { const r = s.hover.r; if (w.x >= r.x && w.x <= r.x + r.w && w.y >= r.y && w.y <= r.y + r.h) return s.hover; }
      for (const b of s.scene.blocks) {
        if (w.x < b.x - b.w / 2 - 40 || w.x > b.x + b.w / 2 + 40 || w.y < b.y - b.h / 2 - 40 || w.y > b.y + b.h / 2 + 40) continue;
        for (const t of b.tiles) { const r = t.r; if (w.x >= r.x && w.x <= r.x + r.w && w.y >= r.y && w.y <= r.y + r.h) return t; }
      }
      return null;
    };

    const local = (e: PointerEvent | WheelEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const p = local(e);
      s.drag = { px: p.x, py: p.y, cx: s.cam.x, cy: s.cam.y, moved: false };
    };
    const onMove = (e: PointerEvent) => {
      const p = local(e);
      s.pointer = p;
      const d = s.drag;
      if (d) {
        const dx = p.x - d.px, dy = p.y - d.py;
        if (!d.moved && Math.hypot(dx, dy) > 4) { d.moved = true; canvas.setPointerCapture(e.pointerId); s.hover = null; }
        if (d.moved) { s.goal = null; s.cam = { ...s.cam, x: d.cx - dx / s.cam.z, y: d.cy - dy / s.cam.z }; s.wake(); return; }
      }
      if (e.pointerType !== 'mouse') return;
      const t = tileAt(p.x, p.y);
      if (t !== s.hover) { s.hover = t; s.wake(); }
      canvas.style.cursor = t ? 'pointer' : 'grab';
    };
    const onUp = (e: PointerEvent) => {
      const d = s.drag;
      s.drag = null;
      if (d?.moved) return;
      const p = local(e);
      const t = tileAt(p.x, p.y);
      if (t) setOpen(t.e);
      else setOpen(null);
    };
    const onLeave = () => { if (s.hover) { s.hover = null; s.wake(); } };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      s.goal = null;
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.5) {
        s.cam = { ...s.cam, x: s.cam.x + e.deltaX / s.cam.z, y: s.cam.y + e.deltaY / s.cam.z };
      } else {
        const before = toWorld(p.x, p.y);
        const z = Math.min(12, Math.max(0.15, s.cam.z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018))));
        s.cam = { x: before.x - (p.x - s.vw / 2) / z, y: before.y - (p.y - s.vh / 2) / z, z };
      }
      s.hover = tileAt(p.x, p.y);
      s.wake();
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      cancelAnimationFrame(s.raf); s.raf = 0;
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [fit]);

  // --- keyboard ---
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === 'INPUT';
      if (e.key === 'Escape') {
        if (typing) { (e.target as HTMLInputElement).blur(); return; }
        if (open) setOpen(null); else if (query) setQuery('');
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); setPanel(true); setTimeout(() => searchRef.current?.focus(), 0); }
      else if (e.key === '0') fit();
      else if (e.key === 'v') setView((v) => (v === 'grid' ? 'mass' : 'grid'));
      else if (e.key === 't') setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
      else if (e.key === 'g') setGroupBy((g) => GROUPS[(GROUPS.findIndex((x) => x.key === g) + 1) % GROUPS.length].key);
      else if (e.key === '[') setPanel((p) => !p);
      else if (e.key === '=' || e.key === '+') zoomBy(1.25);
      else if (e.key === '-') zoomBy(0.8);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fit, open, query, zoomBy]);

  const dark = theme === 'dark';
  const q = query.trim().toLowerCase();
  const matchCount = useMemo(
    () =>
      q
        ? entries.filter((e) => e.title.toLowerCase().includes(q) || e.note.toLowerCase().includes(q) || e.tags.some((t) => t.includes(q)) || e.category.toLowerCase().includes(q)).length
        : entries.length,
    [entries, q],
  );

  const chrome = dark
    ? 'bg-[#111111] border-white/[0.07] text-[#ededed]'
    : 'bg-[#fbfbf9] border-black/[0.08] text-[#151515]';
  const mute = dark ? 'text-white/35' : 'text-black/40';
  const hoverRow = dark ? 'hover:bg-white/[0.05]' : 'hover:bg-black/[0.04]';
  const activeRow = dark ? 'bg-white/[0.08]' : 'bg-black/[0.06]';
  const pill = dark ? 'bg-[#141414]/90 border-white/[0.08]' : 'bg-white/90 border-black/[0.08]';

  return (
    <div className={`fixed inset-0 flex ${dark ? 'bg-[#0a0a0a]' : 'bg-[#f4f4f1]'}`}>
      {/* Sidebar */}
      <aside
        className={`${panel ? 'w-[232px]' : 'w-0'} shrink-0 overflow-hidden border-r transition-[width] duration-300 ease-out ${chrome} hidden md:block`}
      >
        <div className="w-[232px] h-full flex flex-col p-3">
          <div className="flex items-center gap-1 px-2 h-10">
            <Link href="/" className="text-[17px] font-semibold tracking-tight">inspo</Link>
            <span className={`ml-1.5 text-[11px] ${mute}`}>canvas</span>
            <button type="button" onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label="Toggle theme" title="Light or dark (t)" className={`ml-auto h-7 w-7 flex items-center justify-center rounded-md ${mute} hover:opacity-100 ${hoverRow}`}>
              {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button type="button" onClick={() => setPanel(false)} aria-label="Hide panel" title="Hide panel ([)" className={`h-7 w-7 flex items-center justify-center rounded-md ${mute} ${hoverRow}`}>
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          <label className={`mt-2 flex items-center gap-2 h-9 px-2.5 rounded-lg ${dark ? 'bg-white/[0.05]' : 'bg-black/[0.04]'}`}>
            <Search className={`w-3.5 h-3.5 ${mute}`} />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              className="flex-1 min-w-0 bg-transparent text-[13px] outline-none placeholder:opacity-40"
            />
            {query ? (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className={mute}><X className="w-3.5 h-3.5" /></button>
            ) : (
              <kbd className={`text-[11px] ${mute}`}>/</kbd>
            )}
          </label>

          <p className={`mt-5 mb-1 px-2 text-[11px] ${mute}`}>Group by</p>
          {GROUPS.map((g) => (
            <button
              key={g.key}
              type="button"
              onClick={() => setGroupBy(g.key)}
              className={`flex items-center h-8 px-2 rounded-md text-[13px] text-left ${groupBy === g.key ? activeRow : hoverRow}`}
            >
              {g.label}
              <span className={`ml-auto text-[11px] tabular-nums ${mute}`}>{groupCounts[g.key]}</span>
            </button>
          ))}

          <div className={`my-3 mx-2 border-t ${dark ? 'border-white/[0.07]' : 'border-black/[0.08]'}`} />

          <div className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1">
            {scene.blocks.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => flyToBlock(b.id)}
                className={`w-full flex items-center gap-2.5 h-8 px-2 rounded-md text-[13px] text-left capitalize ${hoverRow}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${b.swatch ? '' : dark ? 'bg-white/30' : 'bg-black/30'}`}
                  style={b.swatch ? { background: b.swatch } : undefined}
                />
                <span className="truncate">{b.label}</span>
                <span className={`ml-auto text-[11px] tabular-nums ${mute}`}>{b.tiles.length}</span>
              </button>
            ))}
          </div>

          <div className={`pt-3 px-2 text-[11px] ${mute} flex items-center gap-1`}>
            {q ? `${matchCount} of ${entries.length} saves` : `${entries.length} saves · ${scene.blocks.length} blocks`}
            <span className="ml-auto flex gap-2">
              <Link href="/" className="hover:underline">Grid</Link>
              <Link href="/map" className="hover:underline">Map</Link>
            </span>
          </div>
        </div>
      </aside>

      {/* Canvas */}
      <div ref={wrapRef} className="relative flex-1 min-w-0">
        <canvas ref={canvasRef} className="absolute inset-0 touch-none" style={{ cursor: 'grab' }} />

        {!panel && (
          <button
            type="button"
            onClick={() => setPanel(true)}
            aria-label="Show panel"
            title="Show panel ([)"
            className={`hidden md:flex absolute left-3 top-3 z-10 h-9 w-9 items-center justify-center rounded-full border backdrop-blur ${pill} ${dark ? 'text-white/60' : 'text-black/50'}`}
          >
            <PanelLeft className="w-4 h-4" />
          </button>
        )}

        {/* View pill */}
        <div className={`absolute left-1/2 -translate-x-1/2 top-3 z-10 flex items-center p-1 rounded-full border backdrop-blur ${pill}`}>
          {(['grid', 'mass'] as View[]).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              title="Grid or mass (v)"
              className={`h-7 px-3.5 rounded-full text-[13px] capitalize transition-colors ${
                view === v ? (dark ? 'bg-white/[0.1] text-white' : 'bg-black/[0.07] text-black') : dark ? 'text-white/45 hover:text-white/80' : 'text-black/45 hover:text-black/80'
              }`}
            >
              {v}
            </button>
          ))}
          <span className={`mx-1 h-4 w-px ${dark ? 'bg-white/10' : 'bg-black/10'}`} />
          <select
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as GroupBy)}
            aria-label="Group by"
            title="Group by (g)"
            className={`h-7 pl-2 pr-1 rounded-full text-[13px] bg-transparent outline-none cursor-pointer ${dark ? 'text-white/70' : 'text-black/60'}`}
          >
            {GROUPS.map((g) => (
              <option key={g.key} value={g.key} className="text-black">{g.label}</option>
            ))}
          </select>
        </div>

        {/* Zoom */}
        <div className={`absolute right-3 bottom-3 z-10 flex items-center gap-0.5 p-1 rounded-xl border backdrop-blur ${pill} ${dark ? 'text-white/60' : 'text-black/55'}`}>
          <button type="button" onClick={() => zoomBy(0.8)} aria-label="Zoom out" className={`h-7 w-7 flex items-center justify-center rounded-md ${hoverRow}`}><Minus className="w-3.5 h-3.5" /></button>
          <span className="w-12 text-center text-[12px] tabular-nums">{zoomPct}%</span>
          <button type="button" onClick={() => zoomBy(1.25)} aria-label="Zoom in" className={`h-7 w-7 flex items-center justify-center rounded-md ${hoverRow}`}><Plus className="w-3.5 h-3.5" /></button>
          <button type="button" onClick={() => fit()} aria-label="Fit (0)" title="Fit (0)" className={`h-7 w-7 flex items-center justify-center rounded-md ${hoverRow}`}><Maximize className="w-3.5 h-3.5" /></button>
        </div>

        {/* Drawer */}
        {open && <Drawer entry={open} dark={dark} onClose={() => setOpen(null)} />}
      </div>
    </div>
  );
}

function Drawer({ entry, dark, onClose }: { entry: Entry; dark: boolean; onClose: () => void }) {
  const cover = entry.images[0];
  const video = entry.videos?.[0];
  const host = (() => {
    try { return entry.sourceUrl ? new URL(entry.sourceUrl).hostname.replace(/^www\./, '') : undefined; } catch { return undefined; }
  })();
  return (
    <aside
      className={`canvas-drawer absolute z-20 right-3 top-3 bottom-3 w-[min(400px,calc(100%-24px))] rounded-2xl border overflow-hidden flex flex-col shadow-2xl ${
        dark ? 'bg-[#111111] border-white/[0.08] text-[#ededed]' : 'bg-white border-black/[0.08] text-[#151515]'
      }`}
    >
      <div className="flex items-center gap-2 px-4 h-12 shrink-0">
        <span className={`text-[11px] capitalize ${dark ? 'text-white/40' : 'text-black/40'}`}>{entry.category}</span>
        <button type="button" onClick={onClose} aria-label="Close" className={`ml-auto h-7 w-7 flex items-center justify-center rounded-md ${dark ? 'text-white/50 hover:bg-white/[0.06]' : 'text-black/50 hover:bg-black/[0.05]'}`}>
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-4">
        {video ? (
          <video src={video} poster={cover} autoPlay muted loop playsInline className="w-full rounded-lg" />
        ) : cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt={entry.title} className="w-full rounded-lg" />
        ) : null}
        <h2 className="mt-4 text-[17px] font-semibold leading-snug">{entry.title}</h2>
        {entry.note && <p className={`mt-2 text-[13px] leading-relaxed ${dark ? 'text-white/60' : 'text-black/60'}`}>{entry.note}</p>}
        {entry.tags.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {entry.tags.map((t) => (
              <span key={t} className={`px-2 h-6 leading-6 rounded-full text-[11px] ${dark ? 'bg-white/[0.06] text-white/60' : 'bg-black/[0.05] text-black/60'}`}>{t}</span>
            ))}
          </div>
        )}
        <div className="mt-4 flex gap-2">
          <Link href={`/entry/${entry.id}`} className={`h-8 px-3 inline-flex items-center rounded-lg text-[13px] ${dark ? 'bg-white text-black' : 'bg-black text-white'}`}>Open</Link>
          {entry.sourceUrl && (
            <a href={entry.sourceUrl} target="_blank" rel="noreferrer" className={`h-8 px-3 inline-flex items-center gap-1 rounded-lg text-[13px] ${dark ? 'bg-white/[0.07]' : 'bg-black/[0.05]'}`}>
              {host ?? 'Source'} <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>
    </aside>
  );
}
