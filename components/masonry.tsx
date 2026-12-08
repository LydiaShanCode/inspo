'use client';

import { Children, ReactNode, useEffect, useState } from 'react';

// Column counts match the old CSS breakpoints (sm 640, lg 1024, 2xl 1536).
function columnsFor(width: number) {
  if (width >= 1536) return 5;
  if (width >= 1024) return 4;
  if (width >= 640) return 3;
  return 2;
}

// Masonry that reads left to right: item i goes in column i % n, so the
// newest entries fill the top row first instead of running down column one.
export function Masonry({ children }: { children: ReactNode }) {
  const [cols, setCols] = useState(4);

  useEffect(() => {
    const update = () => setCols(columnsFor(window.innerWidth));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const items = Children.toArray(children);
  const columns: ReactNode[][] = Array.from({ length: cols }, () => []);
  items.forEach((child, i) => columns[i % cols].push(child));

  return (
    <div className="masonry-grid">
      {columns.map((col, i) => (
        <div key={i} className="masonry-col">
          {col}
        </div>
      ))}
    </div>
  );
}
