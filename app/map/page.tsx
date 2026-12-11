'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Entry } from '@/lib/types';
import { MindMap } from '@/components/mind-map';
import { ViewSwitch } from '@/components/view-switch';

export default function MapPage() {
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

  return (
    <div className="h-dvh flex flex-col bg-[#f2f2f0] overflow-hidden">
      <header className="shrink-0 z-20 bg-[#f2f2f0]">
        <div className="px-4 sm:px-5 lg:px-6 h-14 flex items-center gap-4">
          <Link href="/" className="flex items-center gap-1.5 select-none" aria-label="inspo home">
            <span className="deboss-emoji text-[22px] leading-none" aria-hidden="true">💫</span>
            <span className="deboss-text font-semibold text-[17px] tracking-tight leading-none">inspo</span>
          </Link>
          <p className="hidden sm:block text-xs text-neutral-400">
            Everything you&apos;ve saved, clustered by category, colour or style
          </p>
          <div className="ml-auto">
            <ViewSwitch active="map" />
          </div>
        </div>
      </header>
      <div className="flex-1 min-h-0 relative">
        {entries === null ? (
          <div className="h-full flex items-center justify-center text-xs text-neutral-400">Loading…</div>
        ) : (
          <MindMap entries={entries} />
        )}
      </div>
    </div>
  );
}
