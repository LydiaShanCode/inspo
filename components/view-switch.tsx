'use client';

import Link from 'next/link';
import { LayoutGrid, Network } from 'lucide-react';

export function ViewSwitch({ active }: { active: 'grid' | 'map' }) {
  const item = (view: 'grid' | 'map', href: string, label: string, Icon: typeof LayoutGrid) => (
    <Link
      href={href}
      aria-label={label}
      aria-current={active === view ? 'page' : undefined}
      title={label}
      className={`h-8 w-8 flex items-center justify-center rounded-full transition-colors ${
        active === view ? 'bg-white text-neutral-900 shadow-sm' : 'text-neutral-400 hover:text-neutral-900'
      }`}
    >
      <Icon className="w-4 h-4" strokeWidth={1.75} />
    </Link>
  );
  return (
    <div className="flex items-center gap-0.5 rounded-full bg-neutral-100 p-0.5 shrink-0">
      {item('grid', '/', 'Grid view', LayoutGrid)}
      {item('map', '/map', 'Mind map view', Network)}
    </div>
  );
}
