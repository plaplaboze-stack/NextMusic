import React, { useEffect, useState, useCallback, useRef, memo } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { createPortal } from 'react-dom';
import {
  Home, Library, Settings, ChevronDown, Tv, User, X, Play, RefreshCw,
  Bookmark, ArrowLeft, Plus, LogOut, FileText, Globe, Sparkles
} from 'lucide-react';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from '@/components/liquid-glass/glass-button-group';
import { GlassDropdownMenu, GlassDropdownMenuTrigger, GlassDropdownMenuContent, GlassDropdownMenuItem, GlassDropdownMenuSeparator } from '@/components/liquid-glass/glass-dropdown-menu';
import { GlassDialog, GlassDialogContent, GlassDialogTitle, GlassDialogFooter, GlassDialogClose } from '@/components/liquid-glass/glass-dialog';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { GlassCard } from '@/components/liquid-glass/glass-card';
import { GlassBadge } from '@/components/liquid-glass/glass-badge';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { GlassAccordion, GlassAccordionItem, GlassAccordionTrigger, GlassAccordionContent } from '@/components/liquid-glass/glass-accordion';
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider';
import { Switch } from '@/components/liquid-glass/controls/Switch';

declare global {
  interface Window {
    state: any; navigate: (v: string) => void; goBack: () => void; render: () => void;
    showToast: (msg: string) => void;
    createIos27Slider: (el: HTMLElement, opts: any) => { setValue: (v: number) => void };
    createGlassSwitch: (el: HTMLElement, opts: any) => { setChecked: (v: boolean) => void };
    fetchAiRecommendations?: (r: boolean) => Promise<any>;
    openConfigModal?: () => void; closeConfigModal?: () => void;
    loadDemoMode?: () => void; saveConfigAndConnect?: () => void; connectGoogle?: () => void;
    openNowPlaying?: (open: boolean) => void; openQlSheet?: (m: string) => void;
    toggleVideoBox?: () => void; toggleProfileMenu?: (force?: boolean) => void; updateAuthHeader?: () => void;
    openLogsModal?: () => void; openAnalysisSheet?: () => void; closeAnalysisSheet?: () => void;
    playTrackList?: (t: any[], i: number) => void; __lastAnContinuous?: boolean;
    __getLang?: () => string; __setLang?: (l: string) => void;
    selectHomeMood?: (m: string) => void;
  }
}

const roots = new WeakMap<HTMLElement, Root>();
function getRoot(el: HTMLElement): Root {
  let r = roots.get(el);
  if (!r) { r = createRoot(el); roots.set(el, r); }
  return r;
}

function useAppLang(): [string, (l: string) => void] {
  const [lang, setLangState] = useState<string>(() => localStorage.getItem('pm_lang') || 'pl');
  useEffect(() => {
    const sync = () => setLangState(localStorage.getItem('pm_lang') || 'pl');
    window.addEventListener('pm-lang-changed', sync);
    return () => window.removeEventListener('pm-lang-changed', sync);
  }, []);
  const setLang = useCallback((l: string) => {
    const next = l === 'en' ? 'en' : 'pl';
    setLangState(next);
    if (window.__setLang) window.__setLang(next);
    else {
      localStorage.setItem('pm_lang', next);
      window.dispatchEvent(new Event('pm-lang-changed'));
    }
  }, []);
  return [lang, setLang];
}

const SessionSlidersIcon = (
  <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <line x1="21" x2="14" y1="4" y2="4" /><line x1="10" x2="3" y1="4" y2="4" />
    <line x1="21" x2="12" y1="12" y2="12" /><line x1="8" x2="3" y1="12" y2="12" />
    <line x1="21" x2="16" y1="20" y2="20" /><line x1="12" x2="3" y1="20" y2="20" />
    <line x1="14" x2="14" y1="2" y2="6" /><line x1="8" x2="8" y1="10" y2="14" /><line x1="16" x2="16" y1="18" y2="22" />
  </svg>
);

const ActivityIcon = (
  <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
  </svg>
);

const SearchSvg = (
  <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
  </svg>
);

const StopSvg = (
  <svg viewBox="0 0 24 24" width={13} height={13} fill="currentColor">
    <rect x="5" y="5" width="14" height="14" rx="2.5" />
  </svg>
);

const WelcomeScreenHost = memo(function WelcomeScreenHost({ lang, setLang }: { lang: string; setLang: (l: string) => void }) {
  const isEn = lang === 'en';
  const [open, setOpen] = useState<boolean>(() => {
    const hasTok = Boolean(window.state?.accessToken || window.state?.isDemo || localStorage.getItem('pm_oauth_tok_v1'));
    const done = localStorage.getItem('nm_onboarded') === '1';
    return !hasTok && !done;
  });
  const [cidOpen, setCidOpen] = useState<boolean>(false);
  const [showGuide, setShowGuide] = useState<boolean>(false);
  const [clientId, setClientId] = useState<string>(() => localStorage.getItem('pm_client_id') || '');

  useEffect(() => {
    (window as any).openWelcomeScreen = () => setOpen(true);
    (window as any).openClientIdGuide = () => { setShowGuide(true); setCidOpen(true); };
    const check = () => {
      if (window.state?.accessToken || window.state?.isDemo) {
        localStorage.setItem('nm_onboarded', '1');
        setOpen(false);
      }
    };
    window.addEventListener('pm-view-sync', check);
    return () => window.removeEventListener('pm-view-sync', check);
  }, []);

  useEffect(() => {
    const topbar = document.querySelector('.topbar') as HTMLElement | null;
    if (topbar) topbar.style.visibility = open ? 'hidden' : '';
    return () => {
      const tb = document.querySelector('.topbar') as HTMLElement | null;
      if (tb) tb.style.visibility = '';
    };
  }, [open]);

  if (!open && !cidOpen) return null;

  const enterGuest = () => {
    localStorage.setItem('nm_onboarded', '1');
    setOpen(false);
    window.showToast?.(isEn ? 'Welcome to NextMusic!' : 'Witaj w NextMusic!');
    window.render?.();
  };

  const enterDemo = () => {
    localStorage.setItem('nm_onboarded', '1');
    setOpen(false);
    window.loadDemoMode?.();
  };

  const connectGoogleFlow = () => {
    const cid = clientId.trim();
    if (cid) {
      localStorage.setItem('pm_client_id', cid);
      if (window.state) window.state.clientId = cid;
    }
    if (!localStorage.getItem('pm_client_id')) {
      setCidOpen(true);
      return;
    }
    localStorage.setItem('nm_onboarded', '1');
    setCidOpen(false);
    setOpen(false);
    window.connectGoogle?.();
  };

  const copyLocalOrigin = async () => {
    try {
      await navigator.clipboard?.writeText('http://localhost:8000');
      window.showToast?.(isEn ? 'Copied http://localhost:8000' : 'Skopiowano http://localhost:8000');
    } catch {
      window.showToast?.('http://localhost:8000');
    }
  };

  return createPortal(
    <>
      {open && (
        <div
          className="fixed inset-0 flex flex-col items-center justify-between px-5 py-6 text-white select-none"
          style={{
            zIndex: 2147483000,
            background:
              'radial-gradient(circle at 20% 15%, rgba(34, 197, 94, 0.28), transparent 46%), ' +
              'radial-gradient(circle at 82% 24%, rgba(255, 46, 76, 0.22), transparent 45%), ' +
              'radial-gradient(circle at 50% 88%, rgba(16, 185, 129, 0.16), transparent 52%), #060809',
            backdropFilter: 'blur(32px)',
            WebkitBackdropFilter: 'blur(32px)',
          }}
        >
          <div className="w-full max-w-[420px] flex items-center justify-between gap-3 pt-[max(8px,env(safe-area-inset-top))]">
            <GlassBadge dotColor="#22c55e" speed={0.45}>
              NextMusic
            </GlassBadge>
            <div className="w-[168px]">
              <GlassTabs
                aria-label="Language"
                size="sm"
                value={lang}
                onValueChange={setLang}
                className="w-full bg-zinc-900/80 text-white border border-white/15 [&_button]:flex-1 [&_button]:justify-center [&_button]:text-white/75"
                highlightClassName="!bg-white/22 !text-white"
                options={[
                  { value: 'pl', label: 'Polski' },
                  { value: 'en', label: 'English' },
                ]}
              />
            </div>
          </div>

          <div className="w-full max-w-[420px] my-auto flex flex-col items-center">
            <GlassCard
              material="tinted"
              tint={0.62}
              blur={20}
              className="w-full rounded-[32px] px-6 py-9 border border-white/20 bg-zinc-900/55 text-white shadow-2xl flex flex-col items-center text-center gap-4"
            >
              <div className="w-24 h-24 rounded-[26px] overflow-hidden border border-white/25 shadow-2xl bg-[#101c14] flex items-center justify-center">
                <img src="/icon-192.png" alt="NextMusic" className="w-full h-full object-cover" />
              </div>
              <div className="flex flex-col items-center gap-1">
                <h1 className="text-[34px] font-black tracking-tight text-white leading-none">
                  {isEn ? 'Welcome' : 'Witaj'}
                </h1>
                <p className="text-[16px] font-semibold text-white/70 mt-1">
                  {isEn ? "Let's begin" : 'Zaczynamy'}
                </p>
              </div>
            </GlassCard>
          </div>

          <div className="w-full max-w-[420px] flex flex-col gap-3 pb-[max(10px,env(safe-area-inset-bottom))]">
            <GlassSlideToConfirm
              size="lg"
              hint
              shimmer
              mirror
              resetAfter={0}
              fillClassName="bg-emerald-500/35 text-white"
              pendingLabel={isEn ? 'Starting...' : 'Zaczynamy...'}
              successLabel={isEn ? 'Welcome!' : 'Witaj!'}
              onConfirm={() =>
                new Promise<void>((resolve) => {
                  setTimeout(() => {
                    resolve();
                    setTimeout(enterGuest, 240);
                  }, 100);
                })
              }
            >
              {isEn ? 'Slide to begin' : 'Przesuń, aby zacząć'}
            </GlassSlideToConfirm>

            <GlassButtonGroup
              aria-label="Start options"
              size="md"
              material="clear"
              className="w-full bg-zinc-900/75 text-white [&_button]:flex-1 [&_button]:justify-center"
            >
              <GlassButtonGroupItem onClick={connectGoogleFlow}>
                {isEn ? 'Google' : 'Połącz Google'}
              </GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              <GlassButtonGroupItem onClick={enterDemo}>
                {isEn ? 'Demo' : 'Tryb Demo'}
              </GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              <GlassButtonGroupItem onClick={() => setCidOpen(true)}>
                Client ID
              </GlassButtonGroupItem>
            </GlassButtonGroup>
          </div>
        </div>
      )}

      <GlassDialog open={cidOpen} onOpenChange={setCidOpen}>
        <GlassDialogContent className="text-white max-h-[84dvh] overflow-y-auto" style={{ zIndex: 2147483100 }}>
          <GlassDialogTitle>Google Client ID</GlassDialogTitle>
          <div className="flex flex-col gap-3">
            <GlassInput
              size="md"
              placeholder="...apps.googleusercontent.com"
              clearLabel={isEn ? 'Clear' : 'Wyczyść'}
              value={clientId}
              onValueChange={setClientId}
              className="w-full"
            />
            <GlassActionButton
              size="md"
              material="tinted"
              className="w-full bg-emerald-500/80 text-black font-bold"
              pendingLabel={isEn ? 'Connecting...' : 'Łączenie...'}
              onAction={async () => {
                const cid = clientId.trim();
                if (!cid) {
                  window.showToast?.(isEn ? 'Paste Client ID' : 'Wklej Client ID');
                  return;
                }
                localStorage.setItem('pm_client_id', cid);
                if (window.state) window.state.clientId = cid;
                localStorage.setItem('nm_onboarded', '1');
                setCidOpen(false);
                setOpen(false);
                window.connectGoogle?.();
              }}
            >
              {isEn ? 'Save & Connect' : 'Zapisz i Połącz'}
            </GlassActionButton>

            <GlassButton
              size="sm"
              material="clear"
              className="w-full !bg-white/10 !border-white/20 !text-white"
              onClick={() => setShowGuide((v) => !v)}
            >
              {showGuide
                ? (isEn ? 'Hide tutorial' : 'Ukryj instrukcję')
                : (isEn ? 'How to create Google Client ID?' : 'Jak zrobić Google Client ID?')}
            </GlassButton>

            {showGuide && (
              <div className="rounded-2xl bg-white/10 border border-white/15 p-3.5 text-[12px] text-white/85 leading-relaxed flex flex-col gap-2">
                <div><strong>1.</strong> {isEn ? 'Open console.cloud.google.com and create a New Project (e.g. NextMusic).' : 'Wejdź na console.cloud.google.com i utwórz Nowy projekt (np. NextMusic).'}</div>
                <div><strong>2.</strong> {isEn ? 'APIs & Services → Library → enable YouTube Data API v3.' : 'APIs & Services → Biblioteka → włącz YouTube Data API v3.'}</div>
                <div><strong>3.</strong> {isEn ? 'Google Auth Platform → Branding → set App name & email.' : 'Google Auth Platform → Branding → podaj nazwę i swój e-mail.'}</div>
                <div><strong>4.</strong> {isEn ? 'Audience → select External → add your Gmail under Test users.' : 'Audience → wybierz External → dodaj swój Gmail w Test users.'}</div>
                <div><strong>5.</strong> {isEn ? 'Clients → Create Client → type Web application. Add to Authorized JavaScript origins & redirect URIs:' : 'Clients → Create Client → typ Web application. Wpisz w JavaScript origins oraz Redirect URIs:'}</div>
                <div className="flex items-center justify-between gap-2 bg-black/35 rounded-xl px-2.5 py-1.5 border border-white/10">
                  <code className="text-[11px] text-emerald-300">http://localhost:8000</code>
                  <GlassButton size="sm" material="clear" className="!h-7 !px-2.5 text-[11px] !bg-white/15 !text-white" onClick={copyLocalOrigin}>
                    {isEn ? 'Copy' : 'Kopiuj'}
                  </GlassButton>
                </div>
                <div><strong>6.</strong> {isEn ? 'Copy Client ID (...apps.googleusercontent.com) and paste it above.' : 'Skopiuj Client ID (...apps.googleusercontent.com) i wklej powyżej.'}</div>
              </div>
            )}
          </div>
          <GlassDialogFooter>
            <GlassDialogClose variant="quiet">{isEn ? 'Close' : 'Zamknij'}</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>,
    document.body
  );
});

const AnalysisSheetHost = memo(function AnalysisSheetHost({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [open, setOpen] = useState<boolean>(false);
  const [anData, setAnData] = useState<any>(null);
  const [artistsData, setArtistsData] = useState<any[]>([]);
  const [totalArtists, setTotalArtists] = useState<number>(0);

  const [battVal, setBattVal] = useState<number>(() => {
    const saved = localStorage.getItem('pm_min_batt');
    return saved !== null ? Number(saved) : 20;
  });
  const battDraftRef = useRef<number>(battVal);
  const battDraggingRef = useRef<boolean>(false);
  const battReleaseBoundRef = useRef<boolean>(false);

  const [artistQuery, setArtistQuery] = useState<string>('');
  const [artistResults, setArtistResults] = useState<any[]>([]);
  const [artistSearching, setArtistSearching] = useState<boolean>(false);

  const [analyzedFilter, setAnalyzedFilter] = useState<string>('');
  const [artistsLimit, setArtistsLimit] = useState<number>(12);
  const [pendingLimit, setPendingLimit] = useState<number>(4);
  const [recentLimit, setRecentLimit] = useState<number>(4);

  const fetchAnalysis = useCallback(async (force = false) => {
    if (!force && battDraggingRef.current) return;
    try {
      const r = await fetch('/api/analysis-details');
      if (!r.ok) return;
      const d = await r.json();
      setAnData(d);
      const st = d?.status || {};
      window.__lastAnContinuous = Boolean(st.continuous);
      if (!battDraggingRef.current && st.min_battery_pct !== undefined && st.min_battery_pct !== null) {
        const srvB = Number(st.min_battery_pct);
        battDraftRef.current = srvB;
        setBattVal(srvB);
        localStorage.setItem('pm_min_batt', String(srvB));
      }
    } catch {}
  }, []);

  const fetchAnalyzedArtists = useCallback(async () => {
    try {
      const r = await fetch('/api/analyzed-artists');
      if (!r.ok) return;
      const d = await r.json();
      setArtistsData(Array.isArray(d.artists) ? d.artists : []);
      setTotalArtists(Number(d.total_artists || 0));
    } catch {}
  }, []);

  useEffect(() => {
    const onSync = (e: any) => {
      const nextOpen = Boolean(e?.detail?.open ?? document.getElementById('an-sheet')?.classList.contains('open'));
      setOpen(nextOpen);
      if (nextOpen) {
        setPendingLimit(4);
        setRecentLimit(4);
        setArtistsLimit(12);
        fetchAnalysis(true);
        fetchAnalyzedArtists();
      }
    };
    window.addEventListener('pm-an-sync', onSync);
    return () => window.removeEventListener('pm-an-sync', onSync);
  }, [fetchAnalysis, fetchAnalyzedArtists]);

  useEffect(() => {
    if (!open) return;
    const t1 = setInterval(() => fetchAnalysis(false), 2600);
    const t2 = setInterval(() => fetchAnalyzedArtists(), 9000);
    return () => { clearInterval(t1); clearInterval(t2); };
  }, [open, fetchAnalysis, fetchAnalyzedArtists]);

  const commitBattery = useCallback(async (val: number) => {
    const clamped = Math.max(0, Math.min(80, Math.round(val)));
    localStorage.setItem('pm_min_batt', String(clamped));
    try {
      await fetch('/api/worker-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ min_battery_pct: clamped }),
      });
      window.showToast?.(
        clamped === 0
          ? (isEn ? 'Battery limit disabled' : 'Limit baterii wyłączony')
          : (isEn ? `Battery threshold: ${clamped}%` : `Próg baterii: ${clamped}%`)
      );
      fetchAnalysis(true);
    } catch {}
  }, [fetchAnalysis, isEn]);

  const armBattRelease = () => {
    battDraggingRef.current = true;
    if (battReleaseBoundRef.current) return;
    battReleaseBoundRef.current = true;
    const onEnd = () => {
      battReleaseBoundRef.current = false;
      battDraggingRef.current = false;
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('touchend', onEnd, true);
      setTimeout(() => commitBattery(battDraftRef.current), 30);
    };
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('touchend', onEnd, true);
  };

  const handleStart = async () => {
    try {
      await fetch('/api/worker/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      window.showToast?.(isEn ? 'AI Analyzer started' : 'Uruchomiono analizę AI');
      fetchAnalysis(true);
    } catch {}
  };

  const handleStop = async () => {
    try {
      await fetch('/api/worker/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      window.showToast?.(isEn ? 'AI Analyzer stopped' : 'Zatrzymano analizę AI');
      fetchAnalysis(true);
    } catch {}
  };

  const handleSearchArtist = async () => {
    const q = artistQuery.trim();
    if (!q) {
      setArtistResults([]);
      return;
    }
    setArtistSearching(true);
    try {
      const r = await fetch('/api/artists/search?q=' + encodeURIComponent(q));
      const d = await r.json();
      setArtistResults(Array.isArray(d.artists) ? d.artists : []);
    } catch {
      setArtistResults([{ name: q, thumb: '', indexed_count: 0 }]);
    } finally {
      setArtistSearching(false);
    }
  };

  const handleAnalyzeArtist = async (name: string) => {
    if (!name.trim()) return;
    try {
      await fetch('/api/artist/analyze-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      window.showToast?.(isEn ? `Analyzing ${name}` : `Dodano do analizy: ${name}`);
      fetchAnalysis(true);
    } catch {}
  };

  if (!open) return null;

  const s = anData?.status || {};
  const ov = anData?.overview || {};
  const pending = anData?.pending || [];
  const recent = anData?.recent_analyzed || [];
  const failed = anData?.failed || [];
  const bins = ov?.bpm_bins || [];
  const isRunning = Boolean(s.continuous) && !Boolean(s.stopped_by_user);

  const statusText = s.stopped_by_user
    ? (isEn ? 'Stopped' : 'Zatrzymano')
    : s.paused_reason
    ? s.paused_reason
    : s.active
    ? s.current_track
    : isRunning
    ? (isEn ? 'Looking for tracks...' : 'Szukam kolejnych utworów...')
    : (isEn ? 'Idle' : 'Gotowy (oczekuje)');

  const badgeLabel = s.paused_reason
    ? (isEn ? 'Paused' : 'Wstrzymana')
    : isRunning || s.active
    ? (isEn ? 'Active' : 'Aktywna')
    : (isEn ? 'Stopped' : 'Zatrzymana');

  const badgeColor = s.paused_reason ? '#f59e0b' : (isRunning || s.active ? '#22c55e' : '#ef4444');

  const fQuery = analyzedFilter.trim().toLowerCase();
  const filteredArtists = fQuery
    ? artistsData.filter((a: any) =>
        (a.name || '').toLowerCase().includes(fQuery) ||
        (a.tracks || []).some((t: any) => (t.title || '').toLowerCase().includes(fQuery))
      )
    : artistsData;
  const visibleArtists = filteredArtists.slice(0, fQuery ? 20 : artistsLimit);

  return createPortal(
    <div
      className="fixed inset-0 flex flex-col text-white select-none"
      style={{
        zIndex: 2147482000,
        background:
          'radial-gradient(circle at 15% 10%, rgba(34, 197, 94, 0.18), transparent 44%), ' +
          'radial-gradient(circle at 88% 18%, rgba(255, 46, 76, 0.16), transparent 42%), #07080b',
        backdropFilter: 'blur(28px)',
        WebkitBackdropFilter: 'blur(28px)',
      }}
    >
      {/* Topbar */}
      <div className="flex items-center justify-between px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))] border-b border-white/10">
        <GlassButton
          aria-label={isEn ? 'Back' : 'Wróć'}
          size="sm"
          material="clear"
          className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white"
          onClick={() => window.closeAnalysisSheet?.()}
        >
          <ArrowLeft size={17} />
        </GlassButton>
        <div className="flex items-center gap-2">
          <span className="text-[16px] font-extrabold tracking-tight">{isEn ? 'AI Analysis' : 'Analiza AI'}</span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-zinc-900/80 border border-white/15 text-[11px] font-bold text-white">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: badgeColor }} />
            <span>{badgeLabel}</span>
          </span>
        </div>
        <GlassButton
          aria-label={isEn ? 'Refresh' : 'Odśwież'}
          size="sm"
          material="clear"
          className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white"
          onClick={() => { fetchAnalysis(true); fetchAnalyzedArtists(); }}
        >
          <RefreshCw size={15} />
        </GlassButton>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3.5 pb-[max(28px,env(safe-area-inset-bottom))]">
        {/* 1. Status + Start / Stop */}
        <GlassCard
          material="tinted"
          tint={0.62}
          blur={16}
          className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-white/55">
              {isEn ? 'Background DSP Engine' : 'Silnik analizy w tle (DSP)'}
            </span>
            <span className="text-[11px] font-semibold text-white/60">
              {isEn ? 'Index' : 'Indeks'}: <strong className="text-white">{s.total_index || 0}</strong> · +{s.processed_session || 0}
            </span>
          </div>

          <div className="text-[15px] font-bold text-white leading-snug break-words">
            {statusText}
          </div>
          {s.current_stage ? (
            <div className="text-[12px] font-medium text-emerald-300/90 -mt-1.5">{s.current_stage}</div>
          ) : null}

          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold text-white/80">
            <span className="px-2.5 py-1 rounded-full bg-white/10 border border-white/10">
              {isEn ? 'Queue' : 'Kolejka'}: {pending.length}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-white/10 border border-white/10">
              {isEn ? 'Battery' : 'Bateria'}: {s.battery_pct !== undefined && s.battery_pct !== null ? `${s.battery_pct}%` : '—'}{s.battery_charging ? ' ⚡' : ''}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/20 text-emerald-200">
              MFCC + Chroma + Camelot
            </span>
          </div>

          <GlassButtonGroup
            aria-label="Analyzer control"
            size="md"
            material="clear"
            className="w-full bg-black/35 text-white [&_button]:flex-1 [&_button]:justify-center"
          >
            <GlassButtonGroupItem
              onClick={handleStart}
              className={isRunning ? '!bg-emerald-500/30 !text-emerald-200 font-bold' : 'font-semibold'}
            >
              <span className="inline-flex items-center gap-1.5">
                <Play size={13} />
                <span>Start</span>
              </span>
            </GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem
              onClick={handleStop}
              className={!isRunning ? '!bg-rose-500/25 !text-rose-200 font-bold' : 'font-semibold'}
            >
              <span className="inline-flex items-center gap-1.5">
                {StopSvg}
                <span>Stop</span>
              </span>
            </GlassButtonGroupItem>
          </GlassButtonGroup>
        </GlassCard>

        {/* 2. Próg baterii */}
        <GlassCard
          material="tinted"
          tint={0.62}
          blur={16}
          className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-2"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-white">
              {isEn ? 'Battery threshold (pause below)' : 'Próg baterii (nie analizuj poniżej)'}
            </span>
            <span className="text-[13px] font-extrabold text-emerald-300 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/20">
              {battVal === 0 ? (isEn ? 'Off' : 'Wył.') : `${battVal}%`}
            </span>
          </div>
          <div
            className="w-full touch-none select-none py-1"
            style={{ touchAction: 'none' }}
            onPointerDownCapture={armBattRelease}
            onTouchStartCapture={armBattRelease}
          >
            <RangeSlider
              min={0}
              max={80}
              step={5}
              value={battVal}
              label=""
              showValue={false}
              theme="dark"
              color="#22c55e"
              size="md"
              onChange={(v: number) => {
                battDraftRef.current = v;
                setBattVal(v);
              }}
            />
          </div>
        </GlassCard>

        {/* 3. Szukaj wykonawcy i dodaj do analizy */}
        <GlassCard
          material="tinted"
          tint={0.62}
          blur={16}
          className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3"
        >
          <div className="text-[14px] font-extrabold text-white">
            {isEn ? 'Add artist to analysis' : 'Dodaj wykonawcę do analizy'}
          </div>
          <div className="flex items-center gap-2">
            <GlassInput
              size="sm"
              material="tinted"
              placeholder={isEn ? 'Search artist...' : 'Wpisz nazwę wykonawcy...'}
              clearLabel={isEn ? 'Clear' : 'Wyczyść'}
              value={artistQuery}
              onValueChange={(v: string) => setArtistQuery(v)}
              onKeyDown={(e: any) => { if (e.key === 'Enter') handleSearchArtist(); }}
              className="flex-1 bg-white/10 text-white border border-white/15"
              inputClassName="text-white placeholder:text-white/45"
            />
            <GlassButton
              size="sm"
              material="tinted"
              className="!h-8 !px-3.5 bg-white/15 text-white border border-white/20 shrink-0"
              onClick={handleSearchArtist}
            >
              <span className="inline-flex items-center gap-1.5">
                {SearchSvg}
                <span>{artistSearching ? '...' : (isEn ? 'Find' : 'Szukaj')}</span>
              </span>
            </GlassButton>
          </div>
          {artistResults.length > 0 && (
            <div className="flex flex-col gap-2">
              {artistResults.slice(0, 6).map((ar: any) => (
                <div key={ar.name} className="flex items-center justify-between gap-2.5 p-2 rounded-2xl bg-white/5 border border-white/10">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-bold text-white truncate">{ar.name}</div>
                    <div className="text-[11px] text-white/55">
                      {isEn ? `In index: ${ar.indexed_count || 0}` : `W indeksie: ${ar.indexed_count || 0} utw.`}
                    </div>
                  </div>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    className="!h-8 !px-3 bg-emerald-500/25 border border-emerald-400/30 text-emerald-100 font-semibold shrink-0"
                    onClick={() => handleAnalyzeArtist(ar.name)}
                  >
                    <span className="inline-flex items-center gap-1">
                      <Plus size={13} />
                      <span>{isEn ? 'Analyze' : 'Analizuj'}</span>
                    </span>
                  </GlassButton>
                </div>
              ))}
            </div>
          )}
        </GlassCard>

        {/* 4. Przeanalizowani artyści i ich utwory */}
        <GlassCard
          material="tinted"
          tint={0.62}
          blur={16}
          className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[14px] font-extrabold text-white">
              {isEn ? `Analyzed artists (${totalArtists})` : `Przeanalizowani artyści (${totalArtists})`}
            </span>
          </div>
          <GlassInput
            size="sm"
            material="tinted"
            placeholder={isEn ? 'Filter artists or tracks...' : 'Filtruj artystę lub tytuł...'}
            clearLabel={isEn ? 'Clear' : 'Wyczyść'}
            value={analyzedFilter}
            onValueChange={setAnalyzedFilter}
            className="w-full bg-white/10 text-white border border-white/15"
            inputClassName="text-white placeholder:text-white/45"
          />

          {visibleArtists.length > 0 ? (
            <GlassAccordion variant="tiles" tempo="quick" className="w-full" data-theme="dark">
              {visibleArtists.map((art: any) => (
                <GlassAccordionItem
                  key={art.name}
                  value={art.name}
                  className="!bg-zinc-900/80 !text-white !border-white/15 !px-4"
                >
                  <GlassAccordionTrigger className="!text-white !text-[14px] !py-2.5 !no-underline">
                    <span className="flex items-center justify-between w-full pr-2 min-w-0 gap-2">
                      <span className="truncate font-bold">{art.name}</span>
                      <span className="text-[11px] font-semibold text-white/65 shrink-0 px-2 py-0.5 rounded-full bg-white/10">
                        {art.count} {isEn ? 'tr.' : 'utw.'}
                      </span>
                    </span>
                  </GlassAccordionTrigger>
                  <GlassAccordionContent className="!text-white/85">
                    <div className="flex flex-col gap-1.5 pt-1">
                      {(art.tracks || []).map((tr: any, tIdx: number) => (
                        <div key={tr.id || tIdx} className="flex items-center gap-2.5 p-2 rounded-xl bg-white/5 border border-white/10">
                          <img
                            src={`/api/thumb?id=${encodeURIComponent(tr.id)}&u=${encodeURIComponent(tr.thumb || '')}`}
                            alt=""
                            className="w-9 h-9 rounded-lg object-cover shrink-0 bg-white/10"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] font-bold text-white truncate">{tr.title}</div>
                            <div className="text-[10.5px] text-white/60">
                              {tr.bpm} BPM · {tr.camelot} · {tr.energy_pct}%
                            </div>
                          </div>
                          <GlassButton
                            aria-label="Play"
                            size="sm"
                            material="clear"
                            className="!h-8 !w-8 !px-0 !bg-white/10 !border-white/15 !text-white shrink-0"
                            onClick={() => {
                              window.closeAnalysisSheet?.();
                              window.playTrackList?.(art.tracks, tIdx);
                            }}
                          >
                            <Play size={13} />
                          </GlassButton>
                        </div>
                      ))}
                    </div>
                  </GlassAccordionContent>
                </GlassAccordionItem>
              ))}
            </GlassAccordion>
          ) : (
            <div className="text-[12px] text-white/55">
              {isEn ? 'No analyzed artists matching filter.' : 'Brak przeanalizowanych artystów.'}
            </div>
          )}

          {!fQuery && filteredArtists.length > artistsLimit && (
            <GlassButton
              size="sm"
              material="clear"
              className="w-full !bg-white/10 !border-white/15 !text-white"
              onClick={() => setArtistsLimit((c) => c + 15)}
            >
              {isEn
                ? `Show 15 more (${filteredArtists.length - artistsLimit} left)`
                : `Pokaż 15 więcej (zostało ${filteredArtists.length - artistsLimit})`}
            </GlassButton>
          )}
        </GlassCard>

        {/* 5. Kolejka oczekujących */}
        <GlassCard
          material="tinted"
          tint={0.62}
          blur={16}
          className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-2.5"
        >
          <div className="text-[14px] font-extrabold text-white">
            {isEn ? `Pending queue (${pending.length})` : `Kolejka do analizy (${pending.length})`}
          </div>
          {pending.length > 0 ? (
            <div className="flex flex-col gap-2">
              {pending.slice(0, pendingLimit).map((t: any, i: number) => (
                <div key={t.id || i} className="flex items-center gap-2.5 p-2 rounded-2xl bg-white/5 border border-white/10">
                  <span className="text-[11px] text-white/45 w-4 text-center">{i + 1}</span>
                  <img
                    src={`/api/thumb?id=${encodeURIComponent(t.id)}&u=${encodeURIComponent(t.thumb || '')}`}
                    alt=""
                    className="w-10 h-10 rounded-xl object-cover shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-bold text-white truncate">{t.title}</div>
                    <div className="text-[11px] text-white/60 truncate">{t.artist} · {t.source || ''}</div>
                  </div>
                </div>
              ))}
              {pending.length > pendingLimit && (
                <GlassButton size="sm" material="clear" className="w-full !bg-white/10 !border-white/15 !text-white" onClick={() => setPendingLimit((c) => c + 6)}>
                  {isEn ? 'Show more' : `Pokaż więcej (${pending.length - pendingLimit})`}
                </GlassButton>
              )}
            </div>
          ) : (
            <div className="text-[12px] text-white/55">
              {isEn ? 'Queue is empty — press Start to discover tracks.' : 'Kolejka pusta — kliknij Start, aby wyszukać i analizować utwory.'}
            </div>
          )}
        </GlassCard>

        {/* 6. Ostatnio przeanalizowane */}
        <GlassCard
          material="tinted"
          tint={0.62}
          blur={16}
          className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-2.5"
        >
          <div className="text-[14px] font-extrabold text-white">
            {isEn ? `Recently analyzed (${recent.length})` : `Ostatnio przeanalizowane (${recent.length})`}
          </div>
          {recent.length > 0 ? (
            <div className="flex flex-col gap-2">
              {recent.slice(0, recentLimit).map((r: any, idx: number) => (
                <div key={r.id || idx} className="flex flex-col gap-2 p-2.5 rounded-2xl bg-white/5 border border-white/10">
                  <div className="flex items-center gap-2.5">
                    <img
                      src={`/api/thumb?id=${encodeURIComponent(r.id)}&u=${encodeURIComponent(r.thumb || '')}`}
                      alt=""
                      className="w-10 h-10 rounded-xl object-cover shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-bold text-white truncate">{r.title}</div>
                      <div className="text-[11px] text-white/60 truncate">{r.artist} · {r.time_str || ''}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10.5px] font-bold">
                    <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200">{Number(r.bpm || 0).toFixed(1)} BPM</span>
                    <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200">{r.camelot}</span>
                    <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/80">{isEn ? 'Energy' : 'Energia'} {r.energy_pct}%</span>
                    <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/80">{Number(r.loudness_db || 0).toFixed(1)} dB</span>
                  </div>
                </div>
              ))}
              {recent.length > recentLimit && (
                <GlassButton size="sm" material="clear" className="w-full !bg-white/10 !border-white/15 !text-white" onClick={() => setRecentLimit((c) => c + 6)}>
                  {isEn ? 'Show more' : 'Pokaż więcej'}
                </GlassButton>
              )}
            </div>
          ) : (
            <div className="text-[12px] text-white/55">{isEn ? 'No analyzed tracks yet.' : 'Brak przeanalizowanych utworów.'}</div>
          )}
        </GlassCard>

        {/* 7. Rozkład BPM i Pominięte */}
        {(bins.length > 0 || failed.length > 0) && (
          <GlassCard
            material="tinted"
            tint={0.62}
            blur={16}
            className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3"
          >
            {bins.length > 0 && (
              <div>
                <div className="text-[13px] font-bold text-white mb-2">
                  {isEn ? 'Index BPM distribution' : 'Rozkład BPM w indeksie'}
                </div>
                <div className="grid grid-cols-5 gap-1.5 items-end h-20 pt-2">
                  {bins.map((b: any) => {
                    const maxC = Math.max(1, ...bins.map((x: any) => Number(x.count || 0)));
                    const hPct = Math.max(10, Math.round((Number(b.count || 0) / maxC) * 100));
                    return (
                      <div key={b.label} className="flex flex-col items-center gap-1 h-full justify-end">
                        <span className="text-[10px] font-bold text-white/80">{b.count}</span>
                        <div className="w-full rounded-t-md bg-emerald-400/70" style={{ height: `${Math.max(8, Math.round(hPct * 0.52))}px` }} />
                        <span className="text-[9.5px] text-white/55">{b.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {failed.length > 0 && (
              <div className="border-t border-white/10 pt-2.5 flex flex-col gap-1.5">
                <div className="text-[13px] font-bold text-white/90">
                  {isEn ? `Skipped (${failed.length})` : `Pominięte (${failed.length})`}
                </div>
                {failed.slice(0, 5).map((f: any, idx: number) => (
                  <div key={idx} className="flex items-center justify-between gap-2 text-[11px] text-white/65">
                    <span className="truncate">{f.artist} - {f.title}</span>
                    <span className="text-rose-300 shrink-0">{f.reason}</span>
                  </div>
                ))}
              </div>
            )}
          </GlassCard>
        )}
      </div>
    </div>,
    document.body
  );
});

const HomeMoodsHost = memo(function HomeMoodsHost({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [mood, setMood] = useState<string>(() => (window as any).__activeHomeMood || 'Wszystko');
  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const ensureSlot = () => {
      if (window.state?.view !== 'home') {
        setSlotEl(prev => prev === null ? prev : null);
        return;
      }
      const row = document.querySelector('#viewport .chips-row') as HTMLElement | null;
      if (!row) {
        setSlotEl(prev => prev === null ? prev : null);
        return;
      }
      Array.from(row.children).forEach((ch: any) => {
        if (!ch.classList?.contains('lg-moods-slot')) ch.style.display = 'none';
      });
      let s = row.querySelector(':scope > .lg-moods-slot') as HTMLElement | null;
      if (!s) {
        s = document.createElement('span');
        s.className = 'lg-moods-slot';
        s.style.display = 'contents';
        row.appendChild(s);
      }
      setSlotEl(prev => prev === s ? prev : s);
      const cur = (window as any).__activeHomeMood || 'Wszystko';
      setMood(prev => prev === cur ? prev : cur);
    };

    ensureSlot();
    const obs = new MutationObserver(ensureSlot);
    const vp = document.getElementById('viewport');
    if (vp) obs.observe(vp, { childList: true, subtree: true });
    window.addEventListener('pm-view-sync', ensureSlot);
    window.addEventListener('pm-lang-changed', ensureSlot);
    const t = setInterval(ensureSlot, 200);
    return () => {
      clearInterval(t);
      obs.disconnect();
      window.removeEventListener('pm-view-sync', ensureSlot);
      window.removeEventListener('pm-lang-changed', ensureSlot);
    };
  }, []);

  if (!slotEl || window.state?.view !== 'home') return null;

  const moods: Array<{ id: string; pl: string; en: string }> = [
    { id: 'Wszystko', pl: 'Wszystko', en: 'All' },
    { id: 'Relaks', pl: 'Relaks', en: 'Relax' },
    { id: 'Energia', pl: 'Energia', en: 'Energy' },
    { id: 'Focus', pl: 'Focus', en: 'Focus' },
    { id: 'Synthwave', pl: 'Synthwave', en: 'Synthwave' },
    { id: 'Workout', pl: 'Workout', en: 'Workout' },
  ];

  return createPortal(
    <div className="flex items-center gap-2 w-max py-0.5">
      {moods.map((m) => {
        const active = mood === m.id;
        return (
          <GlassButton
            key={m.id}
            size="sm"
            material={active ? 'tinted' : 'clear'}
            className={
              active
                ? '!h-9 !px-4 shrink-0 whitespace-nowrap !bg-white/25 !border-white/40 !text-white font-bold shadow-lg'
                : '!h-9 !px-4 shrink-0 whitespace-nowrap !bg-zinc-900/70 !border-white/15 !text-white/75 font-medium'
            }
            onClick={() => {
              setMood(m.id);
              (window as any).__activeHomeMood = m.id;
              (window as any).selectHomeMood?.(m.id);
            }}
          >
            {isEn ? m.en : m.pl}
          </GlassButton>
        );
      })}
    </div>,
    slotEl
  );
});

const MainTabsHost = memo(function MainTabsHost({ view, onChange, lang }: { view: string; onChange: (v: string) => void; lang: string }) {
  const mount = document.getElementById('lg-tabs-mount');
  if (!mount) return null;
  const isEn = lang === 'en';
  const options = [
    { value: 'home', label: isEn ? 'Home' : 'Główna', icon: <Home size={16} /> },
    { value: 'library', label: isEn ? 'Library' : 'Biblioteka', icon: <Library size={16} /> },
    { value: 'ai-queue', label: isEn ? 'Session' : 'Ustawienia sesji', icon: SessionSlidersIcon },
  ];
  return createPortal(
    <GlassTabs
      aria-label={isEn ? 'Navigation' : 'Nawigacja'}
      size="md"
      className="w-full bg-zinc-900/75 text-white border border-white/15 shadow-2xl touch-none select-none [&_button]:flex-1 [&_button]:basis-0 [&_button]:flex-col [&_button]:justify-center [&_button]:items-center [&_button]:gap-0.5 [&_button]:py-1.5 [&_button]:px-1 [&_button]:text-[10px] [&_button]:leading-tight [&_button]:text-white/70"
      highlightClassName="!bg-white/20 !text-white !shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
      value={view}
      onValueChange={onChange}
      options={options}
    />,
    mount
  );
});

const BackHeaderHost = memo(function BackHeaderHost({ lang }: { lang: string }) {
  const [curView, setCurView] = useState<string>(() => window.state?.view || 'home');
  const [mountEl, setMountEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const ensureMount = () => {
      const left = document.querySelector('.topbar-left');
      let m = document.getElementById('pm-back-mount');
      if (!m) {
        m = document.createElement('div');
        m.id = 'pm-back-mount';
        if (left) left.insertBefore(m, left.firstChild);
      } else if (left && m.parentElement !== left) {
        left.insertBefore(m, left.firstChild);
      }
      setMountEl(prev => prev === m ? prev : m);
    };
    const sync = () => {
      ensureMount();
      const v = window.state?.view || 'home';
      setCurView(prev => prev === v ? prev : v);
    };
    sync();
    const t = setInterval(sync, 150);
    window.addEventListener('pm-view-sync', sync);
    return () => { clearInterval(t); window.removeEventListener('pm-view-sync', sync); };
  }, []);
  if (!mountEl) return null;
  if (['home', 'library', 'ai-queue'].includes(curView)) return null;
  return createPortal(
    <GlassButton
      aria-label={lang === 'en' ? 'Back' : 'Wstecz'}
      size="sm"
      material="clear"
      className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white"
      onClick={() => {
        if (window.state?.history?.length) window.goBack?.();
        else window.navigate?.(curView === 'playlist' ? 'library' : 'home');
      }}
    >
      <ArrowLeft size={18} />
    </GlassButton>,
    mountEl
  );
});

const ProfileHeaderHost = memo(function ProfileHeaderHost({ lang, setLang }: { lang: string; setLang: (l: string) => void }) {
  const isEn = lang === 'en';
  const [authSig, setAuthSig] = useState<string>('');
  const [mountEl, setMountEl] = useState<HTMLElement | null>(null);
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  useEffect(() => {
    const ensureMount = () => {
      const right = document.querySelector('.topbar-right');
      let m = document.getElementById('pm-profile-mount');
      if (!m) {
        m = document.createElement('div');
        m.id = 'pm-profile-mount';
        if (right) right.appendChild(m);
        else document.body.appendChild(m);
      } else if (right && m.parentElement !== right) {
        right.appendChild(m);
      }
      setMountEl(prev => prev === m ? prev : m);
    };
    const sync = () => {
      ensureMount();
      const st = window.state;
      const tok = st?.accessToken || localStorage.getItem('pm_oauth_tok_v1') || '';
      const demo = Boolean(st?.isDemo);
      const isConn = Boolean(tok || demo);
      const ch = st?.channel;
      const prof = st?.profile;
      const pic = ch?.snippet?.thumbnails?.default?.url || ch?.snippet?.thumbnails?.high?.url || prof?.picture || '';
      const name = ch?.snippet?.title || prof?.name || (demo ? (isEn ? 'Demo Mode' : 'Tryb Demo') : (isConn ? (isEn ? 'YT Profile' : 'Profil YT') : (isEn ? 'Guest' : 'Gość')));
      const nextSig = `${isConn ? 1 : 0}|${name}|${pic}`;
      setAuthSig(prev => prev === nextSig ? prev : nextSig);
    };
    sync();
    const t = setInterval(sync, 450);
    (window as any).__togglePulseProfile = (force?: boolean) => {
      setMenuOpen(prev => typeof force === 'boolean' ? force : !prev);
    };
    window.toggleProfileMenu = (window as any).__togglePulseProfile;
    return () => clearInterval(t);
  }, [isEn]);
  if (!mountEl) return null;
  const [connFlag, name, pic] = authSig.split('|');
  const isConn = connFlag === '1';
  const handleLogout = () => {
    setMenuOpen(false);
    if (typeof (window as any).logout === 'function') {
      (window as any).logout();
    } else {
      if (window.state) {
        window.state.accessToken = null;
        window.state.isDemo = false;
        window.state.profile = null;
        window.state.channel = null;
      }
      localStorage.removeItem('pm_oauth_tok_v1');
      localStorage.removeItem('pm_oauth_exp_v1');
      window.updateAuthHeader?.();
      window.render?.();
    }
  };
  return createPortal(
    <div className="inline-flex items-center gap-1.5">
      <GlassDropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <GlassDropdownMenuTrigger
          aria-label={isEn ? 'Menu' : 'Menu'}
          className="!h-9 !w-9 !px-0 !gap-0 !bg-white/10 !border-white/20 !text-white"
        >
          {pic ? (
            <img src={pic} className="w-7 h-7 rounded-full object-cover pointer-events-none" alt="" />
          ) : (
            <User size={17} className="pointer-events-none" />
          )}
        </GlassDropdownMenuTrigger>
        <GlassDropdownMenuContent align="end" sideOffset={10} className="z-[9999] min-w-[230px] text-white">
          <div className="px-3.5 py-2 border-b border-white/15 mb-1">
            <div className="text-[13.5px] font-bold text-white truncate max-w-[195px]">{name || (isEn ? 'Guest' : 'Gość')}</div>
            <div className="text-[11px] text-white/60 truncate max-w-[195px]">
              {window.state?.channel?.snippet?.customUrl || window.state?.profile?.email || (window.state?.isDemo ? (isEn ? 'Demo Mode' : 'Tryb Demo') : (isConn ? (isEn ? 'Connected to YT Music' : 'Połączono z YT Music') : 'NextMusic'))}
            </div>
          </div>
          {isConn ? (
            <>
              <GlassDropdownMenuItem onSelect={() => window.navigate?.('profile')}>
                <User />
                <span>{isEn ? 'Profile & stats' : 'Profil i statystyki'}</span>
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => (window as any).refreshAllUserData?.()}>
                <RefreshCw />
                <span>{isEn ? 'Refresh library' : 'Odśwież bibliotekę'}</span>
              </GlassDropdownMenuItem>
            </>
          ) : (
            <>
              <GlassDropdownMenuItem onSelect={() => window.connectGoogle?.()}>
                <User />
                <span>{isEn ? 'Connect Google' : 'Połącz konto Google'}</span>
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => (window as any).openClientIdGuide?.()}>
                <Settings />
                <span>{isEn ? 'Client ID + Tutorial' : 'Client ID + Instrukcja'}</span>
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => window.loadDemoMode?.()}>
                <Play />
                <span>{isEn ? 'Demo Mode' : 'Tryb Demo'}</span>
              </GlassDropdownMenuItem>
            </>
          )}
          <GlassDropdownMenuItem onSelect={() => (window as any).openAnalysisSheet?.()}>
            {ActivityIcon}
            <span>{isEn ? 'AI Analysis' : 'Analiza AI'}</span>
          </GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => window.openConfigModal?.()}>
            <Settings />
            <span>{isEn ? 'Settings & API' : 'Ustawienia'}</span>
          </GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => setLang(isEn ? 'pl' : 'en')}>
            <Globe />
            <span>{isEn ? 'Language: English → PL' : 'Język: Polski → EN'}</span>
          </GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => (window as any).openWelcomeScreen?.()}>
            <Sparkles />
            <span>{isEn ? 'Welcome screen' : 'Ekran powitania'}</span>
          </GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => window.openLogsModal?.()}>
            <FileText />
            <span>{isEn ? 'System logs' : 'Logi systemu'}</span>
          </GlassDropdownMenuItem>
          {isConn && (
            <>
              <GlassDropdownMenuSeparator />
              <GlassDropdownMenuItem destructive onSelect={handleLogout}>
                <LogOut />
                <span>{isEn ? 'Log out' : 'Wyloguj się'}</span>
              </GlassDropdownMenuItem>
            </>
          )}
        </GlassDropdownMenuContent>
      </GlassDropdownMenu>
    </div>,
    mountEl
  );
});

const PlaylistCreatorHost = memo(function PlaylistCreatorHost({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [open, setOpen] = useState<boolean>(false);
  const [title, setTitle] = useState<string>('');
  const [privacy, setPrivacy] = useState<string>('private');
  const [saving, setSaving] = useState<boolean>(false);
  const [invalid, setInvalid] = useState<boolean>(false);

  useEffect(() => {
    (window as any).openPlaylistCreator = () => {
      setTitle('');
      setPrivacy('private');
      setInvalid(false);
      setSaving(false);
      setOpen(true);
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setInvalid(false);
      requestAnimationFrame(() => setInvalid(true));
      window.showToast?.(isEn ? 'Enter playlist title' : 'Wpisz tytuł playlisty');
      return;
    }
    setSaving(true);
    try {
      await (window as any).__createPulsePlaylist?.(trimmed, privacy);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <GlassDialog open={open} onOpenChange={setOpen}>
      <GlassDialogContent className="z-[9995] text-white">
        <GlassDialogTitle>{isEn ? 'New playlist' : 'Nowa playlista'}</GlassDialogTitle>
        <form className="flex flex-col gap-3.5" onSubmit={handleSubmit} noValidate>
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-semibold text-white/65 px-1">{isEn ? 'Title' : 'Tytuł'}</label>
            <GlassInput
              size="md"
              placeholder={isEn ? 'Enter playlist name...' : 'Wpisz nazwę playlisty...'}
              clearLabel={isEn ? 'Clear' : 'Wyczyść'}
              value={title}
              onValueChange={(v: string) => { setTitle(v); if (v.trim()) setInvalid(false); }}
              aria-invalid={invalid || undefined}
              className="w-full"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-semibold text-white/65 px-1">{isEn ? 'Visibility' : 'Widoczność'}</label>
            <GlassTabs
              aria-label={isEn ? 'Playlist visibility' : 'Widoczność playlisty'}
              size="sm"
              value={privacy}
              onValueChange={setPrivacy}
              className="w-full bg-white/10 text-white border border-white/15 [&_button]:flex-1 [&_button]:justify-center [&_button]:text-white/70"
              highlightClassName="!bg-white/22 !text-white"
              options={[
                { value: 'private', label: isEn ? 'Private' : 'Prywatna' },
                { value: 'unlisted', label: isEn ? 'Unlisted' : 'Niepubliczna' },
                { value: 'public', label: isEn ? 'Public' : 'Publiczna' },
              ]}
            />
          </div>
          <GlassDialogFooter>
            <GlassDialogClose variant="quiet" disabled={saving}>{isEn ? 'Cancel' : 'Anuluj'}</GlassDialogClose>
            <GlassDialogClose variant="solid" type="submit" disabled={saving}>
              {saving ? (isEn ? 'Creating...' : 'Tworzę...') : (isEn ? 'Create' : 'Dalej')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  );
});

const LibrarySubTabsHost = memo(function LibrarySubTabsHost({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [libTab, setLibTab] = useState<string>(() => (window as any).__pmLibTab || 'cloud');
  const [mountEl, setMountEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const sync = () => {
      if (window.state?.view === 'library') {
        const m = document.getElementById('pm-lib-tabs-mount');
        setMountEl(prev => prev === m ? prev : m);
        const cur = (window as any).__pmLibTab || 'cloud';
        setLibTab(prev => prev === cur ? prev : cur);
      } else {
        setMountEl(prev => prev === null ? prev : null);
      }
    };
    sync();
    const t = setInterval(sync, 150);
    window.addEventListener('pm-view-sync', sync);
    return () => { clearInterval(t); window.removeEventListener('pm-view-sync', sync); };
  }, []);

  if (!mountEl || window.state?.view !== 'library') return null;

  return createPortal(
    <GlassTabs
      aria-label={isEn ? 'Library source' : 'Źródło biblioteki'}
      size="sm"
      className="w-full bg-zinc-900/75 text-white border border-white/15 shadow-lg touch-none select-none [&_button]:flex-1 [&_button]:basis-0 [&_button]:justify-center [&_button]:text-white/75"
      highlightClassName="!bg-white/20 !text-white !shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
      value={libTab}
      onValueChange={(v: string) => {
        setLibTab(v);
        (window as any).__setLibTab?.(v);
      }}
      options={[
        { value: 'cloud', label: isEn ? 'Cloud' : 'Chmura' },
        { value: 'local', label: isEn ? 'Local' : 'Lokalne' },
      ]}
    />,
    mountEl
  );
});

function SliderHost({ min = 0, max = 100, initial = 50, onInput, onChange, registerSetter }: any) {
  const [val, setVal] = useState<number>(Number(initial));
  const valRef = useRef<number>(Number(initial));
  const draggingRef = useRef<boolean>(false);
  const dirtyRef = useRef<boolean>(false);
  const releaseBoundRef = useRef<boolean>(false);

  useEffect(() => {
    registerSetter((v: number) => {
      if (draggingRef.current) return;
      const cl = Math.min(max, Math.max(min, Number(v)));
      valRef.current = cl;
      setVal(cl);
    });
  }, [min, max]);

  const commitRelease = useCallback(() => {
    draggingRef.current = false;
    const wasDirty = dirtyRef.current;
    dirtyRef.current = false;
    const targetVal = valRef.current;
    if (!wasDirty) {
      if (window.state) window.state.isSeeking = false;
      return;
    }
    setTimeout(() => {
      onChange?.(targetVal);
    }, 15);
  }, [onChange]);

  const armReleaseListeners = () => {
    draggingRef.current = true;
    if (releaseBoundRef.current) return;
    releaseBoundRef.current = true;
    const onWinEnd = () => {
      releaseBoundRef.current = false;
      window.removeEventListener('pointerup', onWinEnd, true);
      window.removeEventListener('touchend', onWinEnd, true);
      commitRelease();
    };
    window.addEventListener('pointerup', onWinEnd, true);
    window.addEventListener('touchend', onWinEnd, true);
  };

  const handleDragMove = (v: number) => {
    valRef.current = v;
    setVal(v);
    dirtyRef.current = true;
    onInput?.(v);
  };

  return (
    <div
      className="w-full touch-none select-none [&_.justify-between]:hidden [&_label]:hidden [&_[class*=thumb]]:!h-5 [&_[class*=thumb]]:!w-8"
      style={{ touchAction: 'none' }}
      onPointerDownCapture={armReleaseListeners}
      onTouchStartCapture={armReleaseListeners}
    >
      <RangeSlider min={min} max={max} value={val} onChange={handleDragMove} />
    </div>
  );
}

window.createIos27Slider = function (container: HTMLElement, opts: any) {
  if (!container) return { setValue: () => {} };
  let setter: ((v: number) => void) | null = null;
  getRoot(container).render(
    <SliderHost min={opts.min ?? 0} max={opts.max ?? 100} initial={opts.value ?? 50} onInput={opts.onInput} onChange={opts.onChange} registerSetter={(fn: any) => { setter = fn; }} />
  );
  return { setValue: (v: number) => { if (setter) setter(v); } };
};

function SwitchHost({ initial = false, label = '', onChange, registerSetter }: any) {
  const [checked, setChecked] = useState<boolean>(Boolean(initial));
  useEffect(() => { registerSetter((v: boolean) => setChecked(Boolean(v))); }, []);
  const handleToggle = (next: boolean) => { setChecked(next); onChange?.(next); };
  return (
    <div className="flex items-center justify-between gap-3 w-full">
      {label ? <span className="text-[13px] font-semibold text-white">{label}</span> : null}
      <Switch checked={checked} onChange={handleToggle} label="" />
    </div>
  );
}

window.createGlassSwitch = function (container: HTMLElement, opts: any) {
  if (!container) return { setChecked: () => {} };
  let setter: ((v: boolean) => void) | null = null;
  getRoot(container).render(<SwitchHost initial={opts.checked} label={opts.label || ''} onChange={opts.onChange} registerSetter={(fn: any) => { setter = fn; }} />);
  return { setChecked: (v: boolean) => { if (setter) setter(v); } };
};

type PortalItem = { id: string; target: HTMLElement; node: React.ReactNode };

function LiquidGlassShell() {
  const [lang, setLang] = useAppLang();
  const [view, setView] = useState<string>(window.state?.view || 'home');
  const [qlMode, setQlMode] = useState<string>('queue');
  const [portals, setPortals] = useState<PortalItem[]>([]);

  const handleMainTabChange = useCallback((v: string) => {
    setView(v);
    if (window.state?.view !== v) window.navigate(v);
  }, []);

  useEffect(() => {
    let scanTimer: any = null;
    let lastPortalSig = '';
    const syncView = () => {
      const v = window.state?.view;
      if (v && ['home', 'library', 'ai-queue'].includes(v)) {
        setView(prev => prev === v ? prev : v);
      }
    };

    const wrapFn = (fnName: string, delay = 30) => {
      const orig = (window as any)[fnName];
      if (orig && !orig.__lgWrapped) {
        const wrapped = function (this: any, ...args: any[]) {
          const r = orig.apply(this, args);
          syncView();
          scheduleScan(delay);
          return r;
        };
        (wrapped as any).__lgWrapped = true;
        (window as any)[fnName] = wrapped;
      }
    };

    const isOpen = (id: string) => Boolean(document.getElementById(id)?.classList.contains('open'));

    const scanPortals = () => {
      const en = (localStorage.getItem('pm_lang') || 'pl') === 'en';
      const list: PortalItem[] = [];
      const add = (id: string, sel: string | HTMLElement | null, node: React.ReactNode) => {
        const el = typeof sel === 'string' ? document.querySelector(sel) as HTMLElement | null : sel;
        if (!el) return;
        Array.from(el.children).forEach((ch: any) => {
          if (!ch.classList?.contains('lg-portal-slot')) ch.style.display = 'none';
        });
        let slot = el.querySelector(':scope > .lg-portal-slot') as HTMLElement | null;
        if (!slot) {
          slot = document.createElement('span');
          slot.className = 'lg-portal-slot';
          slot.style.display = 'contents';
          el.appendChild(slot);
        }
        list.push({ id, target: slot, node });
      };
      const replaceBtn = (id: string, sel: string, node: React.ReactNode, show = true) => {
        const btn = document.querySelector(sel) as HTMLElement | null;
        if (!btn || !btn.parentElement) return;
        btn.style.setProperty('display', 'none', 'important'); btn.setAttribute('hidden', 'true');
        let slot = btn.parentElement.querySelector(`:scope > .lg-btn-slot-${id}`) as HTMLElement | null;
        if (!slot) {
          slot = document.createElement('span');
          slot.className = `lg-btn-slot-${id}`;
          slot.style.display = 'contents';
          btn.parentElement.insertBefore(slot, btn);
        }
        if (show) list.push({ id: 'btn-' + id, target: slot, node });
      };

      if (window.state?.view === 'home') {
        replaceBtn('mix-all', '#btn-play-home-mix',
          <GlassButton size="sm" material="tinted" className="bg-zinc-900/75 text-white !h-8 !px-3 text-xs" icon={<Play size={12} />} onClick={() => (document.getElementById('btn-play-home-mix') as HTMLElement | null)?.click()}>{en ? 'Play all' : 'Odtwórz wszystko'}</GlassButton>
        );
        add('connect-grp', '.connect-banner > div:last-child',
          <GlassButtonGroup aria-label="Auth" size="sm" material="tinted" className="bg-zinc-900/85 text-white">
            <GlassButtonGroupItem onClick={() => window.connectGoogle?.()}>{en ? 'Connect Google' : 'Połącz konto Google'}</GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem onClick={() => window.loadDemoMode?.()}>{en ? 'Demo Mode' : 'Tryb Demo'}</GlassButtonGroupItem>
          </GlassButtonGroup>
        );
      } else if (window.state?.view === 'playlist') {
        add('pl-hero-grp', '.hero-banner > div > div:last-child',
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-zinc-900/85 text-white border border-white/15 !px-4 !h-9"
            onClick={() => window.playTrackList?.(window.state.activePlaylist?.tracks || [], 0)}
          >
            <span className="inline-flex items-center gap-1.5 font-semibold"><Play size={13} /><span>{en ? 'Play' : 'Odtwórz'}</span></span>
          </GlassButton>
        );
      } else if (window.state?.view === 'library') {
        const fabMount = document.getElementById('lib-fab-mount');
        if (fabMount) {
          add('lib-fab', fabMount,
            <GlassButton
              aria-label={en ? 'New playlist' : 'Nowa playlista'}
              size="md"
              material="tinted"
              className="bg-zinc-900/85 text-white border border-white/25 shadow-2xl !h-12 !px-5 !rounded-full active:scale-90 transition-transform duration-150"
              onClick={() => (window as any).openPlaylistCreator?.()}
            >
              <span className="inline-flex items-center gap-2 font-bold text-[15px]">
                <Plus size={20} strokeWidth={2.5} />
                <span>{en ? 'New' : 'Nowa'}</span>
              </span>
            </GlassButton>
          );
        }
      } else if (window.state?.view === 'ai-queue') {
        const hdr = document.querySelector('#viewport > .section-header');
        if (hdr) {
          add('ai-open-an', hdr,
            <div className="flex items-center justify-between w-full">
              <div className="section-title">{en ? 'Session settings' : 'Ustawienia sesji'}</div>
              <GlassButton size="sm" material="tinted" className="bg-zinc-900/80 text-white !h-8 !px-3 text-xs border border-white/15" onClick={() => window.openAnalysisSheet?.()}>
                {en ? 'AI Analysis' : 'Analiza AI'}
              </GlassButton>
            </div>
          );
        }
        const sp = document.querySelector('#viewport .sliders-panel');
        if (sp && !document.getElementById('ai-real-switch-wrap')) {
          const swDiv = document.createElement('div');
          swDiv.id = 'ai-real-switch-wrap';
          swDiv.className = 'pt-2 border-t border-white/10';
          sp.appendChild(swDiv);
          window.createGlassSwitch(swDiv, {
            checked: Boolean(window.__lastAnContinuous),
            label: en ? 'Continuous background analysis' : 'Ciągła analiza w tle',
            onChange: async (nextVal: boolean) => {
              window.__lastAnContinuous = nextVal;
              await fetch('/api/worker-config', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ continuous: nextVal }) });
              if (nextVal) await fetch('/api/worker/start', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' });
              else await fetch('/api/worker/stop', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' });
              window.showToast(nextVal ? (en ? 'Continuous analysis enabled' : 'Włączono analizę ciągłą') : (en ? 'Continuous analysis disabled' : 'Wyłączono analizę ciągłą'));
            }
          });
        }
      }

      if (isOpen('np-modal')) {
        replaceBtn('np-close', '#np-close',
          <GlassButton
            aria-label={en ? 'Close' : 'Zamknij'}
            size="sm"
            material="clear"
            className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white"
            onClick={() => ((window as any).__smoothCloseNpModal ? (window as any).__smoothCloseNpModal() : window.openNowPlaying?.(false))}
          >
            <ChevronDown size={18} />
          </GlassButton>
        );
        replaceBtn('np-yt', '#np-yt-orig',
          <GlassButton size="sm" material="tinted" className="bg-zinc-900/75 text-white !h-9 !px-3 text-xs" icon={<Tv size={14} />} onClick={() => window.toggleVideoBox?.()}>{en ? 'YT Video' : 'Wideo YT'}</GlassButton>
        );
        const skipHost = document.getElementById('np-smart-skips');
        if (skipHost) {
          const btns = Array.from(skipHost.querySelectorAll('button')).filter(b => !b.closest('.lg-portal-slot')).map((b) => ({
            label: b.textContent || '', sk: b.getAttribute('data-sk') || ''
          }));
          if (btns.length >= 2) {
            add('np-skips', skipHost,
              <GlassButtonGroup aria-label="Skip" size="sm" material="tinted" className="bg-zinc-900/80 text-white">
                {btns.map((b, i) => (
                  <React.Fragment key={b.sk || i}>
                    {i > 0 && <GlassButtonGroupSeparator />}
                    <GlassButtonGroupItem onClick={() => (document.querySelector(`#np-smart-skips [data-sk="${b.sk}"]`) as HTMLElement | null)?.click()}>{b.label}</GlassButtonGroupItem>
                  </React.Fragment>
                ))}
              </GlassButtonGroup>
            );
          }
        }
        add('np-bottom-tabs', '#np-modal > div:last-child',
          <div className="flex items-center justify-center gap-3 w-full max-w-[290px] mx-auto">
            <GlassButton
              size="sm"
              material="clear"
              className="flex-1 !h-10 !bg-white/10 !border-white/20 !text-white font-semibold"
              onClick={() => window.openQlSheet?.('queue')}
            >
              {en ? 'Queue' : 'Kolejka'}
            </GlassButton>
            <GlassButton
              size="sm"
              material="clear"
              className="flex-1 !h-10 !bg-white/10 !border-white/20 !text-white font-semibold"
              onClick={() => window.openQlSheet?.('lyrics')}
            >
              {en ? 'Lyrics' : 'Tekst'}
            </GlassButton>
          </div>
        );
      }

      if (isOpen('ql-sheet')) {
        replaceBtn('ql-save', '#ql-save-btn',
          <GlassButton size="sm" material="tinted" className="bg-zinc-900/75 text-white !h-8 !px-3 text-xs" icon={<Bookmark size={13} />} onClick={() => (document.getElementById('ql-save-btn') as HTMLElement | null)?.click()}>{en ? 'Save' : 'Zapisz'}</GlassButton>
        );
        const activeQlBtn = document.querySelector('.ql-tab-btn.active')?.getAttribute('data-m');
        if (activeQlBtn && activeQlBtn !== qlMode) setQlMode(activeQlBtn);
        add('ql-tabs', '.ql-tab-pills',
          <GlassTabs
            aria-label={en ? 'Queue and Lyrics' : 'Kolejka i Tekst'} size="sm" value={activeQlBtn || qlMode}
            className="bg-zinc-900/75 text-white border border-white/15 touch-none [&_button]:!text-white/75"
            highlightClassName="!bg-white/20 !text-white"
            onValueChange={(m: string) => {
              setQlMode(m);
              (document.querySelector(`.ql-tab-btn[data-m="${m}"]`) as HTMLElement | null)?.click();
            }}
            options={[
              { value: 'queue', label: en ? 'Queue' : 'Kolejka' },
              { value: 'lyrics', label: en ? 'Lyrics' : 'Tekst' },
            ]}
          />
        );
      }

      if (isOpen('config-modal')) {
        add('cfg-actions', '#config-modal .modal-actions',
          <GlassButtonGroup aria-label="Settings" size="sm" material="tinted" className="bg-zinc-900/85 text-white">
            <GlassButtonGroupItem onClick={() => { window.closeConfigModal?.(); window.openLogsModal?.(); }}>{en ? 'Logs' : 'Logi'}</GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem onClick={() => { window.loadDemoMode?.(); window.closeConfigModal?.(); }}>Demo</GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem onClick={() => window.closeConfigModal?.()}>{en ? 'Cancel' : 'Anuluj'}</GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem onClick={() => window.saveConfigAndConnect?.()} className="text-rose-400 font-bold">{en ? 'Connect' : 'Połącz'}</GlassButtonGroupItem>
          </GlassButtonGroup>
        );
      }

      if (isOpen('logs-modal')) {
        replaceBtn('logs-close', '#btn-close-logs',
          <GlassButton aria-label={en ? 'Close' : 'Zamknij'} size="sm" material="tinted" className="bg-zinc-900/75 text-white !min-h-8 !min-w-8 !h-8 !w-8 !p-0" onClick={() => (document.getElementById('btn-close-logs') as HTMLElement | null)?.click()}><X size={15} /></GlassButton>
        );
        add('logs-actions', '#logs-modal .modal-actions',
          <GlassButtonGroup aria-label="Logs" size="sm" material="tinted" className="bg-zinc-900/85 text-white">
            <GlassButtonGroupItem onClick={() => (document.getElementById('btn-clear-logs') as HTMLElement | null)?.click()}>{en ? 'Clear' : 'Wyczyść'}</GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem onClick={() => (document.getElementById('btn-copy-logs') as HTMLElement | null)?.click()}>{en ? 'Copy' : 'Kopiuj'}</GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem onClick={() => (document.getElementById('btn-refresh-logs') as HTMLElement | null)?.click()}>{en ? 'Refresh' : 'Odśwież'}</GlassButtonGroupItem>
          </GlassButtonGroup>
        );
      }

      const sig = list.map(x => x.id).join('|') + '::' + (en ? 'en' : 'pl') + '::' + (window.state?.view || '') + '::' + Boolean(window.state?.accessToken || window.state?.isDemo) + '::' + qlMode + '::' + Boolean(document.getElementById('lib-fab-mount'));
      const allConnected = list.every(x => x.target && x.target.isConnected);
      if (allConnected && sig === lastPortalSig) return;
      lastPortalSig = sig;
      setPortals(list);
    };

    const scheduleScan = (delay = 30) => {
      clearTimeout(scanTimer);
      scanTimer = setTimeout(scanPortals, delay);
    };

    ['navigate', 'goBack', 'render', 'updateAuthHeader', 'openConfigModal', 'closeConfigModal', 'openLogsModal', 'openAnalysisSheet', 'openQlSheet', 'openNowPlaying'].forEach(fn => wrapFn(fn, 45));

    const obs = new MutationObserver(() => scheduleScan(50));
    const vp = document.getElementById('viewport');
    if (vp) obs.observe(vp, { childList: true });
    ['np-modal', 'ql-sheet', 'an-sheet', 'artist-sheet', 'config-modal', 'logs-modal'].forEach(id => {
      const el = document.getElementById(id);
      if (el) obs.observe(el, { attributes: true, attributeFilter: ['class'] });
    });
    const qlBody = document.getElementById('ql-body');
    if (qlBody) obs.observe(qlBody, { childList: true });
    obs.observe(document.body, { childList: true });
    window.addEventListener('pm-lang-changed', () => scheduleScan(10));

    scanPortals();
    return () => { clearTimeout(scanTimer); obs.disconnect(); };
  }, []);

  return (
    <>
      <WelcomeScreenHost lang={lang} setLang={setLang} />
      <AnalysisSheetHost lang={lang} />
      <HomeMoodsHost lang={lang} />
      <MainTabsHost view={view} onChange={handleMainTabChange} lang={lang} />
      <BackHeaderHost lang={lang} />
      <ProfileHeaderHost lang={lang} setLang={setLang} />
      <LibrarySubTabsHost lang={lang} />
      <PlaylistCreatorHost lang={lang} />
      {portals.map(p => createPortal(p.node, p.target, p.id))}
    </>
  );
}

function boot() {
  let host = document.getElementById('lg-react-shell-root');
  if (!host) { host = document.createElement('div'); host.id = 'lg-react-shell-root'; document.body.appendChild(host); }
  createRoot(host).render(<LiquidGlassShell />);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
