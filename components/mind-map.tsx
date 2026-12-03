'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, Scan, X } from 'lucide-react';
import { Entry } from '@/lib/types';
import { COLORS, NO_IMAGE, STYLES, UNSORTED, colorsFor, stylesFor, swatchFor } from '@/lib/facets';

// ---------------------------------------------------------------------------
// Layout. Everything is placed in "world" coordinates around (0, 0) and the
// whole world is panned/zoomed with one CSS transform.
// ---------------------------------------------------------------------------

type BranchKey = 'category' | 'color' | 'style';

interface BranchDef {
  key: BranchKey;
  label: string;
  /** Centre of the branch's sector, in degrees (0 = right, 90 = down). */
  angle: number;
}

const BRANCHES: BranchDef[] = [
  { key: 'category', label: 'Category', angle: 180 },
  { key: 'color', label: 'Colour', angle: -62 },
  { key: 'style', label: 'Style', angle: 62 },
];

const BRANCH_R = 220;
const BUCKET_R = 520;
const SECTOR_MAX = 104;

// Leaves sit on arcs fanning outward from their bucket. Each ring holds as
// many as fit at LEAF_GAP spacing across LEAF_SPREAD.
const LEAF_GAP = 68;
const LEAF_SPREAD = (150 * Math.PI) / 180;
const LEAF_RINGS = [125, 197, 269, 341].map((r) => ({
  r,
  n: Math.floor((r * LEAF_SPREAD) / LEAF_GAP) + 1,
}));
const MAX_LEAVES = LEAF_RINGS.reduce((a, r) => a + r.n, 0);
const OUTER_LEAF_R = LEAF_RINGS[LEAF_RINGS.length - 1].r;

interface Bucket {
  id: string;
  branch: BranchKey;
  label: string;
  entries: Entry[];
  swatch?: string;
  x: number;
  y: number;
  /** Direction from the centre, radians; leaves fan out along it. */
  theta: number;
}

interface BranchNode extends BranchDef {
  x: number;
  y: number;
  buckets: Bucket[];
}

const rad = (deg: number) => (deg * Math.PI) / 180;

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

function buildLayout(entries: Entry[]): BranchNode[] {
  const byCategory = groupBy(entries, (e) => [e.category]);
  const byColor = groupBy(entries, colorsFor);
  const byStyle = groupBy(entries, stylesFor);

  const raw: Record<BranchKey, Omit<Bucket, 'x' | 'y' | 'theta' | 'branch'>[]> = {
    category: [...byCategory.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([k, list]) => ({ id: `category:${k}`, label: k, entries: list })),
    color: [
      ...COLORS.filter((c) => byColor.has(c.name)).map((c) => ({
        id: `color:${c.name}`,
        label: c.label,
        entries: byColor.get(c.name)!,
        swatch: c.swatch,
      })),
      ...(byColor.has(NO_IMAGE)
        ? [{ id: `color:${NO_IMAGE}`, label: 'No image', entries: byColor.get(NO_IMAGE)! }]
        : []),
    ],
    style: [
      ...STYLES.filter((s) => byStyle.has(s.name))
        .map((s) => ({ id: `style:${s.name}`, label: s.name, entries: byStyle.get(s.name)! }))
        .sort((a, b) => b.entries.length - a.entries.length),
      ...(byStyle.has(UNSORTED)
        ? [{ id: `style:${UNSORTED}`, label: UNSORTED, entries: byStyle.get(UNSORTED)! }]
        : []),
    ],
  };

  // Rough pill boxes, used to push overlapping buckets further out.
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const collides = (x: number, y: number, w: number, h: number) =>
    placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 + 12 && Math.abs(p.y - y) < (p.h + h) / 2 + 10);

  return BRANCHES.map((b) => {
    const list = raw[b.key];
    const n = list.length;
    const spread = Math.min(SECTOR_MAX, n * 15);
    const buckets: Bucket[] = list.map((item, i) => {
      const deg = n === 1 ? b.angle : b.angle - spread / 2 + (spread * i) / (n - 1);
      const theta = rad(deg);
      const w = (b.key === 'color' ? 40 : 68) + item.label.length * 7.8 + String(item.entries.length).length * 7 + 24;
      const h = 40;
      let r = BUCKET_R;
      while (collides(Math.cos(theta) * r, Math.sin(theta) * r, w, h) && r < BUCKET_R + 600) r += 16;
      const x = Math.cos(theta) * r;
      const y = Math.sin(theta) * r;
      placed.push({ x, y, w, h });
      // Leaves prefer entries with a cover image.
      const ordered = [...item.entries.filter((e) => e.images[0]), ...item.entries.filter((e) => !e.images[0])];
      return { ...item, entries: ordered, branch: b.key, theta, x, y };
    });
    return {
      ...b,
      x: Math.cos(rad(b.angle)) * BRANCH_R,
      y: Math.sin(rad(b.angle)) * BRANCH_R,
      buckets,
    };
  });
}

function leafPositions(bucket: Bucket, count: number) {
  const out: { x: number; y: number }[] = [];
  let left = Math.min(count, MAX_LEAVES);
  for (const ring of LEAF_RINGS) {
    if (left <= 0) break;
    const n = Math.min(ring.n, left);
    const spread = n === 1 ? 0 : Math.min(LEAF_SPREAD, (LEAF_GAP * (n - 1)) / ring.r);
    for (let j = 0; j < n; j++) {
      const a = n === 1 ? bucket.theta : bucket.theta - spread / 2 + (spread * j) / (n - 1);
      out.push({ x: bucket.x + Math.cos(a) * ring.r, y: bucket.y + Math.sin(a) * ring.r });
    }
    left -= n;
  }
  return out;
}

function curve(x1: number, y1: number, x2: number, y2: number) {
  // Gentle S-curve: control points pulled along the radial direction.
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const k = 0.18;
  const cx = mx - (y2 - y1) * k;
  const cy = my + (x2 - x1) * k;
  return `M${x1},${y1} Q${cx},${cy} ${x2},${y2}`;
}

// ---------------------------------------------------------------------------

interface Camera {
  x: number;
  y: number;
  k: number;
}

const PANEL_W = 380;

export function MindMap({ entries }: { entries: Entry[] }) {
  const branches = useMemo(() => buildLayout(entries), [entries]);
  const buckets = useMemo(() => branches.flatMap((b) => b.buckets), [branches]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = buckets.find((b) => b.id === selectedId) ?? null;
  const selectedIds = useMemo(() => new Set(selected?.entries.map((e) => e.id)), [selected]);

  const viewportRef = useRef<HTMLDivElement>(null);
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, k: 0.6 });
  const [animating, setAnimating] = useState(false);
  const drag = useRef<{ px: number; py: number; cx: number; cy: number; moved: boolean } | null>(null);

  const isWide = () => (viewportRef.current?.clientWidth ?? 0) >= 768;

  const flyTo = useCallback((next: Camera) => {
    setAnimating(true);
    setCam(next);
    window.setTimeout(() => setAnimating(false), 520);
  }, []);

  const fit = useCallback(
    (withPanel: boolean, animate = true) => {
      const el = viewportRef.current;
      if (!el) return;
      const panel = withPanel && isWide() ? PANEL_W : 0;
      const w = el.clientWidth - panel;
      const h = el.clientHeight;
      const k = Math.min(w / 1700, h / 1460, 1.1);
      const next = { x: w / 2, y: h / 2, k };
      if (animate) flyTo(next);
      else setCam(next);
    },
    [flyTo],
  );

  useLayoutEffect(() => {
    fit(false, false);
  }, [fit]);

  useEffect(() => {
    const onResize = () => fit(!!selectedId, false);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fit, selectedId]);

  // Wheel / trackpad zoom around the cursor. Needs a non-passive listener.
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
        const k = Math.min(2.5, Math.max(0.25, c.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018))));
        return { k, x: px - ((px - c.x) / c.k) * k, y: py - ((py - c.y) / c.k) * k };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (f: number) => {
    const el = viewportRef.current;
    if (!el) return;
    const px = (el.clientWidth - (selected && isWide() ? PANEL_W : 0)) / 2;
    const py = el.clientHeight / 2;
    flyTo({
      k: Math.min(2.5, Math.max(0.25, cam.k * f)),
      x: px - ((px - cam.x) / cam.k) * Math.min(2.5, Math.max(0.25, cam.k * f)),
      y: py - ((py - cam.y) / cam.k) * Math.min(2.5, Math.max(0.25, cam.k * f)),
    });
  };

  const select = (bucket: Bucket | null) => {
    setSelectedId(bucket?.id ?? null);
    const el = viewportRef.current;
    if (!el) return;
    if (!bucket) {
      fit(false);
      return;
    }
    const wide = isWide();
    const w = el.clientWidth - (wide ? PANEL_W : 0);
    const h = wide ? el.clientHeight : el.clientHeight * 0.55;
    // Centre on the bucket's leaf cloud.
    const reach = bucket.entries.length > 20 ? OUTER_LEAF_R : 200;
    const fx = bucket.x + Math.cos(bucket.theta) * (reach / 2);
    const fy = bucket.y + Math.sin(bucket.theta) * (reach / 2);
    const k = Math.min(1, Math.max(0.55, Math.min(w, h) / (reach * 2 + 220)));
    flyTo({ k, x: w / 2 - fx * k, y: h / 2 - fy * k });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedId) {
        setSelectedId(null);
        fit(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, fit]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { px: e.clientX, py: e.clientY, cx: cam.x, cy: cam.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.px;
    const dy = e.clientY - d.py;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    d.moved = true;
    setCam((c) => ({ ...c, x: d.cx + dx, y: d.cy + dy }));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) {
      // Swallow the click that follows a drag so nodes/links don't fire.
      const stop = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', stop, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
    } else if (e.target === e.currentTarget && selectedId) {
      select(null);
    }
  };

  const leaves = selected ? selected.entries.slice(0, MAX_LEAVES) : [];
  const leafPos = selected ? leafPositions(selected, leaves.length) : [];
  const overflow = selected ? selected.entries.length - leaves.length : 0;

  return (
    <div className="absolute inset-0">
      <div
        ref={viewportRef}
        className="mindmap-viewport absolute inset-0 overflow-hidden cursor-grab active:cursor-grabbing touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
      >
        <div
          className={`absolute left-0 top-0 origin-top-left pointer-events-none ${
            animating ? 'transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none' : ''
          }`}
          style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})` }}
        >
          {/* Edges */}
          <svg className="absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden="true">
            {branches.map((b) => (
              <g key={b.key}>
                <path d={curve(0, 0, b.x, b.y)} className="fill-none stroke-neutral-300" strokeWidth={2.5} />
                {b.buckets.map((bk) => {
                  const dim = selected && selected.id !== bk.id && overlap(bk, selectedIds) === 0;
                  return (
                    <path
                      key={bk.id}
                      d={curve(b.x, b.y, bk.x, bk.y)}
                      fill="none"
                      stroke={bk.swatch && bk.swatch !== '#f4f2ee' ? bk.swatch : '#d4d4d4'}
                      strokeOpacity={dim ? 0.25 : bk.swatch ? 0.7 : 1}
                      strokeWidth={selected?.id === bk.id ? 2.5 : 1.5}
                      className="transition-[stroke-opacity] duration-300"
                    />
                  );
                })}
              </g>
            ))}
            {selected &&
              leafPos.map((p, i) => (
                <path
                  key={leaves[i].id}
                  d={curve(selected.x, selected.y, p.x, p.y)}
                  fill="none"
                  stroke={selected.swatch && selected.swatch !== '#f4f2ee' ? selected.swatch : '#a3a3a3'}
                  strokeOpacity={0.45}
                  strokeWidth={1}
                  className="mindmap-leaf-edge"
                  style={{ animationDelay: `${i * 12}ms` }}
                />
              ))}
          </svg>

          {/* Root */}
          <div className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: 0, top: 0 }}>
            <div className="w-[132px] h-[132px] rounded-full bg-neutral-900 text-white flex flex-col items-center justify-center shadow-[0_12px_32px_-12px_rgba(0,0,0,0.5)]">
              <span className="text-[22px] leading-none" aria-hidden="true">💫</span>
              <span className="mt-2 text-[15px] font-semibold tracking-tight">inspo</span>
              <span className="text-xs text-white/60">{entries.length} saves</span>
            </div>
          </div>

          {/* Branches */}
          {branches.map((b) => (
            <div
              key={b.key}
              className="absolute -translate-x-1/2 -translate-y-1/2"
              style={{ left: b.x, top: b.y }}
            >
              <div className="px-5 h-11 rounded-full bg-white border border-neutral-200 shadow-sm flex items-center gap-2 whitespace-nowrap">
                {b.key === 'color' && <ColorWheel />}
                <span className="text-[15px] font-semibold text-neutral-900">{b.label}</span>
                <span className="text-xs text-neutral-400">{b.buckets.length}</span>
              </div>
            </div>
          ))}

          {/* Buckets */}
          {branches.flatMap((b) =>
            b.buckets.map((bk) => {
              const isSel = selected?.id === bk.id;
              const ov = selected && !isSel ? overlap(bk, selectedIds) : null;
              const dim = ov === 0;
              return (
                <div
                  key={bk.id}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 transition-opacity duration-300 ${
                    dim ? 'opacity-30' : 'opacity-100'
                  } ${isSel ? 'z-40' : 'z-10'}`}
                  style={{ left: bk.x, top: bk.y }}
                >
                  <button
                    type="button"
                    onClick={() => select(isSel ? null : bk)}
                    aria-pressed={isSel}
                    className={`pointer-events-auto relative flex items-center gap-2 h-10 pl-2 pr-4 rounded-full border whitespace-nowrap transition-[background-color,box-shadow,transform] duration-200 hover:scale-[1.04] ${
                      isSel
                        ? 'bg-neutral-900 border-neutral-900 text-white shadow-[0_10px_24px_-10px_rgba(0,0,0,0.5)]'
                        : 'bg-white border-neutral-200 text-neutral-900 shadow-sm hover:shadow-md'
                    }`}
                  >
                    {bk.branch === 'color' ? (
                      <span
                        className="w-6 h-6 rounded-full border border-black/10 shrink-0"
                        style={{
                          background:
                            bk.swatch ??
                            'repeating-linear-gradient(45deg, #e5e5e5 0 3px, #fafafa 3px 6px)',
                        }}
                      />
                    ) : (
                      <MiniStack entries={bk.entries} />
                    )}
                    <span className="text-sm font-medium capitalize">{bk.label}</span>
                    <span className={`text-xs tabular-nums ${isSel ? 'text-white/60' : 'text-neutral-400'}`}>
                      {bk.entries.length}
                    </span>
                    {ov !== null && ov > 0 && (
                      <span
                        className="absolute -top-2 -right-2 min-w-5 h-5 px-1.5 rounded-full bg-neutral-900 text-white text-[11px] font-medium flex items-center justify-center tabular-nums"
                        title={`${ov} of the selected saves are also here`}
                      >
                        {ov}
                      </span>
                    )}
                  </button>
                </div>
              );
            }),
          )}

          {/* Leaves */}
          {selected &&
            leaves.map((e, i) => (
              <div
                key={`${selected.id}-${e.id}`}
                className="absolute z-30"
                style={{ left: leafPos[i].x, top: leafPos[i].y }}
              >
                <div className="mindmap-leaf" style={{ animationDelay: `${i * 12}ms` }}>
                  <LeafNode entry={e} accent={selected.branch === 'color' ? swatchFor(e, selected.id.slice(6)) : undefined} />
                </div>
              </div>
            ))}
          {selected && overflow > 0 && (
            <div
              className="absolute z-30 -translate-x-1/2 -translate-y-1/2"
              style={{
                left: selected.x + Math.cos(selected.theta) * (OUTER_LEAF_R + 70),
                top: selected.y + Math.sin(selected.theta) * (OUTER_LEAF_R + 70),
              }}
            >
              <span className="block px-3 h-7 leading-7 rounded-full bg-white border border-neutral-200 text-xs text-neutral-500 whitespace-nowrap shadow-sm">
                +{overflow} more in panel
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Zoom controls */}
      <div className={`absolute left-4 z-30 flex flex-col ${selected ? 'bottom-[calc(45%+16px)] md:bottom-4' : 'bottom-4'}`}><div className="flex flex-col rounded-2xl bg-white border border-neutral-200 shadow-sm overflow-hidden">
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)} className="w-10 h-10 flex items-center justify-center text-neutral-500 hover:text-neutral-900 hover:bg-neutral-50">
          <Plus className="w-4 h-4" />
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(0.8)} className="w-10 h-10 flex items-center justify-center text-neutral-500 hover:text-neutral-900 hover:bg-neutral-50 border-t border-neutral-100">
          <Minus className="w-4 h-4" />
        </button>
        <button type="button" aria-label="Fit to screen" onClick={() => fit(!!selected)} className="w-10 h-10 flex items-center justify-center text-neutral-500 hover:text-neutral-900 hover:bg-neutral-50 border-t border-neutral-100">
          <Scan className="w-4 h-4" />
        </button>
      </div></div>

      {!selected && (
        <p className="absolute left-1/2 -translate-x-1/2 top-4 z-20 text-xs text-neutral-400 pointer-events-none text-center px-4">
          Click a bubble to see what&apos;s in it · drag to pan
          <span className="hidden md:inline"> · scroll to zoom</span>
        </p>
      )}

      {selected && <BucketPanel bucket={selected} branches={branches} onClose={() => select(null)} />}
    </div>
  );
}

function overlap(bucket: Bucket, ids: Set<string>) {
  let n = 0;
  for (const e of bucket.entries) if (ids.has(e.id)) n++;
  return n;
}

function ColorWheel() {
  return (
    <span
      className="w-5 h-5 rounded-full shrink-0"
      style={{
        background:
          'conic-gradient(#d64541, #ec8a3c, #f2cf3d, #5fa35c, #3d7be0, #8a5cd6, #e77fb3, #d64541)',
      }}
      aria-hidden="true"
    />
  );
}

function MiniStack({ entries }: { entries: Entry[] }) {
  const covers = entries.filter((e) => e.images[0]).slice(0, 3);
  if (covers.length === 0) {
    return <span className="w-6 h-6 rounded-full bg-neutral-100 border border-neutral-200 shrink-0" />;
  }
  return (
    <span className="flex -space-x-2.5 shrink-0">
      {covers.map((e) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={e.id}
          src={e.images[0]}
          alt=""
          loading="lazy"
          draggable={false}
          className="w-6 h-6 rounded-full object-cover border-2 border-white bg-neutral-100"
        />
      ))}
    </span>
  );
}

function LeafNode({ entry, accent }: { entry: Entry; accent?: string }) {
  const cover = entry.images[0];
  return (
    <Link
      href={`/entry/${entry.id}`}
      className="pointer-events-auto group/leaf relative block -translate-x-1/2 -translate-y-1/2"
      title={entry.title}
      draggable={false}
    >
      <span
        className="block w-[54px] h-[54px] rounded-[14px] overflow-hidden bg-white border-2 border-white shadow-[0_4px_14px_-6px_rgba(0,0,0,0.35)] transition-transform duration-200 group-hover/leaf:scale-[1.6] group-hover/leaf:shadow-[0_10px_28px_-10px_rgba(0,0,0,0.5)]"
        style={accent ? { outline: `2px solid ${accent}`, outlineOffset: 1 } : undefined}
      >
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" loading="lazy" draggable={false} className="w-full h-full object-cover" />
        ) : (
          <span className="w-full h-full flex items-center justify-center bg-neutral-100 p-1 overflow-hidden">
            <span className="text-[8px] leading-tight text-neutral-500 text-center line-clamp-4">{entry.title}</span>
          </span>
        )}
      </span>
      <span className="pointer-events-none absolute left-1/2 top-full mt-5 -translate-x-1/2 w-max max-w-[220px] rounded-lg bg-neutral-900 text-white text-xs px-2.5 py-1.5 opacity-0 group-hover/leaf:opacity-100 transition-opacity z-40 truncate">
        {entry.title}
      </span>
    </Link>
  );
}

function BucketPanel({
  bucket,
  branches,
  onClose,
}: {
  bucket: Bucket;
  branches: BranchNode[];
  onClose: () => void;
}) {
  const branchLabel = branches.find((b) => b.key === bucket.branch)?.label;
  const ids = useMemo(() => new Set(bucket.entries.map((e) => e.id)), [bucket]);
  // Strongest connections into the other two branches.
  const related = branches
    .filter((b) => b.key !== bucket.branch)
    .map((b) => ({
      label: b.label,
      items: b.buckets
        .map((bk) => ({ bk, n: overlap(bk, ids) }))
        .filter((x) => x.n > 0)
        .sort((a, b2) => b2.n - a.n)
        .slice(0, 4),
    }));

  return (
    <aside
      className="mindmap-panel absolute z-40 bg-white border-neutral-200 flex flex-col
        inset-x-0 bottom-0 h-[45%] border-t rounded-t-3xl shadow-[0_-12px_32px_-16px_rgba(0,0,0,0.25)]
        md:inset-x-auto md:right-0 md:top-0 md:h-auto md:w-[380px] md:border-t-0 md:border-l md:rounded-none md:shadow-none"
    >
      <div className="flex items-start gap-3 p-5 pb-3">
        {bucket.branch === 'color' && (
          <span
            className="mt-1 w-8 h-8 rounded-full border border-black/10 shrink-0"
            style={{ background: bucket.swatch ?? 'repeating-linear-gradient(45deg, #e5e5e5 0 3px, #fafafa 3px 6px)' }}
          />
        )}
        <div className="flex-1 min-w-0">
          <p className="text-[11px] uppercase tracking-wide text-neutral-400">{branchLabel}</p>
          <h2 className="text-lg font-semibold text-neutral-900 capitalize truncate">{bucket.label}</h2>
          <p className="text-xs text-neutral-400">{bucket.entries.length} saves</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="h-8 w-8 flex items-center justify-center rounded-full text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="px-5 pb-3 space-y-2">
        {related.map(
          (r) =>
            r.items.length > 0 && (
              <div key={r.label} className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-neutral-400 w-12 shrink-0">{r.label}</span>
                {r.items.map(({ bk, n }) => (
                  <span
                    key={bk.id}
                    className="inline-flex items-center gap-1 h-6 px-2 rounded-full bg-neutral-100 text-[11px] text-neutral-700 capitalize"
                  >
                    {bk.swatch && <span className="w-2.5 h-2.5 rounded-full border border-black/10" style={{ background: bk.swatch }} />}
                    {bk.label}
                    <span className="text-neutral-400 tabular-nums">{n}</span>
                  </span>
                ))}
              </div>
            ),
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-5">
        <div className="grid grid-cols-3 gap-2">
          {bucket.entries.map((e) => (
            <Link
              key={e.id}
              href={`/entry/${e.id}`}
              title={e.title}
              className="group relative aspect-square rounded-lg overflow-hidden bg-neutral-100"
            >
              {e.images[0] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={e.images[0]}
                  alt={e.title}
                  loading="lazy"
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                />
              ) : (
                <span className="absolute inset-0 p-2 text-[10px] leading-snug text-neutral-600 line-clamp-5">
                  {e.title}
                </span>
              )}
            </Link>
          ))}
        </div>
      </div>
    </aside>
  );
}
