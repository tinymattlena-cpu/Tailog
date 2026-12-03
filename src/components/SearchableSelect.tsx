import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableSelectOption {
  value: string;
  label: string;
  count?: number;
  aliases?: string[];
  /** Hidden in the default unfiltered dropdown menu, but still searchable when user types a query */
  hiddenWhenEmpty?: boolean;
}

interface SearchableSelectProps {
  value: string;
  allValue?: string;
  allLabel: string;
  options: SearchableSelectOption[];
  placeholder?: string;
  ariaLabel: string;
  maxWidthClass?: string;
  onChange: (value: string) => void;
}

function compactText(text: string): string {
  return text.toLowerCase().replace(/[\s\-_./·()（）]+/g, '');
}

function getInitials(text: string): string {
  return text
    .toLowerCase()
    .split(/[\s\-_./·()（）]+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('');
}

function isSubsequence(needle: string, haystack: string): { matched: boolean; gaps: number } {
  if (!needle) return { matched: true, gaps: 0 };
  let ni = 0;
  let lastMatchIdx = -1;
  let gaps = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack[hi] === needle[ni]) {
      if (lastMatchIdx !== -1) {
        gaps += hi - lastMatchIdx - 1;
      }
      lastMatchIdx = hi;
      ni += 1;
    }
  }
  return { matched: ni === needle.length, gaps };
}

function scoreSingleToken(token: string, candidateText: string): number {
  const lower = candidateText.toLowerCase();
  const compactToken = compactText(token);
  const compactCandidate = compactText(candidateText);

  if (!compactToken) return 1;
  if (lower === token) return 120;
  if (lower.startsWith(token)) return 100;
  const idx = lower.indexOf(token);
  if (idx !== -1) return 85 - Math.min(idx, 20) * 0.5;

  if (compactCandidate.startsWith(compactToken)) return 80;
  const compactIdx = compactCandidate.indexOf(compactToken);
  if (compactIdx !== -1) return 70 - Math.min(compactIdx, 20) * 0.5;

  const initials = getInitials(candidateText);
  if (initials.startsWith(compactToken)) return 65;
  if (initials.includes(compactToken)) return 55;

  if (compactToken.length >= 2) {
    const sub = isSubsequence(compactToken, compactCandidate);
    if (sub.matched) {
      return Math.max(20, 50 - sub.gaps * 1.5);
    }
  }

  return 0;
}

export function scoreOptionMatch(query: string, option: SearchableSelectOption): number {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return 1;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const candidates = [option.label, option.value, ...(option.aliases || [])].filter(Boolean);

  let totalScore = 0;
  for (const token of tokens) {
    let bestForToken = 0;
    for (const candidate of candidates) {
      const score = scoreSingleToken(token, candidate);
      if (score > bestForToken) bestForToken = score;
    }
    if (bestForToken === 0) return 0;
    totalScore += bestForToken;
  }

  return totalScore;
}

export function SearchableSelect({
  value,
  allValue = 'all',
  allLabel,
  options,
  placeholder = '输入关键词搜索...',
  ariaLabel,
  maxWidthClass = 'max-w-[190px]',
  onChange,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return options.filter((opt) => !opt.hiddenWhenEmpty);
    return options
      .map((opt, idx) => ({
        opt,
        idx,
        score: scoreOptionMatch(trimmed, opt),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((item) => item.opt);
  }, [options, query]);

  const menuItems = useMemo(() => {
    const trimmed = query.trim();
    const showAllItem = !trimmed || allLabel.toLowerCase().includes(trimmed.toLowerCase());
    const items: Array<{ value: string; label: string; count?: number; isAll?: boolean }> = [];
    if (showAllItem) {
      items.push({ value: allValue, label: allLabel, isAll: true });
    }
    for (const opt of filteredOptions) {
      items.push({ value: opt.value, label: opt.label, count: opt.count });
    }
    return items;
  }, [allLabel, allValue, filteredOptions, query]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);

    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    window.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    setQuery('');
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (menuItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % menuItems.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (menuItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + menuItems.length) % menuItems.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = menuItems[activeIndex] || menuItems[0];
      if (target) {
        handleSelect(target.value);
      }
    }
  };

  const isFiltered = value !== allValue;

  return (
    <div ref={containerRef} className="relative">
      <div
        className={`inline-flex items-center rounded-lg border transition-colors ${
          isFiltered
            ? 'bg-blue-50 border-blue-200 text-[#2563EB]'
            : 'bg-[#FAFAFA] border-[#E4E4E7] text-[#52525B] hover:border-[#D4D4D8]'
        }`}
      >
        <button
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => {
            setOpen((prev) => {
              const next = !prev;
              if (!next) setQuery('');
              return next;
            });
          }}
          className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium cursor-pointer focus:outline-none ${maxWidthClass}`}
        >
          <span className="truncate">{selectedOption ? selectedOption.label : allLabel}</span>
          {!isFiltered && <ChevronDown className="w-3.5 h-3.5 text-[#71717A] shrink-0" />}
        </button>

        {isFiltered && (
          <button
            type="button"
            aria-label={`清除${ariaLabel}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange(allValue);
              setQuery('');
              setOpen(false);
            }}
            className="pr-2 py-2 text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 mt-1.5 w-72 bg-white border border-[#E4E4E7] rounded-xl shadow-lg z-50 overflow-hidden"
        >
          <div className="p-2 border-b border-[#F4F4F5] bg-[#FAFAFA]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#A1A1AA] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder={placeholder}
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-lg text-[#09090B] placeholder:text-[#A1A1AA] focus:outline-none focus:border-[#2563EB]"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清空搜索词"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[#A1A1AA] hover:text-[#09090B] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto py-1">
            {menuItems.length === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-[#71717A]">
                未找到匹配的选项
              </div>
            ) : (
              menuItems.map((item, idx) => {
                const isSelected = item.value === value;
                const isHighlighted = idx === activeIndex;
                return (
                  <button
                    key={item.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => handleSelect(item.value)}
                    className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-blue-50 text-[#2563EB] font-medium'
                        : isHighlighted
                          ? 'bg-[#F4F4F5] text-[#09090B]'
                          : 'text-[#27272A] hover:bg-[#F4F4F5]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Check
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isSelected ? 'opacity-100 text-[#2563EB]' : 'opacity-0'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {typeof item.count === 'number' && (
                      <span className="font-mono text-[11px] text-[#71717A] tabular-nums shrink-0">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
