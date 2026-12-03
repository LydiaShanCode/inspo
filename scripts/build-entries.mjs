// Writes the entries as static JSON so the exported site can load them
// (API routes don't run on a static export).
import fs from 'fs';
import path from 'path';

// Newest first, by when the entry was added. Falls back through createdAt,
// capturedDate, then the millisecond timestamp in the id, so an entry with a
// missing or unparseable date never lands in the middle of the list.
function toTime(v) {
  if (v === undefined || v === null || v === '') return NaN;
  if (typeof v === 'number') return v;
  if (/^\d{10,}$/.test(String(v))) return Number(v);
  return new Date(v).getTime();
}
function addedAt(e) {
  for (const v of [e.createdAt, e.capturedDate]) {
    const t = toTime(v);
    if (Number.isFinite(t)) return t;
  }
  const m = /^entry_(\d{10,})/.exec(String(e.id));
  return m ? Number(m[1]) : 0;
}

const src = path.join(process.cwd(), 'data', 'entries');
const out = path.join(process.cwd(), 'public', 'data');
const outEntries = path.join(out, 'entries');
fs.mkdirSync(outEntries, { recursive: true });

const entries = fs
  .readdirSync(src)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(src, f), 'utf-8')))
  .sort((a, b) => addedAt(b) - addedAt(a) || String(b.id).localeCompare(String(a.id)));

// ---------------------------------------------------------------------------
// Colour palettes. Each local cover image is shrunk to 48px and every pixel is
// sorted into a named colour bucket; the bucket's share of the image and its
// average colour become the entry's palette (used by the mind map). Results
// are cached in data/palettes.json, keyed by image path + file size, so only
// new or changed images are processed. If sharp isn't installed the cache is
// used as-is.
// ---------------------------------------------------------------------------
const cachePath = path.join(process.cwd(), 'data', 'palettes.json');
const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf-8')) : {};

function bucketFor(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const l = (max + min) / 2;
  const d = max - min;
  // Chroma (max - min) rather than HSL saturation: near-white and near-black
  // pixels get huge HSL saturation from tiny tints.
  if (l < 0.14) return 'black';
  if (d < 0.12) return l > 0.8 ? 'white' : l < 0.25 ? 'black' : 'gray';
  let h;
  const R = r / 255, G = g / 255, B = b / 255;
  if (max === R) h = ((G - B) / d) % 6;
  else if (max === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h >= 12 && h < 45 && l < 0.42) return 'brown';
  if (h < 12 || h >= 345) return 'red';
  if (h < 40) return 'orange';
  if (h < 66) return 'yellow';
  if (h < 165) return 'green';
  if (h < 250) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

const hex = (n) => Math.round(n).toString(16).padStart(2, '0');

let sharp = null;
try {
  sharp = (await import('sharp')).default;
} catch {
  console.warn('sharp not available; using cached palettes only');
}

async function paletteFor(imagePath) {
  if (!imagePath || !imagePath.startsWith('/')) return undefined;
  const file = path.join(process.cwd(), 'public', imagePath);
  if (!fs.existsSync(file)) return undefined;
  const key = `${imagePath}:${fs.statSync(file).size}`;
  if (cache[key]) return cache[key];
  if (!sharp) return undefined;
  try {
    const { data, info } = await sharp(file)
      .resize(48, 48, { fit: 'inside' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const sums = {};
    const total = info.width * info.height;
    for (let i = 0; i < data.length; i += info.channels) {
      const name = bucketFor(data[i], data[i + 1], data[i + 2]);
      const acc = (sums[name] ??= [0, 0, 0, 0]);
      acc[0] += data[i]; acc[1] += data[i + 1]; acc[2] += data[i + 2]; acc[3] += 1;
    }
    const palette = Object.entries(sums)
      .map(([name, [r, g, b, n]]) => ({
        name,
        hex: `#${hex(r / n)}${hex(g / n)}${hex(b / n)}`,
        weight: Math.round((n / total) * 1000) / 1000,
      }))
      .filter((p) => p.weight >= 0.01)
      .sort((a, b) => b.weight - a.weight);
    cache[key] = palette;
    return palette;
  } catch (err) {
    console.warn(`palette failed for ${imagePath}: ${err.message}`);
    return undefined;
  }
}

for (const e of entries) {
  const palette = await paletteFor(e.images?.[0]);
  if (palette) e.palette = palette;
}
// ---------------------------------------------------------------------------
// Map thumbnails. The /map canvas shows every entry as a tiny tile, so each
// local cover image gets a small WebP copy (320px wide) in public/thumbs. They
// are regenerated only when missing or older than the source. Without sharp
// (or for remote images) the map falls back to the full image.
// ---------------------------------------------------------------------------
const thumbsDir = path.join(process.cwd(), 'public', 'thumbs');
fs.mkdirSync(thumbsDir, { recursive: true });

async function thumbFor(imagePath) {
  if (!sharp || !imagePath || !imagePath.startsWith('/')) return undefined;
  const file = path.join(process.cwd(), 'public', imagePath);
  if (!fs.existsSync(file)) return undefined;
  const name = imagePath.replace(/^\/+/, '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/\.[a-z0-9]+$/i, '') + '.webp';
  const outFile = path.join(thumbsDir, name);
  try {
    if (!fs.existsSync(outFile) || fs.statSync(outFile).mtimeMs < fs.statSync(file).mtimeMs) {
      await sharp(file, { animated: false })
        .rotate()
        .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 72 })
        .toFile(outFile);
    }
    return `/thumbs/${name}`;
  } catch (err) {
    console.warn(`thumb failed for ${imagePath}: ${err.message}`);
    return undefined;
  }
}

for (const e of entries) {
  const thumb = await thumbFor(e.images?.[0]);
  if (thumb) e.thumb = thumb;
}

const sortedCache = Object.fromEntries(Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(cachePath, JSON.stringify(sortedCache, null, 1) + '\n');

fs.writeFileSync(path.join(out, 'entries.json'), JSON.stringify(entries));
for (const e of entries) {
  fs.writeFileSync(path.join(outEntries, `${e.id}.json`), JSON.stringify(e));
}
console.log(`Wrote ${entries.length} entries to public/data`);
