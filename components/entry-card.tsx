'use client';

import Link from 'next/link';
import Image from 'next/image';
import { Entry } from '@/lib/types';
import { Play, Link as LinkIcon } from 'lucide-react';
import { useRef, useState, useEffect } from 'react';

function getHost(url?: string) {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

interface EntryCardProps {
  entry: Entry;
}

export function EntryCard({ entry }: EntryCardProps) {
  const coverImage = entry.images[0];
  const hasVideo = entry.videos && entry.videos.length > 0;
  const hasSourceUrl = !!entry.sourceUrl;
  const sourceHost = getHost(entry.sourceUrl);
  const videoRef = useRef<HTMLVideoElement>(null);
  const tiltRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<number | null>(null);
  const [isHovering, setIsHovering] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(mediaQuery.matches);
    
    const handler = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    if (videoRef.current && hasVideo && !prefersReducedMotion) {
      if (isHovering) {
        videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.pause();
        videoRef.current.currentTime = 0;
      }
    }
  }, [isHovering, hasVideo, prefersReducedMotion]);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  // Pointer-driven tilt + shimmer. Writes CSS variables directly (no re-render
  // per mousemove); the visuals live in globals.css under .tilt-card.
  const handlePointerMove = (e: React.PointerEvent<HTMLAnchorElement>) => {
    if (prefersReducedMotion || e.pointerType !== 'mouse') return;
    const el = tiltRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      el.style.setProperty('--mx', `${(x * 100).toFixed(2)}%`);
      el.style.setProperty('--my', `${(y * 100).toFixed(2)}%`);
      el.style.setProperty('--rx', `${((0.5 - y) * 10).toFixed(2)}deg`);
      el.style.setProperty('--ry', `${((x - 0.5) * 12).toFixed(2)}deg`);
      el.style.setProperty('--shine-angle', `${(x * 90 + y * 90).toFixed(1)}deg`);
    });
  };

  const resetTilt = () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    const el = tiltRef.current;
    if (!el) return;
    el.style.setProperty('--rx', '0deg');
    el.style.setProperty('--ry', '0deg');
  };
  
  return (
    <Link 
      href={`/entry/${entry.id}`} 
      className="entry-card block group"
      onMouseEnter={() => setIsHovering(true)}
      onMouseLeave={() => {
        setIsHovering(false);
        resetTilt();
      }}
      onPointerMove={handlePointerMove}
    >
      <div
        ref={tiltRef}
        className={`tilt-card relative overflow-hidden rounded-sm ${isHovering && !prefersReducedMotion ? 'is-tilting' : ''}`}
      >
        {/* Image/Video container */}
        <div className="relative w-full" style={{ aspectRatio: 'auto' }}>
          {coverImage && (
            <>
              {hasVideo && !prefersReducedMotion ? (
                <>
                  <Image
                    src={coverImage}
                    alt={entry.title}
                    width={600}
                    height={400}
                    className={`w-full h-auto transition-opacity duration-300 ${isHovering ? 'opacity-0' : 'opacity-100'}`}
                  />
                  <video
                    ref={videoRef}
                    src={entry.videos![0]}
                    className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${isHovering ? 'opacity-100' : 'opacity-0'}`}
                    muted
                    loop
                    playsInline
                  />
                </>
              ) : (
                <Image
                  src={coverImage}
                  alt={entry.title}
                  width={600}
                  height={400}
                  className="w-full h-auto"
                />
              )}
            </>
          )}

          {!coverImage && (
            <div className="bg-neutral-100 px-4 pt-4 pb-5 pr-10 transition-colors group-hover:bg-neutral-200/70">
              {sourceHost && (
                <p className="text-[11px] uppercase tracking-wide text-neutral-500 mb-2 truncate">
                  {sourceHost}
                </p>
              )}
              <h3 className="text-sm font-medium leading-snug text-neutral-900 line-clamp-4">
                {entry.title}
              </h3>
              {entry.note && (
                <p className="mt-2 text-xs leading-relaxed text-neutral-500 line-clamp-3">
                  {entry.note}
                </p>
              )}
            </div>
          )}
          
          {/* Top-right glyph */}
          {(hasVideo || hasSourceUrl) && (
            <div className="absolute top-2 right-2 bg-white rounded-full p-1.5 shadow-sm opacity-90">
              {hasVideo ? (
                <Play className="w-3 h-3 text-black fill-black" />
              ) : (
                <LinkIcon className="w-3 h-3 text-black" />
              )}
            </div>
          )}
          
          {/* Hover overlay */}
          {coverImage && (
          <div className={`absolute inset-0 bg-black/60 backdrop-blur-[2px] transition-opacity duration-200 ${isHovering ? 'opacity-100' : 'opacity-0'} flex flex-col justify-end p-4`}>
            <h3 className="text-white font-medium text-sm mb-2 line-clamp-2">
              {entry.title}
            </h3>
            {entry.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {entry.tags.slice(0, 4).map((tag) => (
                  <span key={tag} className="text-xs text-white/90 px-2 py-0.5 bg-white/20 rounded-full">
                    {tag}
                  </span>
                ))}
                {entry.tags.length > 4 && (
                  <span className="text-xs text-white/90 px-2 py-0.5">
                    +{entry.tags.length - 4}
                  </span>
                )}
              </div>
            )}
          </div>
          )}
        </div>

        {/* Shimmer: cursor-following glare + holographic sheen */}
        {!prefersReducedMotion && (
          <>
            <div aria-hidden className="tilt-glare" />
            <div aria-hidden className="tilt-holo" />
          </>
        )}
      </div>
    </Link>
  );
}
