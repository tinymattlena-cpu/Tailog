import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { Check, Globe, LogOut, User as UserIcon } from 'lucide-react';
import type { ViewTab } from '../types/aviation';
import { LOCALE_OPTIONS, useI18n } from '../i18n';

interface TopBarProps {
  activeTab: ViewTab;
  onSelectTab: (tab: ViewTab) => void;
  user: User | null;
  authReady: boolean;
  isFirebaseConfigured: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  signingIn: boolean;
}

const NAV_ITEMS: Array<{ id: ViewTab; label: string }> = [
  { id: 'gallery', label: '图库归档' },
  { id: 'import', label: '批量导入' },
  { id: 'timeline', label: '日期时间轴' },
  { id: 'stats', label: '机队统计' },
  { id: 'local-model', label: 'API 与机队库' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  user,
  authReady,
  isFirebaseConfigured,
  onSignIn,
  onSignOut,
  signingIn,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const langRef = useRef<HTMLDivElement | null>(null);
  const { locale, setLocale, t } = useI18n();
  const activeLocaleOption = LOCALE_OPTIONS.find((opt) => opt.id === locale) || LOCALE_OPTIONS[0];

  useEffect(() => {
    if (!menuOpen && !langMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (langRef.current && !langRef.current.contains(e.target as Node)) {
        setLangMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [menuOpen, langMenuOpen]);

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-[#E4E4E7]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-6">
        {/* Zone 1: Brand wordmark with cobalt takeoff pointer emblem */}
        <button
          type="button"
          onClick={() => onSelectTab('gallery')}
          className="group inline-flex items-start font-display text-lg font-bold tracking-tight text-[#16202F] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1664D8] rounded-md px-1 -ml-1"
        >
          <span>Tailog</span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="w-3 h-3 ml-0.5 -mt-0.5 text-[#1664D8] transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
          >
            <path
              d="M21.42 2.58a1.2 1.2 0 0 0-1.26-.28L2.64 9.52a1.15 1.15 0 0 0 .08 2.16l7.52 2.38 2.38 7.52a1.15 1.15 0 0 0 2.16.08l7.22-17.52a1.2 1.2 0 0 0-.58-1.56Z"
              fill="currentColor"
            />
          </svg>
        </button>

        {/* Zone 2: 5 clean single-line text nav links */}
        <nav
          aria-label="主导航"
          className="flex items-center gap-4 sm:gap-6 overflow-x-auto no-scrollbar"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:text-[#2563EB] ${
                  active ? 'text-[#09090B]' : 'text-[#71717A] hover:text-[#09090B]'
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#2563EB]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Language switcher + primary action / account trigger */}
        <div className="flex items-center gap-2.5 shrink-0">
          {/* Language Switcher */}
          <div className="relative" ref={langRef} data-no-i18n="true">
            <button
              type="button"
              onClick={() => setLangMenuOpen((prev) => !prev)}
              title={t('切换语言')}
              aria-label={t('切换语言')}
              aria-expanded={langMenuOpen}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-[#52525B] hover:text-[#09090B] bg-[#FAFAFA] hover:bg-[#F4F4F5] border border-[#E4E4E7] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
            >
              <Globe className="w-3.5 h-3.5 text-[#71717A]" />
              <span>{activeLocaleOption.shortLabel}</span>
            </button>

            {langMenuOpen && (
              <div className="absolute right-0 top-11 w-36 bg-white border border-[#E4E4E7] rounded-xl shadow-lg p-1.5 z-50">
                {LOCALE_OPTIONS.map((opt) => {
                  const isCurrent = opt.id === locale;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setLocale(opt.id);
                        setLangMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 text-xs rounded-lg transition-colors cursor-pointer ${
                        isCurrent
                          ? 'bg-blue-50 text-[#2563EB] font-semibold'
                          : 'text-[#27272A] hover:bg-[#F4F4F5]'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {isCurrent && <Check className="w-3.5 h-3.5 text-[#2563EB]" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex items-center shrink-0 relative" ref={menuRef}>
          {!isFirebaseConfigured ? (
            <button
              type="button"
              onClick={() => onSelectTab('import')}
              className="px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              导入照片
            </button>
          ) : !authReady ? (
            <div className="h-9 w-24 rounded-lg bg-[#F4F4F5] animate-pulse" />
          ) : user ? (
            <>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg border border-[#E4E4E7] hover:bg-[#F4F4F5] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                aria-expanded={menuOpen}
              >
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || '用户头像'}
                    referrerPolicy="no-referrer"
                    className="w-6 h-6 rounded-full object-cover"
                  />
                ) : (
                  <span className="w-6 h-6 rounded-full bg-[#F4F4F5] text-[#52525B] flex items-center justify-center">
                    <UserIcon className="w-3.5 h-3.5" />
                  </span>
                )}
                <span
                  data-no-i18n="true"
                  className="text-sm font-medium text-[#09090B] max-w-[110px] truncate hidden sm:inline"
                >
                  {user.displayName || t('云端账号')}
                </span>
              </button>

              {menuOpen && (
                <div className="absolute right-0 top-12 w-60 bg-white border border-[#E4E4E7] rounded-xl shadow-lg p-3 z-40">
                  <div className="px-2 py-1.5 border-b border-[#F4F4F5]">
                    <p data-no-i18n="true" className="text-sm font-medium text-[#09090B] truncate">
                      {user.displayName || t('已登录用户')}
                    </p>
                    <p data-no-i18n="true" className="text-xs text-[#71717A] truncate mt-0.5">{user.email}</p>
                    <p className="text-xs text-[#16A34A] mt-1">已连接历史云端归档记录</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onSignOut();
                    }}
                    className="mt-2 w-full flex items-center gap-2 px-2.5 py-2 text-sm text-[#52525B] hover:text-[#DC2626] hover:bg-[#FAFAFA] rounded-lg transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>退出云端账号</span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              disabled={signingIn}
              title="登录 Google 账号以恢复之前的云端归档记录"
              className="px-4 py-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2"
            >
              {signingIn ? '正在登录...' : '登录恢复归档'}
            </button>
          )}
          </div>
        </div>
      </div>
    </header>
  );
}
