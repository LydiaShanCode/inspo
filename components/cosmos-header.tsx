'use client';

import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Category } from '@/lib/types';
import { ViewSwitch } from '@/components/view-switch';

interface CosmosHeaderProps {
  searchQuery: string;
  onSearch: (query: string) => void;
  selectedCategory?: Category;
  onCategoryChange: (category?: Category) => void;
  selectedTag?: string;
  onTagChange?: (tag?: string) => void;
}

// Curated tags shown as quick filters in the search popover.
const PINNED_TAGS: { tag: string; label: string }[] = [
  { tag: 'portfolio-site', label: 'Portfolio sites' },
];

const CATEGORIES: (Category | 'All')[] = ['All', 'UI', 'motion', 'typography', 'brand', 'product', 'writing'];

export function CosmosHeader({ searchQuery, onSearch, selectedCategory, onCategoryChange, selectedTag, onTagChange }: CosmosHeaderProps) {
  return (
    <header className="sticky top-0 z-50 bg-white">
      <div className="max-w-[1800px] mx-auto px-5 lg:px-6">
        <div className="flex items-center gap-4 sm:gap-6 h-20">
          <a href="/" className="flex items-center gap-1.5 select-none shrink-0" aria-label="inspo home">
            <span className="deboss-emoji text-[22px] leading-none" aria-hidden="true">💫</span>
            <span className="deboss-text font-semibold text-[17px] tracking-tight leading-none">inspo</span>
          </a>

          <div className="flex-1 flex justify-center min-w-0">
            <SearchWithFilters
              value={searchQuery}
              onChange={onSearch}
              selectedCategory={selectedCategory}
              onCategoryChange={onCategoryChange}
              selectedTag={selectedTag}
              onTagChange={onTagChange}
            />
          </div>

          <ViewSwitch active="grid" />
        </div>
      </div>
    </header>
  );
}

function SearchWithFilters({
  value,
  onChange,
  selectedCategory,
  onCategoryChange,
  selectedTag,
  onTagChange,
}: {
  value: string;
  onChange: (q: string) => void;
  selectedCategory?: Category;
  onCategoryChange: (category?: Category) => void;
  selectedTag?: string;
  onTagChange?: (tag?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Close the popover on any click outside the bar + popover.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const pickCategory = (cat: Category | 'All') => {
    onCategoryChange(cat === 'All' ? undefined : cat);
    setOpen(false);
    inputRef.current?.blur();
  };

  const pickTag = (tag: string) => {
    onTagChange?.(selectedTag === tag ? undefined : tag);
    setOpen(false);
    inputRef.current?.blur();
  };

  const selectedTagLabel = PINNED_TAGS.find((t) => t.tag === selectedTag)?.label ?? selectedTag;

  return (
    <div ref={rootRef} className="relative w-full max-w-[720px]">
      <div
        className={`flex items-center h-14 rounded-full border bg-[#fafaf9] transition-shadow duration-200 ${
          open
            ? 'border-neutral-300 shadow-[0_6px_24px_-8px_rgba(0,0,0,0.18)]'
            : 'border-neutral-200 shadow-[0_2px_10px_-4px_rgba(0,0,0,0.08)] hover:border-neutral-300'
        }`}
      >
        <Search className="ml-5 w-5 h-5 shrink-0 text-neutral-400" strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-controls="search-filters"
          aria-label="Search inspiration"
          placeholder="Try 'archival animations'"
          value={value}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              inputRef.current?.blur();
            }
          }}
          className="flex-1 min-w-0 h-full bg-transparent pl-3 pr-2 text-[17px] text-neutral-900 placeholder:text-neutral-400 border-0 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
        />

        {selectedCategory && (
          <button
            type="button"
            onClick={() => onCategoryChange(undefined)}
            aria-label={`Remove ${selectedCategory} filter`}
            className="mr-2 flex items-center gap-1 rounded-full bg-neutral-900 text-white text-xs font-medium pl-3 pr-2 h-7 shrink-0 hover:bg-neutral-700 transition-colors"
          >
            {selectedCategory}
            <X className="w-3 h-3" />
          </button>
        )}

        {selectedTag && (
          <button
            type="button"
            onClick={() => onTagChange?.(undefined)}
            aria-label={`Remove ${selectedTagLabel} filter`}
            className="mr-2 flex items-center gap-1 rounded-full bg-neutral-900 text-white text-xs font-medium pl-3 pr-2 h-7 shrink-0 hover:bg-neutral-700 transition-colors"
          >
            {selectedTagLabel}
            <X className="w-3 h-3" />
          </button>
        )}

        {value && (
          <button
            type="button"
            aria-label="Clear search"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
            className="mr-4 h-7 w-7 flex items-center justify-center rounded-full text-neutral-400 hover:text-neutral-900 hover:bg-neutral-200/60 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
        {!value && !selectedCategory && !selectedTag && <span className="w-3" />}
      </div>

      <div
        id="search-filters"
        className={`absolute left-0 right-0 top-[calc(100%+10px)] rounded-[28px] border border-neutral-200 bg-white p-5 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.22)] origin-top transition-[opacity,transform] duration-200 ease-out ${
          open ? 'opacity-100 scale-100' : 'opacity-0 scale-[0.98] -translate-y-1 pointer-events-none'
        }`}
        aria-hidden={!open}
      >
        <p className="px-1 mb-3 text-xs font-medium uppercase tracking-wide text-neutral-400">Categories</p>
        <div className="flex flex-wrap gap-2.5">
          {CATEGORIES.map((cat) => {
            const isActive = cat === 'All' ? !selectedCategory : selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                tabIndex={open ? 0 : -1}
                onClick={() => pickCategory(cat)}
                aria-pressed={isActive}
                className={`h-11 px-4 rounded-2xl text-[15px] font-medium transition-colors ${
                  isActive
                    ? 'bg-neutral-900 text-white'
                    : 'bg-neutral-100 text-neutral-900 hover:bg-neutral-200'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>

        {onTagChange && (
          <>
            <p className="px-1 mt-5 mb-3 text-xs font-medium uppercase tracking-wide text-neutral-400">Tags</p>
            <div className="flex flex-wrap gap-2.5">
              {PINNED_TAGS.map(({ tag, label }) => {
                const isActive = selectedTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    tabIndex={open ? 0 : -1}
                    onClick={() => pickTag(tag)}
                    aria-pressed={isActive}
                    className={`h-11 px-4 rounded-2xl text-[15px] font-medium transition-colors ${
                      isActive
                        ? 'bg-neutral-900 text-white'
                        : 'bg-neutral-100 text-neutral-900 hover:bg-neutral-200'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
