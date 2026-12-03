export type EntryType = 'screenshot' | 'link' | 'note' | 'mixed';

export type Category = 
  | 'UI' 
  | 'motion' 
  | 'typography' 
  | 'brand' 
  | 'product' 
  | 'writing';

export interface Entry {
  id: string;
  title: string;
  type: EntryType;
  images: string[];
  videos?: string[];
  sourceUrl?: string;
  tags: string[];
  category: Category;
  note: string;
  capturedDate: string;
  createdAt: string;
  updatedAt: string;
  /** Colour buckets of the cover image, added by scripts/build-entries.mjs. */
  palette?: PaletteSwatch[];
  /** Small WebP copy of the cover image for the map, added by scripts/build-entries.mjs. */
  thumb?: string;
}

export interface PaletteSwatch {
  name: string;
  hex: string;
  /** Share of the image's pixels, 0–1. */
  weight: number;
}

export interface CreateEntryInput {
  title: string;
  type: EntryType;
  images: string[];
  videos?: string[];
  sourceUrl?: string;
  tags: string[];
  category: Category;
  note: string;
  capturedDate?: string;
}

export interface UpdateEntryInput {
  id: string;
  title?: string;
  type?: EntryType;
  images?: string[];
  videos?: string[];
  sourceUrl?: string;
  tags?: string[];
  category?: Category;
  note?: string;
}
