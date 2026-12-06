'use client';

import { useEffect, useState } from 'react';
import { Entry } from '@/lib/types';
import { CanvasView } from '@/components/canvas-view';

export default function CanvasPage() {
  const [entries, setEntries] = useState<Entry[] | null>(null);

  useEffect(() => {
    fetch('/data/entries.json')
      .then((r) => r.json())
      .then(setEntries)
      .catch((err) => {
        console.error('Failed to fetch entries:', err);
        setEntries([]);
      });
  }, []);

  if (!entries) {
    return <div className="fixed inset-0 bg-[#0a0a0a] flex items-center justify-center text-sm text-white/40">Loading…</div>;
  }
  return <CanvasView entries={entries} />;
}
