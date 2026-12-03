import { Entry } from './types';

// Facets used by the mind map: category (stored), colour (from the cover
// image's palette plus colour words in tags) and design style (from tags and
// title keywords). Colour and style are derived, so an entry can sit under
// several colours/styles, or under "No image" / "Unsorted".

export interface ColorDef {
  name: string;
  label: string;
  swatch: string;
  /** Tags that also count as this colour (for entries without images). */
  words: string[];
}

export const COLORS: ColorDef[] = [
  { name: 'red', label: 'Red', swatch: '#d64541', words: ['red', 'crimson', 'scarlet'] },
  { name: 'orange', label: 'Orange', swatch: '#ec8a3c', words: ['orange', 'ochre', 'rust'] },
  { name: 'yellow', label: 'Yellow', swatch: '#f2cf3d', words: ['yellow', 'gold', 'mustard'] },
  { name: 'green', label: 'Green', swatch: '#5fa35c', words: ['green', 'olive-green', 'olive', 'sage'] },
  { name: 'blue', label: 'Blue', swatch: '#3d7be0', words: ['blue', 'navy', 'cobalt-blue', 'sky-blue', 'periwinkle', 'cyan'] },
  { name: 'purple', label: 'Purple', swatch: '#8a5cd6', words: ['purple', 'lilac', 'lavender', 'violet'] },
  { name: 'pink', label: 'Pink', swatch: '#e77fb3', words: ['pink', 'magenta'] },
  { name: 'brown', label: 'Brown', swatch: '#8a5a3c', words: ['brown', 'tan'] },
  { name: 'black', label: 'Black', swatch: '#1c1c1c', words: ['black', 'dark-mode', 'dark'] },
  { name: 'gray', label: 'Gray', swatch: '#9a9a9a', words: ['gray', 'grey', 'light-grey', 'monochrome'] },
  { name: 'white', label: 'White', swatch: '#f4f2ee', words: ['white', 'off-white', 'white-background'] },
];

export const NO_IMAGE = 'none';

/** Chromatic colours count from a small share; neutrals only when they dominate. */
const NEUTRALS = new Set(['black', 'gray', 'white']);

export function colorsFor(entry: Entry): string[] {
  const out = new Set<string>();
  const palette = entry.palette ?? [];
  for (const p of palette) {
    if (out.size >= 3) break;
    if (NEUTRALS.has(p.name) ? p.weight >= 0.4 : p.weight >= 0.06) out.add(p.name);
  }
  const tags = new Set(entry.tags.map((t) => t.toLowerCase()));
  for (const c of COLORS) if (c.words.some((w) => tags.has(w))) out.add(c.name);
  if (out.size === 0 && palette.length > 0) out.add(palette[0].name);
  if (out.size === 0) out.add(NO_IMAGE);
  return [...out];
}

/** Representative colour for an entry under a colour bucket (actual image hex). */
export function swatchFor(entry: Entry, color: string): string | undefined {
  return entry.palette?.find((p) => p.name === color)?.hex;
}

export interface StyleDef {
  name: string;
  keywords: string[];
}

export const STYLES: StyleDef[] = [
  { name: 'Minimal', keywords: ['minimal', 'minimalist', 'clean', 'whitespace', 'swiss', 'monochrome', 'white-background'] },
  { name: 'Editorial', keywords: ['editorial', 'magazine', 'book', 'design-books', 'print', 'layout', 'grid', 'zine', 'essay', 'article', 'cover', 'specimen', 'taschen', 'poster'] },
  { name: 'Retro & nostalgic', keywords: ['retro', 'y2k', 'vintage', 'nostalgia', 'retro-digitals', 'cassette', 'web-history', 'archive', 'typewriter', 'pixel', '1-bit', 'e-ink', 'film'] },
  { name: 'Playful', keywords: ['playful', 'play', 'fun', 'jelly', 'toy', 'cute', 'whimsical', 'charms', 'physics', 'playground', 'spring', 'drag'] },
  { name: '3D & WebGL', keywords: ['3d', 'webgl', 'threejs', 'three.js', 'shader', 'shaders', 'spatial', 'render', 'orb', 'particles', 'figma-shaders', 'wireframe'] },
  { name: 'Generative', keywords: ['generative', 'ascii', 'dither', 'dithering', 'canvas', 'cymatics', 'chladni', 'procedural', 'creative-coding', 'text-scramble'] },
  { name: 'Handmade & organic', keywords: ['handwriting', 'hand-drawn', 'illustration', 'drawing', 'sketchbook', 'watercolour', 'painterly', 'organic', 'botanical', 'handmade', 'risograph', 'collage', 'texture', 'paper', 'grain', 'calligraphy', 'lettering', 'halftone'] },
  { name: 'Gradients & glow', keywords: ['gradient', 'mesh-gradient', 'glow', 'neon', 'blur', 'soft-focus', 'aurora', 'holographic', 'iridescent', 'ambient', 'pastel'] },
  { name: 'Tactile & skeuomorphic', keywords: ['skeuomorphic', 'skeuomorphism', 'glass', 'frosted-glass', 'chrome', 'embossed', 'translucent', 'hardware', 'industrial-design', 'gadget', 'gadgets', 'packaging'] },
  { name: 'Technical', keywords: ['monospace', 'technical', 'technical-labels', 'blueprint', 'terminal', 'data', 'grid-lines', 'pcb', 'circuit-board', 'developer-tools', 'dev-tools'] },
  { name: 'Bold & expressive', keywords: ['display-font', 'kinetic-type', 'brutalist', 'brutalism', 'maximal', 'maximalist', 'experimental', 'bold', 'loud', 'expressive'] },
];

export const UNSORTED = 'Unsorted';

export function stylesFor(entry: Entry): string[] {
  const tags = new Set(entry.tags.map((t) => t.toLowerCase()));
  const title = ` ${entry.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const out = STYLES.filter((s) =>
    s.keywords.some((k) => tags.has(k) || title.includes(` ${k.replace(/-/g, ' ')} `)),
  ).map((s) => s.name);
  return out.length ? out : [UNSORTED];
}
