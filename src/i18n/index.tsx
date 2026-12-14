import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { toTraditionalChinese } from './zhTw';
import { toEnglish } from './enDict';

export type Locale = 'zh-CN' | 'zh-TW' | 'en';

export interface LocaleOption {
  id: Locale;
  shortLabel: string;
  label: string;
}

export const LOCALE_OPTIONS: LocaleOption[] = [
  { id: 'zh-CN', shortLabel: '简', label: '简体中文' },
  { id: 'zh-TW', shortLabel: '繁', label: '繁體中文' },
  { id: 'en', shortLabel: 'EN', label: 'English' },
];

const STORAGE_KEY = 'tailog_locale';

function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh-CN' || saved === 'zh-TW' || saved === 'en') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  const navLang = (navigator.language || 'zh-CN').toLowerCase();
  if (navLang.startsWith('zh-tw') || navLang.startsWith('zh-hk') || navLang.startsWith('zh-mo') || navLang.includes('hant')) {
    return 'zh-TW';
  }
  if (navLang.startsWith('zh')) {
    return 'zh-CN';
  }
  return 'en';
}

export function translateText(text: string, locale: Locale): string {
  if (!text || locale === 'zh-CN') return text;
  if (locale === 'zh-TW') return toTraditionalChinese(text);
  return toEnglish(text);
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (zhText: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'zh-CN',
  setLocale: () => {},
  t: (s) => s,
});

// WeakMaps to track original Simplified Chinese text on React-managed DOM nodes without breaking reconciliation
const textOrigMap = new WeakMap<Text, string>();
const textAppliedMap = new WeakMap<Text, string>();
const attrOrigMap = new WeakMap<Element, Record<string, string>>();
const attrAppliedMap = new WeakMap<Element, Record<string, string>>();
const TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label'] as const;

function shouldSkipElement(el: Element | null): boolean {
  if (!el) return true;
  let curr: Element | null = el;
  while (curr) {
    const tag = curr.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return true;
    if (curr.getAttribute('data-no-i18n') === 'true') return true;
    curr = curr.parentElement;
  }
  return false;
}

function applyLocaleToTextNode(node: Text, locale: Locale) {
  if (shouldSkipElement(node.parentElement)) return;
  const current = node.nodeValue ?? '';
  if (!current.trim()) return;

  const lastApplied = textAppliedMap.get(node);
  let orig = textOrigMap.get(node);

  // If React updated this text node to new content, refresh the recorded original string
  if (orig === undefined || (lastApplied !== undefined && current !== lastApplied)) {
    if (/[\u4e00-\u9fff]/.test(current)) {
      orig = current;
      textOrigMap.set(node, orig);
    } else if (orig === undefined) {
      return;
    } else {
      // React replaced text with non-Chinese text (e.g. a registration code or number)
      textOrigMap.delete(node);
      textAppliedMap.delete(node);
      return;
    }
  }

  const nextVal = translateText(orig, locale);
  if (current !== nextVal) {
    textAppliedMap.set(node, nextVal);
    node.nodeValue = nextVal;
  } else {
    textAppliedMap.set(node, current);
  }
}

function applyLocaleToElementAttrs(el: Element, locale: Locale) {
  if (shouldSkipElement(el)) return;
  let origRecord = attrOrigMap.get(el);
  let appliedRecord = attrAppliedMap.get(el);

  for (const attr of TRANSLATABLE_ATTRS) {
    const current = el.getAttribute(attr);
    if (!current) continue;
    const lastApplied = appliedRecord?.[attr];
    let orig = origRecord?.[attr];

    if (orig === undefined || (lastApplied !== undefined && current !== lastApplied)) {
      if (/[\u4e00-\u9fff]/.test(current)) {
        orig = current;
        if (!origRecord) {
          origRecord = {};
          attrOrigMap.set(el, origRecord);
        }
        origRecord[attr] = orig;
      } else {
        continue;
      }
    }

    const nextVal = translateText(orig, locale);
    if (!appliedRecord) {
      appliedRecord = {};
      attrAppliedMap.set(el, appliedRecord);
    }
    appliedRecord[attr] = nextVal;
    if (current !== nextVal) {
      el.setAttribute(attr, nextVal);
    }
  }
}

function applyLocaleToSubtree(root: Node, locale: Locale) {
  if (root.nodeType === Node.TEXT_NODE) {
    applyLocaleToTextNode(root as Text, locale);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const rootEl = root as Element;
  if (shouldSkipElement(rootEl)) return;

  applyLocaleToElementAttrs(rootEl, locale);

  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      applyLocaleToTextNode(node as Text, locale);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      applyLocaleToElementAttrs(node as Element, locale);
    }
    node = walker.nextNode();
  }
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const t = useCallback((zhText: string) => translateText(zhText, locale), [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title =
      locale === 'en'
        ? 'Tailog — Aviation Photography Logbook'
        : locale === 'zh-TW'
          ? 'Tailog — 航空攝影歸檔系統'
          : 'Tailog — 航空摄影归档系统';

    const rootEl = document.getElementById('root');
    if (!rootEl) return;

    applyLocaleToSubtree(rootEl, locale);

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE) {
          applyLocaleToTextNode(m.target as Text, locale);
        } else if (m.type === 'attributes' && m.target.nodeType === Node.ELEMENT_NODE) {
          applyLocaleToElementAttrs(m.target as Element, locale);
        } else if (m.type === 'childList') {
          m.addedNodes.forEach((added) => applyLocaleToSubtree(added, locale));
        }
      }
    });

    observer.observe(rootEl, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...TRANSLATABLE_ATTRS],
    });

    return () => observer.disconnect();
  }, [locale]);

  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
