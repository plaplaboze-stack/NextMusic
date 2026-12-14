import React, { Component, useEffect, useState, useCallback, useRef, memo } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { createPortal } from 'react-dom';
import {
  Home, Library, Settings, ChevronDown, User, X, Play, RefreshCw,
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
    fetchAiRecommendations?: (o: any) => Promise<any>;
    openConfigModal?: () => void; closeConfigModal?: () => void;
    loadDemoMode?: () => void; saveConfigAndConnect?: () => void; connectGoogle?: () => void;
    openNowPlaying?: (open: boolean) => void; openQlSheet?: (m: string) => void;
    toggleProfileMenu?: (force?: boolean) => void; updateAuthHeader?: () => void;
    openLogsModal?: () => void; openAnalysisSheet?: () => void; closeAnalysisSheet?: () => void;
    playTrackList?: (t: any[], i: number) => void;
    playQueueIndex?: (i: number) => void;
    togglePlay?: () => void; nextTrack?: () => void; prevTrack?: () => void;
    toggleShuffle?: () => void; toggleRepeat?: () => void;
    seekToSec?: (s: number) => void;
    sendEvent?: (t: string, tr: any, ex?: any) => Promise<any>;
    __bumpQueueRevision?: () => void;
    __pmRealTimeSec?: () => number;
    __pmRealDurSec?: () => number;
    __pmNativeState?: any;
    __pmTrackBeats?: any;
    __loadBeatsForTrack?: (tr: any) => void;
    __smoothCloseNpModal?: () => void;
    __lastAnContinuous?: boolean;
    __getLang?: () => string; __setLang?: (l: string) => void;
    selectHomeMood?: (m: string) => void;
    openArtistPanel?: (name: string, bid?: string) => void;
    openGamesModal?: () => void;
    openAudioSyncModal?: () => void;
    __getAudioOffsetMs?: () => number;
    __pmSyncedTimeSec?: () => number;
    __getLyricsNudgeMs?: () => number;
    __pmCurrentLyrics?: { id: string; lines: Array<{ time: number; text: string }>; synced: boolean };
    __pmCoverPalette?: { r1: number; g1: number; b1: number; r2: number; g2: number; b2: number };
    PulseNative?: { getYtCookies?: () => string; openYtMusicLogin?: () => void };
  }
}

class HostErrorBoundary extends Component<{ name?: string; fallback?: React.ReactNode; children: React.ReactNode }, { err: boolean }> {
  constructor(props: any) {
    super(props);
    this.state = { err: false };
  }
  static getDerivedStateFromError() { return { err: true }; }
  componentDidCatch(e: any) { console.warn('[HostBoundary]', this.props.name, e); }
  render() {
    if (this.state.err) return this.props.fallback ?? null;
    return this.props.children;
  }
}

const roots = new WeakMap<HTMLElement, Root>();
function getRoot(el: HTMLElement): Root {
  let r = roots.get(el);
  if (!r) { r = createRoot(el); roots.set(el, r); }
  return r;
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem}`;
}

function thumbOf(tr: any): string {
  if (!tr) return '/icon-192.png';
  if (tr.audioUrl) return '/icon-192.png';
  const raw = tr.thumb || tr.fallbackThumb || '';
  const vid = tr.id || '';
  if (!raw && !vid) return '/icon-192.png';
  return `/api/thumb?id=${encodeURIComponent(vid)}&u=${encodeURIComponent(raw)}`;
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

const ShuffleIcon = (
  <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor">
    <path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z" />
  </svg>
);

const RepeatIcon = (
  <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor">
    <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" />
  </svg>
);

const PrevIcon = (
  <svg viewBox="0 0 24 24" width={28} height={28} fill="currentColor">
    <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
  </svg>
);

const NextIcon = (
  <svg viewBox="0 0 24 24" width={28} height={28} fill="currentColor">
    <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
  </svg>
);

const GameIcon = (
  <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round">
    <line x1="6" x2="10" y1="12" y2="12" /><line x1="8" x2="8" y1="10" y2="14" />
    <line x1="15" x2="15.01" y1="13" y2="13" /><line x1="18" x2="18.01" y1="11" y2="11" />
    <rect width="20" height="12" x="2" y="6" rx="4" />
  </svg>
);

function decodeB64Bytes(b64: string): Uint8Array | null {
  if (!b64) return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

window.__getAudioOffsetMs = function (): number {
  const v = Number(localStorage.getItem('pm_audio_offset_ms') || 0);
  return Number.isFinite(v) ? Math.max(-300, Math.min(1500, v)) : 0;
};

window.__pmSyncedTimeSec = function (): number {
  const raw = Number(window.__pmRealTimeSec?.() || 0);
  const offSec = (window.__getAudioOffsetMs?.() || 0) / 1000;
  return Math.max(0, raw - offSec);
};

const PlayVisualizerButton = memo(function PlayVisualizerButton({
  playing,
  onClick,
}: {
  playing: boolean;
  onClick: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothRef = useRef<Float32Array>(new Float32Array(28));
  const specCacheRef = useRef<{ b64: string; bytes: Uint8Array | null }>({ b64: '', bytes: null });
  const fftHistRef = useRef<Array<{ t: number; fft16: number[]; bass: number }>>([]);
  const agcRef = useRef<{ peak: number; floor: number }>({ peak: 0.45, floor: 0.08 });
  const playingRef = useRef<boolean>(playing);
  playingRef.current = playing;

  useEffect(() => {
    let raf = 0;
    const draw = (nowMs: number) => {
      const cvs = canvasRef.current;
      if (cvs) {
        const ctx = cvs.getContext('2d');
        if (ctx) {
          const W = cvs.width;
          const H = cvs.height;
          const cx = W / 2;
          const cy = H / 2;
          ctx.clearRect(0, 0, W, H);

          const isPlay = playingRef.current;
          const ns = window.__pmNativeState;
          const tb = window.__pmTrackBeats;
          const offsetMs = window.__getAudioOffsetMs?.() || 0;
          const posMs = (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) * 1000;

          if (isPlay && ns?.hasVis && Array.isArray(ns.fft16) && ns.fft16.length >= 16) {
            const hist = fftHistRef.current;
            hist.push({ t: nowMs, fft16: [...ns.fft16], bass: Number(ns.bass || 0) });
            if (hist.length > 130) hist.shift();
          }

          const raw16 = new Float32Array(16);
          let bassVal = 0;

          if (isPlay && ns?.hasVis && Array.isArray(ns.fft16) && ns.fft16.length >= 16) {
            let sample = { fft16: ns.fft16, bass: Number(ns.bass || 0) };
            if (offsetMs > 30 && fftHistRef.current.length > 0) {
              const targetT = nowMs - offsetMs;
              const hist = fftHistRef.current;
              let best = hist[0];
              for (let i = hist.length - 1; i >= 0; i--) {
                best = hist[i];
                if (hist[i].t <= targetT) break;
              }
              sample = best;
            }
            for (let i = 0; i < 16; i++) raw16[i] = Math.min(1, Number(sample.fft16[i] || 0) / 255);
            bassVal = Math.min(1, Number(sample.bass || 0) / 255);
          } else if (isPlay && tb?.spec_b64) {
            if (specCacheRef.current.b64 !== tb.spec_b64) {
              specCacheRef.current = { b64: tb.spec_b64, bytes: decodeB64Bytes(tb.spec_b64) };
            }
            const bytes = specCacheRef.current.bytes;
            const stepMs = Number(tb.step_ms || 45);
            if (bytes && bytes.length >= 16) {
              const fIdx = Math.min(Math.floor(bytes.length / 16) - 1, Math.max(0, Math.floor(posMs / stepMs)));
              const base = fIdx * 16;
              for (let i = 0; i < 16; i++) raw16[i] = bytes[base + i] / 255;
              bassVal = (raw16[0] + raw16[1] + raw16[2]) / 3;
            }
          } else if (isPlay) {
            const t = (nowMs - Math.max(0, offsetMs)) * 0.004;
            for (let i = 0; i < 16; i++) {
              raw16[i] = 0.22 + 0.20 * Math.abs(Math.sin(t + i * 0.55));
            }
            bassVal = 0.35 + 0.25 * Math.abs(Math.sin(t * 1.4));
          }

          // Adaptacyjny kontrast (zapobiega pelnemu kolku na glosnych utworach)
          if (isPlay) {
            let fMin = 1, fMax = 0;
            for (let i = 0; i < 16; i++) {
              if (raw16[i] < fMin) fMin = raw16[i];
              if (raw16[i] > fMax) fMax = raw16[i];
            }
            const agc = agcRef.current;
            agc.peak = fMax > agc.peak ? (agc.peak * 0.65 + fMax * 0.35) : Math.max(0.28, agc.peak * 0.988);
            agc.floor = fMin < agc.floor ? (agc.floor * 0.70 + fMin * 0.30) : (agc.floor * 0.985 + fMin * 0.015);
            const span = Math.max(0.18, agc.peak - agc.floor * 0.65);
            for (let i = 0; i < 16; i++) {
              const norm = Math.max(0, Math.min(1, (raw16[i] - agc.floor * 0.65) / span));
              raw16[i] = Math.pow(norm, 1.38);
            }
          }

          if (isPlay && Array.isArray(tb?.beats)) {
            for (let i = 0; i < tb.beats.length; i++) {
              const dt = posMs - tb.beats[i].t;
              if (dt >= -20 && dt <= 140 && tb.beats[i].k === 'kick') {
                const env = Math.max(0, 1 - Math.abs(dt) / 140);
                bassVal = Math.max(bassVal, 0.55 + 0.45 * env);
                break;
              }
            }
          }

          const smooth = smoothRef.current;
          const nBars = 28;
          for (let i = 0; i < nBars; i++) {
            const bIdx = Math.floor((i / nBars) * 16);
            const nextIdx = Math.min(15, bIdx + 1);
            const target = isPlay ? (raw16[bIdx] * 0.65 + raw16[nextIdx] * 0.35) : 0.04;
            const coef = target > smooth[i] ? 0.58 : 0.17;
            smooth[i] += (target - smooth[i]) * coef;
          }

          const glowR = (W * 0.35) + bassVal * (W * 0.14);
          const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, glowR);
          grad.addColorStop(0, `rgba(255, 62, 95, ${(0.24 + bassVal * 0.40).toFixed(2)})`);
          grad.addColorStop(0.58, `rgba(255, 115, 66, ${(0.10 + bassVal * 0.18).toFixed(2)})`);
          grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, W * 0.49, 0, Math.PI * 2);
          ctx.fill();

          const innerR = W * 0.29;
          const maxLen = W * 0.18;
          for (let i = 0; i < nBars; i++) {
            const ang = (i / nBars) * Math.PI * 2 - Math.PI / 2;
            const len = 3 + smooth[i] * maxLen;
            const x0 = cx + Math.cos(ang) * innerR;
            const y0 = cy + Math.sin(ang) * innerR;
            const x1 = cx + Math.cos(ang) * (innerR + len);
            const y1 = cy + Math.sin(ang) * (innerR + len);
            const hue = 345 + (i / nBars) * 42;
            ctx.strokeStyle = `hsla(${hue % 360}, 95%, ${58 + smooth[i] * 26}%, ${0.50 + smooth[i] * 0.50})`;
            ctx.lineWidth = 3.1;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={playing ? 'Pause' : 'Play'}
      className="relative w-[74px] h-[74px] rounded-full flex items-center justify-center border border-white/25 bg-zinc-950/75 shadow-[0_10px_28px_rgba(0,0,0,0.58),inset_0_1px_1px_rgba(255,255,255,0.28)] active:scale-95 transition-transform overflow-hidden"
    >
      <canvas ref={canvasRef} width={148} height={148} className="absolute inset-0 w-full h-full pointer-events-none" />
      <span className="relative z-10 text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.8)]">
        {playing ? (
          <svg viewBox="0 0 24 24" width={28} height={28} fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z" /></svg>
        ) : (
          <svg viewBox="0 0 24 24" width={28} height={28} fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
        )}
      </span>
    </button>
  );
});

const QueueCoverCarousel = memo(function QueueCoverCarousel({
  queue,
  queueSig,
  curIdx,
  onNext,
  onPrev,
}: {
  queue: any[];
  queueSig: string;
  curIdx: number;
  onNext: () => void;
  onPrev: () => void;
}) {
  const [dragX, setDragX] = useState<number>(0);
  const [animMode, setAnimMode] = useState<'none' | 'next' | 'prev' | 'snap'>('none');
  const startRef = useRef<{ x: number; y: number; t: number; locked: 'h' | 'v' | null }>({
    x: 0, y: 0, t: 0, locked: null,
  });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const hasNext = queue.length > 1;
  const hasPrev = queue.length > 1;

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1 || animMode === 'next' || animMode === 'prev') return;
    startRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), locked: null };
    setAnimMode('none');
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startRef.current.x;
    const dy = e.touches[0].clientY - startRef.current.y;
    if (!startRef.current.locked) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      startRef.current.locked = Math.abs(dx) >= Math.abs(dy) ? 'h' : 'v';
    }
    if (startRef.current.locked === 'h') {
      e.stopPropagation();
      setDragX(dx);
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (startRef.current.locked !== 'h') {
      setDragX(0);
      return;
    }
    e.stopPropagation();
    const dt = Math.max(1, Date.now() - startRef.current.t);
    const vel = dragX / dt;
    const width = containerRef.current?.clientWidth || 300;

    if (dragX < -54 || (dragX < -20 && vel < -0.35)) {
      if (hasNext) {
        setAnimMode('next');
        setDragX(-width);
        setTimeout(() => { onNext(); setAnimMode('none'); setDragX(0); }, 250);
        return;
      }
    } else if (dragX > 54 || (dragX > 20 && vel > 0.35)) {
      if (hasPrev) {
        setAnimMode('prev');
        setDragX(width);
        setTimeout(() => { onPrev(); setAnimMode('none'); setDragX(0); }, 250);
        return;
      }
    }
    setAnimMode('snap');
    setDragX(0);
    setTimeout(() => setAnimMode('none'), 240);
  };

  const cur = queue[curIdx] || { id: '', title: 'NextMusic', thumb: '/icon-192.png' };
  const next1 = queue.length > 1 ? queue[(curIdx + 1) % queue.length] : null;
  const next2 = queue.length > 2 ? queue[(curIdx + 2) % queue.length] : null;
  const next3 = queue.length > 3 ? queue[(curIdx + 3) % queue.length] : null;
  const prev1 = queue.length > 1 ? queue[(curIdx - 1 + queue.length) % queue.length] : null;

  const w = 260;
  const p = Math.max(-1, Math.min(1, dragX / w));
  const nextLift = p < 0 ? Math.abs(p) : 0;
  const prevCome = p > 0 ? p : 0;
  const transitionCss = animMode === 'none' ? 'none' : 'transform 0.26s cubic-bezier(0.22, 1.15, 0.36, 1), opacity 0.22s ease, filter 0.22s ease';

  const stackCards: Array<{ track: any; depth: number; key: string }> = [];
  if (next3) stackCards.push({ track: next3, depth: 3, key: `n3_${next3.id}_${curIdx}` });
  if (next2) stackCards.push({ track: next2, depth: 2, key: `n2_${next2.id}_${curIdx}` });
  if (next1) stackCards.push({ track: next1, depth: 1, key: `n1_${next1.id}_${curIdx}` });

  const totalDots = Math.min(6, Math.max(1, queue.length));
  const activeDot = queue.length <= 6 ? curIdx : Math.min(5, Math.floor((curIdx / Math.max(1, queue.length - 1)) * 5));
  const cardDim = 'clamp(206px, min(64vw, 31vh), 252px)';
  const baseShift = stackCards.length > 0 ? 28 : 0;

  return (
    <div className="w-full flex flex-col items-center my-auto py-0.5" data-np-carousel="1">
      <div
        ref={containerRef}
        className="relative w-full max-w-[360px] flex items-center justify-center touch-pan-y select-none"
        style={{ height: 'clamp(220px, 32.5vh, 268px)' }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        {stackCards.map(({ track, depth, key }) => {
          const effDepth = Math.max(0, depth - nextLift + prevCome * 0.45);
          const tx = baseShift - effDepth * 33;
          const sc = Math.max(0.70, 1 - effDepth * 0.095);
          const op = Math.max(0.35, 1 - effDepth * 0.20);
          const br = Math.max(0.50, 1 - effDepth * 0.16);
          return (
            <div
              key={key}
              className="absolute rounded-[24px] overflow-hidden border border-white/25 shadow-[0_18px_40px_rgba(0,0,0,0.68)] bg-zinc-900 pointer-events-none"
              style={{ width: cardDim, height: cardDim, zIndex: 10 - depth, transform: `translate3d(${tx}px, 0, 0) scale(${sc})`, opacity: op, filter: `brightness(${br})`, transition: transitionCss }}
            >
              <img src={thumbOf(track)} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/icon-192.png'; }} className="w-full h-full object-cover" />
            </div>
          );
        })}

        {prev1 && prevCome > 0.01 && (
          <div
            className="absolute rounded-[24px] overflow-hidden border border-white/30 shadow-[0_22px_50px_rgba(0,0,0,0.72)] bg-zinc-900 pointer-events-none"
            style={{ width: cardDim, height: cardDim, zIndex: 35, transform: `translate3d(${-270 + dragX + baseShift}px, 0, 0) rotate(${(1 - prevCome) * -6}deg) scale(${0.92 + 0.08 * prevCome})`, opacity: Math.min(1, 0.35 + prevCome * 0.65), transition: transitionCss }}
          >
            <img src={thumbOf(prev1)} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/icon-192.png'; }} className="w-full h-full object-cover" />
          </div>
        )}

        <div
          className="relative rounded-[24px] overflow-hidden border border-white/30 shadow-[0_24px_54px_rgba(0,0,0,0.75)] bg-zinc-900"
          style={{
            width: cardDim,
            height: cardDim,
            zIndex: 25,
            transform: `translate3d(${baseShift + (dragX < 0 ? dragX : -prevCome * 33)}px, 0, 0) rotate(${dragX < 0 ? p * 7 : 0}deg) scale(${dragX < 0 ? 1 - nextLift * 0.08 : 1 - prevCome * 0.10})`,
            opacity: dragX < 0 ? Math.max(0.15, 1 - nextLift * 0.85) : Math.max(0.55, 1 - prevCome * 0.35),
            transition: transitionCss,
          }}
        >
          <img id="np-cover" src={thumbOf(cur)} alt={cur.title || ''} onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/icon-192.png'; }} className="w-full h-full object-cover pointer-events-none" />
          <div className="absolute inset-0 rounded-[24px] ring-1 ring-inset ring-white/25 pointer-events-none" />
        </div>
      </div>

      {queue.length > 1 && (
        <div className="flex items-center justify-center gap-1.5 mt-2">
          {Array.from({ length: totalDots }).map((_, i) => (
            <span key={i} className={i === activeDot ? 'w-4 h-1.5 rounded-full bg-white transition-all duration-200' : 'w-1.5 h-1.5 rounded-full bg-white/30 transition-all duration-200'} />
          ))}
        </div>
      )}
    </div>
  );
});

function extractCoverPalette(imgUrl: string, cb: (pal: { r1: number; g1: number; b1: number; r2: number; g2: number; b2: number }) => void) {
  if (!imgUrl || imgUrl === '/icon-192.png') {
    cb({ r1: 58, g1: 24, b1: 42, r2: 24, g2: 46, b2: 72 });
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = 16; c.height = 16;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      const buckets: Array<{ r: number; g: number; b: number; w: number }> = [
        { r: 0, g: 0, b: 0, w: 0 },
        { r: 0, g: 0, b: 0, w: 0 },
      ];
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const i = (y * 16 + x) * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const lum = (max + min) / 510;
          const sat = max === min ? 0 : (max - min) / (max + min > 255 ? (510 - max - min) : (max + min));
          const wt = (0.15 + sat * 1.8) * (lum > 0.08 && lum < 0.90 ? 1.0 : 0.25);
          const bi = y < 8 ? 0 : 1;
          buckets[bi].r += r * wt;
          buckets[bi].g += g * wt;
          buckets[bi].b += b * wt;
          buckets[bi].w += wt;
        }
      }
      const norm = (bk: { r: number; g: number; b: number; w: number }, fb: [number, number, number]) => {
        if (bk.w <= 0.1) return fb;
        let r = Math.round(bk.r / bk.w), g = Math.round(bk.g / bk.w), b = Math.round(bk.b / bk.w);
        const mx = Math.max(r, g, b, 1);
        if (mx > 195) { const s = 195 / mx; r = Math.round(r * s); g = Math.round(g * s); b = Math.round(b * s); }
        if (mx < 55) { const s = 68 / mx; r = Math.min(200, Math.round(r * s)); g = Math.min(200, Math.round(g * s)); b = Math.min(200, Math.round(b * s)); }
        return [r, g, b] as [number, number, number];
      };
      const [r1, g1, b1] = norm(buckets[0], [64, 28, 48]);
      const [r2, g2, b2] = norm(buckets[1], [28, 44, 72]);
      cb({ r1, g1, b1, r2, g2, b2 });
    } catch {
      cb({ r1: 58, g1: 24, b1: 42, r2: 24, g2: 46, b2: 72 });
    }
  };
  img.onerror = () => cb({ r1: 58, g1: 24, b1: 42, r2: 24, g2: 46, b2: 72 });
  img.src = imgUrl;
}

const NpLiveLyric = memo(function NpLiveLyric() {
  const [text, setText] = useState<string>('');
  useEffect(() => {
    const update = () => {
      if (!document.getElementById('np-modal')?.classList.contains('open')) return;
      const curr = window.state?.queue?.[window.state?.currentIndex];
      const lyr = window.__pmCurrentLyrics;
      if (!curr || !lyr || lyr.id !== curr.id || !lyr.synced || !lyr.lines?.length) {
        setText(prev => (prev === '' ? prev : ''));
        return;
      }
      const nudgeSec = (window.__getLyricsNudgeMs?.() || 0) / 1000;
      const pos = Math.max(0, (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) + nudgeSec);
      let nextTxt = '';
      for (let i = 0; i < lyr.lines.length; i++) {
        const t = Number(lyr.lines[i].time);
        if (t >= 0 && pos >= t - 0.14) nextTxt = lyr.lines[i].text || '';
        else if (t >= 0) break;
      }
      setText(prev => (prev === nextTxt ? prev : nextTxt));
    };
    update();
    window.addEventListener('pm-lyrics-ready', update);
    const t = setInterval(update, 180);
    return () => { clearInterval(t); window.removeEventListener('pm-lyrics-ready', update); };
  }, []);

  if (!text) return null;
  return (
    <button
      type="button"
      onClick={() => window.openQlSheet?.('lyrics')}
      className="w-full text-center px-3 py-1 my-0.5 rounded-full bg-white/10 border border-white/15 text-[12.5px] font-semibold text-white/95 truncate active:scale-98 transition-transform"
    >
      ♪ {text}
    </button>
  );
});

const NpProgressBar = memo(function NpProgressBar() {
  const [time, setTime] = useState<{ pos: number; dur: number }>({
    pos: window.__pmRealTimeSec?.() || 0,
    dur: window.__pmRealDurSec?.() || 0,
  });
  const seekingRef = useRef<boolean>(false);

  useEffect(() => {
    const t = setInterval(() => {
      if (!document.getElementById('np-modal')?.classList.contains('open') || seekingRef.current) return;
      const pos = Math.floor(window.__pmRealTimeSec?.() || 0);
      const dur = Math.floor(window.__pmRealDurSec?.() || 0);
      setTime(prev => (prev.pos === pos && prev.dur === dur ? prev : { pos, dur }));
    }, 320);
    return () => clearInterval(t);
  }, []);

  const pct = time.dur > 0 ? Math.min(100, Math.max(0, (time.pos / time.dur) * 100)) : 0;
  return (
    <div
      className="mt-1.5 px-1"
      data-np-slider="1"
      onTouchStart={(e) => e.stopPropagation()}
      onPointerDown={(e) => { e.stopPropagation(); seekingRef.current = true; }}
      onPointerUp={() => { seekingRef.current = false; }}
      onTouchEnd={() => { seekingRef.current = false; }}
    >
      <div className="flex justify-between text-[11px] font-medium text-white/55 mb-1 tabular-nums">
        <span id="np-curr">{fmtSec(time.pos)}</span>
        <span id="np-total">{fmtSec(time.dur)}</span>
      </div>
      <RangeSlider
        min={0}
        max={100}
        step={1}
        value={Math.round(pct)}
        label=""
        showValue={false}
        theme="dark"
        color="#ffffff"
        size="sm"
        onChange={(v: number) => {
          if (time.dur > 0) {
            const ns = (v / 100) * time.dur;
            setTime(prev => ({ ...prev, pos: Math.floor(ns) }));
            window.seekToSec?.(ns);
          }
        }}
      />
    </div>
  );
});

const NowPlayingHost = memo(function NowPlayingHost({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [snap, setSnap] = useState(() => ({
    queue: [...(window.state?.queue || [])],
    qSig: (window.state?.queue || []).map((t: any) => t?.id || '').join('|'),
    idx: window.state?.currentIndex ?? -1,
    playing: Boolean(window.state?.isPlaying),
    shuffle: Boolean(window.state?.shuffle),
    repeat: Boolean(window.state?.repeat),
  }));
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const lastPaletteSrcRef = useRef<string>('');

  const syncNow = useCallback(() => {
    const q = window.state?.queue || [];
    const qSig = q.map((t: any) => t?.id || '').join('|');
    const idx = window.state?.currentIndex ?? -1;
    const playing = Boolean(window.state?.isPlaying);
    const shuffle = Boolean(window.state?.shuffle);
    const repeat = Boolean(window.state?.repeat);
    setSnap(prev => {
      if (prev.qSig === qSig && prev.idx === idx && prev.playing === playing && prev.shuffle === shuffle && prev.repeat === repeat) {
        return prev;
      }
      return { queue: [...q], qSig, idx, playing, shuffle, repeat };
    });
  }, []);

  useEffect(() => {
    window.addEventListener('pm-np-sync', syncNow);
    window.addEventListener('pm-queue-updated', syncNow);
    const t = setInterval(() => {
      if (!document.getElementById('np-modal')?.classList.contains('open')) return;
      syncNow();
    }, 350);

    const npEl = document.getElementById('np-modal');
    if (npEl && !npEl.dataset.swipeDownBoundV4) {
      npEl.dataset.swipeDownBoundV4 = '1';
      let sy = 0, sx = 0, cy = 0, st = 0, trk = false, drg = false;
      const onTS = (e: TouchEvent) => {
        if (e.touches.length !== 1) return;
        const tgt = e.target as HTMLElement | null;
        if (tgt?.closest('button, a, input, [data-np-slider], [data-np-rate], [role="slider"]')) return;
        sy = cy = e.touches[0].clientY;
        sx = e.touches[0].clientX;
        st = Date.now();
        trk = true; drg = false;
      };
      const onTM = (e: TouchEvent) => {
        if (!trk || e.touches.length !== 1) return;
        const dy = e.touches[0].clientY - sy;
        const dx = e.touches[0].clientX - sx;
        if (!drg) {
          if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) { trk = false; return; }
          if (dy < 12) return;
          drg = true;
          npEl.style.setProperty('transition', 'none', 'important');
        }
        if (e.cancelable) e.preventDefault();
        cy = e.touches[0].clientY;
        const sc = Math.max(0.91, 1 - dy / 2300);
        npEl.style.setProperty('transform', `translate3d(0, ${dy}px, 0) scale(${sc})`, 'important');
        npEl.style.setProperty('border-radius', `${Math.min(34, dy / 5)}px`, 'important');
      };
      const onTE = () => {
        if (!trk) return;
        trk = false;
        if (!drg) return;
        drg = false;
        const dy = cy - sy;
        const vel = dy / Math.max(1, Date.now() - st);
        npEl.style.setProperty('transition', 'transform 0.28s cubic-bezier(0.22,1.15,0.36,1), border-radius 0.25s ease, opacity 0.22s ease', 'important');
        if (dy > 75 || (dy > 24 && vel > 0.34)) {
          npEl.style.setProperty('transform', 'translate3d(0, calc(100% - 90px), 0) scale(0.92)', 'important');
          npEl.style.setProperty('opacity', '0', 'important');
          setTimeout(() => {
            window.openNowPlaying?.(false);
            npEl.style.removeProperty('transition'); npEl.style.removeProperty('transform');
            npEl.style.removeProperty('border-radius'); npEl.style.removeProperty('opacity');
          }, 210);
        } else {
          npEl.style.setProperty('transform', 'translate3d(0, 0, 0) scale(1)', 'important');
          npEl.style.setProperty('border-radius', '0px', 'important');
          setTimeout(() => {
            npEl.style.removeProperty('transition'); npEl.style.removeProperty('transform');
            npEl.style.removeProperty('border-radius');
          }, 290);
        }
      };
      npEl.addEventListener('touchstart', onTS, { passive: true });
      npEl.addEventListener('touchmove', onTM, { passive: false });
      npEl.addEventListener('touchend', onTE, { passive: true });
      npEl.addEventListener('touchcancel', onTE, { passive: true });
    }

    return () => { clearInterval(t); window.removeEventListener('pm-np-sync', syncNow); window.removeEventListener('pm-queue-updated', syncNow); };
  }, [syncNow]);

  const curr = snap.queue?.[snap.idx] || null;
  const coverSrc = thumbOf(curr);

  useEffect(() => {
    if (!curr || coverSrc === lastPaletteSrcRef.current) return;
    lastPaletteSrcRef.current = coverSrc;
    extractCoverPalette(coverSrc, (pal) => {
      window.__pmCoverPalette = pal;
      window.dispatchEvent(new Event('pm-cover-palette'));
      const npEl = document.getElementById('np-modal');
      if (npEl) {
        npEl.style.setProperty(
          'background',
          `radial-gradient(circle at 22% 18%, rgba(${pal.r1}, ${pal.g1}, ${pal.b1}, 0.62), transparent 58%), ` +
          `radial-gradient(circle at 82% 48%, rgba(${pal.r2}, ${pal.g2}, ${pal.b2}, 0.45), transparent 56%), ` +
          `linear-gradient(180deg, rgba(${Math.round(pal.r1 * 0.42)}, ${Math.round(pal.g1 * 0.42)}, ${Math.round(pal.b1 * 0.42)}, 0.96) 0%, #07070b 78%)`,
          'important'
        );
      }
    });
  }, [curr?.id, coverSrc]);

  const vid = curr?.id || '';
  const curRating = vid ? (ratings[vid] || 0) : 0;

  const handleContextSkip = async (kind: string) => {
    if (!curr) return;
    window.__bumpQueueRevision?.();
    curr._outcomeReported = true;
    await window.sendEvent?.(kind, curr, { play_id: curr.playId || '' });
    const msg = kind === 'skip_heard'
      ? (isEn ? 'Marked as known (14d cooldown)' : 'Oznaczono jako znane (14 dni przerwy)')
      : kind === 'skip_mood'
      ? (isEn ? 'Changed mood for this session' : 'Zmiana nastroju tylko w tej sesji')
      : (isEn ? 'Track blocked from taste' : 'Zablokowano utwór w guście');
    window.showToast?.(msg);
    if (kind === 'skip_mood' || kind === 'skip_dislike') {
      const nextItem = snap.queue[snap.idx + 1];
      if (nextItem && nextItem.origin !== 'ai') {
        window.playQueueIndex?.(snap.idx + 1);
        window.fetchAiRecommendations?.({ replaceAiTail: true, skipTrigger: kind, rejectedId: curr.id });
      } else {
        const ok = await window.fetchAiRecommendations?.({ replaceAiTail: true, skipTrigger: kind, rejectedId: curr.id, forceCurrentRejected: true });
        if (ok && (window.state?.queue?.length || 0) > snap.idx + 1) window.playQueueIndex?.(snap.idx + 1);
        else window.nextTrack?.();
      }
    } else {
      window.nextTrack?.();
    }
  };

  const handleRate = async (score: number) => {
    if (!curr) return;
    setRatings(prev => ({ ...prev, [curr.id]: score }));
    try {
      await fetch('/api/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_type: 'track_rating',
          rating: score,
          play_id: curr.playId || '',
          video_id: curr.id || '',
          title: curr.title || '',
          artist: curr.artist || '',
          thumb: curr.thumb || '',
          position_sec: window.__pmRealTimeSec?.() || 0,
          duration_sec: window.__pmRealDurSec?.() || 0,
        }),
      });
    } catch {}
    window.showToast?.(isEn ? `Rated ${score}/10 — AI updated` : `Ocena ${score}/10 — AI zapamiętało`);
    if (score <= 2) {
      window.fetchAiRecommendations?.({ replaceAiTail: true, skipTrigger: 'skip_dislike', rejectedId: curr.id });
    } else if (score >= 9) {
      window.fetchAiRecommendations?.({ replaceAiTail: true, skipTrigger: 'high_rating' });
    }
  };

  return (
    <div className="flex flex-col h-full w-full justify-between text-white select-none">
      <div className="flex items-center justify-between pt-0.5 pb-0.5">
        <GlassButton aria-label={isEn ? 'Close' : 'Zamknij'} size="sm" material="clear" className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white" onClick={() => (window.__smoothCloseNpModal ? window.__smoothCloseNpModal() : window.openNowPlaying?.(false))}>
          <ChevronDown size={18} />
        </GlassButton>
        <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-white/45">NextMusic</div>
        <div className="w-9 h-9" />
      </div>

      <QueueCoverCarousel queue={snap.queue} queueSig={snap.qSig} curIdx={Math.max(0, snap.idx)} onNext={() => window.nextTrack?.()} onPrev={() => window.prevTrack?.()} />

      <NpLiveLyric />

      <div className="px-1 mt-0.5">
        <div id="np-title" className="text-[20px] font-extrabold text-white truncate">{curr?.title || (isEn ? 'Choose a track' : 'Wybierz utwór')}</div>
        <div id="np-artist" onClick={() => { if (curr?.artist) window.openArtistPanel?.(curr.artist); }} className="text-[14px] text-white/65 truncate mt-0.5 underline decoration-white/25 underline-offset-2 cursor-pointer">
          {curr?.artist || 'NextMusic'}
        </div>
      </div>

      <NpProgressBar />

      <div className="flex items-center justify-between w-full max-w-[336px] mx-auto my-2">
        <button type="button" onClick={() => { window.toggleShuffle?.(); syncNow(); }} className={`p-2 rounded-full transition-colors ${snap.shuffle ? 'text-rose-400' : 'text-white/60'}`} aria-label="Shuffle">{ShuffleIcon}</button>
        <button type="button" onClick={() => window.prevTrack?.()} className="p-2 text-white active:scale-90 transition-transform" aria-label="Previous">{PrevIcon}</button>
        <PlayVisualizerButton playing={snap.playing} onClick={() => { window.togglePlay?.(); setTimeout(syncNow, 40); }} />
        <button type="button" onClick={() => window.nextTrack?.()} className="p-2 text-white active:scale-90 transition-transform" aria-label="Next">{NextIcon}</button>
        <button type="button" onClick={() => { window.toggleRepeat?.(); syncNow(); }} className={`p-2 rounded-full transition-colors ${snap.repeat ? 'text-rose-400' : 'text-white/60'}`} aria-label="Repeat">{RepeatIcon}</button>
      </div>

      <div className="flex justify-center mt-1.5 mb-2.5">
        <GlassButtonGroup aria-label="Skip feedback" size="md" material="tinted" className="bg-zinc-900/80 text-white [&_button]:!px-3.5">
          <GlassButtonGroupItem onClick={() => handleContextSkip('skip_heard')}>{isEn ? 'Already know' : 'Już znam'}</GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem onClick={() => handleContextSkip('skip_mood')}>{isEn ? 'Different mood' : 'Inny nastrój'}</GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem onClick={() => handleContextSkip('skip_dislike')} className="text-rose-300">{isEn ? 'Dislike' : 'Nie lubię'}</GlassButtonGroupItem>
        </GlassButtonGroup>
      </div>

      <div className="flex flex-col items-center my-1.5" data-np-rate="1">
        <div className="grid grid-cols-10 gap-1.5 w-full max-w-[360px]" onTouchStart={(e) => e.stopPropagation()}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => {
            const active = curRating === n;
            const activeCls = n <= 3
              ? 'bg-rose-500/55 border-rose-400 text-white shadow-[0_0_14px_rgba(244,63,94,0.45)]'
              : n <= 6
              ? 'bg-amber-400/40 border-amber-300 text-white'
              : 'bg-emerald-500/55 border-emerald-300 text-white shadow-[0_0_14px_rgba(16,185,129,0.45)]';
            return (
              <button key={n} type="button" onClick={() => handleRate(n)} className={`h-8 rounded-full border text-[12px] font-bold transition-all active:scale-90 ${active ? activeCls : 'bg-white/8 border-white/14 text-white/70'}`}>
                {n}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-center gap-2.5 w-full max-w-[356px] mx-auto pt-2.5 pb-1">
        <GlassButton size="sm" material="clear" className="flex-1 !h-10 !bg-white/10 !border-white/20 !text-white font-semibold" onClick={() => window.openQlSheet?.('queue')}>
          {isEn ? 'Queue' : 'Kolejka'}
        </GlassButton>
        <GlassButton size="sm" material="clear" className="flex-1 !h-10 !bg-white/10 !border-white/20 !text-white font-semibold" onClick={() => window.openQlSheet?.('lyrics')}>
          {isEn ? 'Lyrics' : 'Tekst'}
        </GlassButton>
        <GlassButton size="sm" material="tinted" className="flex-1 !h-10 !bg-rose-500/20 !border-rose-400/35 !text-white font-semibold" onClick={() => window.openGamesModal?.()}>
          <span className="inline-flex items-center gap-1.5">{GameIcon}<span>{isEn ? 'Games' : 'Gry'}</span></span>
        </GlassButton>
      </div>
    </div>
  );
});

type GameTile = { id: number; t: number; lane: number; kind: string; strength: number; hit: boolean; missed: boolean };
type OsuNode = { id: number; t: number; nx: number; ny: number; num: number; color: string; isKick: boolean; hit: boolean; missed: boolean };
type OsuBurst = { x: number; y: number; label: string; color: string; born: number };

const OSU_COLORS = ['#fb7185', '#38bdf8', '#34d399', '#fbbf24'];

const GamesHost = memo(function GamesHost({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [open, setOpen] = useState<boolean>(false);
  const [gameMode, setGameMode] = useState<'piano' | 'osu'>('piano');
  const [loading, setLoading] = useState<boolean>(false);
  const [beatsInfo, setBeatsInfo] = useState<{ bpm: number; totalBeats: number; trackTitle: string }>({ bpm: 120, totalBeats: 0, trackTitle: '' });
  const [score, setScore] = useState<number>(0);
  const [combo, setCombo] = useState<number>(0);
  const [acc, setAcc] = useState<number>(100);
  const [judge, setJudge] = useState<string>('');
  const [laneFlash, setLaneFlash] = useState<number[]>([0, 0, 0, 0]);
  const [kickPulse, setKickPulse] = useState<boolean>(false);
  const [visibleTiles, setVisibleTiles] = useState<Array<GameTile & { yPct: number }>>([]);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  const tilesRef = useRef<GameTile[]>([]);
  const osuNodesRef = useRef<OsuNode[]>([]);
  const osuBurstsRef = useRef<OsuBurst[]>([]);
  const osuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawBeatsRef = useRef<any[]>([]);
  const scoreRef = useRef<number>(0);
  const comboRef = useRef<number>(0);
  const accPtsRef = useRef<{ earned: number; total: number }>({ earned: 0, total: 0 });
  const prevPosRef = useRef<number>(0);
  const travelMs = 1150;
  const hitLinePct = 82;
  const osuApproachMs = 820;

  const rebuildCharts = useCallback((rawBeats: any[], posMs: number) => {
    const sorted = [...rawBeats].sort((a, b) => Number(a.t) - Number(b.t));
    tilesRef.current = sorted.map((b, i) => ({
      id: i, t: Number(b.t), lane: Math.max(0, Math.min(3, Number(b.l ?? (i % 4)))),
      kind: b.k || 'kick', strength: Number(b.s || 0.7), hit: Number(b.t) < posMs + 600, missed: false,
    }));

    // Plynne rozstawianie kolek osu! bez zawijania w miejscu i nakladania na siebie
    const nodes: OsuNode[] = [];
    let lastT = -1000;
    let nx = 0.5, ny = 0.45, ang = 0.35;
    let comboNum = 0, cIdx = 0;
    for (let i = 0; i < sorted.length; i++) {
      const t = Number(sorted[i].t);
      const dt = t - lastT;
      if (dt < 285) continue;
      const isJump = dt > 460;
      if (dt > 850 || comboNum >= 6) {
        comboNum = 1;
        cIdx = (cIdx + 1) % OSU_COLORS.length;
      } else {
        comboNum++;
      }

      const step = isJump
        ? Math.min(0.46, Math.max(0.28, (dt / 1000) * 0.44))
        : Math.min(0.24, Math.max(0.16, (dt / 1000) * 0.38));

      let bestX = nx, bestY = ny, bestScore = -1, bestAng = ang;
      const baseTurn = isJump ? (((i % 2 === 0) ? 1 : -1) * (1.15 + ((i * 3) % 5) * 0.25)) : (((i % 4 < 2) ? 1 : -1) * 0.32);
      const recent = nodes.slice(-3);

      for (let tryIdx = 0; tryIdx < 12; tryIdx++) {
        const candAng = ang + baseTurn + (tryIdx === 0 ? 0 : (tryIdx % 2 === 0 ? 1 : -1) * tryIdx * 0.42);
        let cx = nx + Math.cos(candAng) * step;
        let cy = ny + Math.sin(candAng) * step;
        if (cx < 0.16) cx = 0.16 + (0.16 - cx) * 0.5;
        if (cx > 0.84) cx = 0.84 - (cx - 0.84) * 0.5;
        if (cy < 0.15) cy = 0.15 + (0.15 - cy) * 0.5;
        if (cy > 0.85) cy = 0.85 - (cy - 0.85) * 0.5;
        cx = Math.max(0.16, Math.min(0.84, cx));
        cy = Math.max(0.15, Math.min(0.85, cy));

        let minDist = 1.0;
        for (const prev of recent) {
          const d = Math.hypot(cx - prev.nx, cy - prev.ny);
          if (d < minDist) minDist = d;
        }
        const edgeMargin = Math.min(cx - 0.14, 0.86 - cx, cy - 0.14, 0.86 - cy);
        const sc = minDist + Math.min(0.08, edgeMargin * 0.25);
        if (sc > bestScore) {
          bestScore = sc;
          bestX = cx; bestY = cy; bestAng = candAng;
        }
        if (minDist >= (isJump ? 0.25 : 0.18)) break;
      }

      nx = bestX; ny = bestY; ang = bestAng;
      nodes.push({
        id: i, t, nx, ny, num: comboNum, color: OSU_COLORS[cIdx],
        isKick: (sorted[i].k || 'kick') === 'kick',
        hit: t < posMs + 650, missed: false,
      });
      lastT = t;
    }
    osuNodesRef.current = nodes;
    osuBurstsRef.current = [];
  }, []);

  const prepareGame = useCallback(async () => {
    const curr = window.state?.queue?.[window.state?.currentIndex];
    if (!curr) { window.showToast?.(isEn ? 'Play a song first!' : 'Najpierw włącz utwór!'); return; }
    setOpen(true);
    setScore(0); setCombo(0); setAcc(100); scoreRef.current = 0; comboRef.current = 0;
    accPtsRef.current = { earned: 0, total: 0 };
    setJudge('');
    setLoading(true);
    setIsPlaying(Boolean(window.state?.isPlaying));

    let data = window.__pmTrackBeats;
    if (!data || data.id !== curr.id) {
      try {
        const q = new URLSearchParams({ id: curr.id || '', artist: curr.artist || '', title: curr.title || '', url: curr.audioUrl || '' });
        const r = await fetch('/api/track-beats?' + q.toString());
        if (r.ok) { data = await r.json(); window.__pmTrackBeats = data; }
      } catch {}
    }

    const posMs = (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) * 1000;
    prevPosRef.current = posMs;
    let rawBeats: any[] = Array.isArray(data?.beats) ? data.beats : [];
    const bpm = Number(data?.bpm || 120);

    if (rawBeats.length === 0) {
      const stepMs = Math.round(60000 / Math.max(70, Math.min(170, bpm)));
      const durMs = Math.max(180000, (window.__pmRealDurSec?.() || 180) * 1000);
      rawBeats = [];
      let ln = 0;
      for (let t = 500; t < durMs; t += stepMs) {
        ln = (ln + 1 + (t % 3 === 0 ? 1 : 0)) % 4;
        rawBeats.push({ t, k: (t / stepMs) % 2 === 0 ? 'kick' : 'snare', s: 0.75, l: ln });
      }
    }

    rawBeatsRef.current = rawBeats;
    rebuildCharts(rawBeats, posMs);
    setBeatsInfo({ bpm, totalBeats: rawBeats.length, trackTitle: curr.title || 'NextMusic' });
    setLoading(false);
    if (!window.state?.isPlaying) window.togglePlay?.();
  }, [isEn, rebuildCharts]);

  useEffect(() => { window.openGamesModal = prepareGame; }, [prepareGame]);

  const switchMode = (m: 'piano' | 'osu') => {
    setGameMode(m);
    const posMs = (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) * 1000;
    scoreRef.current = 0; comboRef.current = 0; accPtsRef.current = { earned: 0, total: 0 };
    setScore(0); setCombo(0); setAcc(100); setJudge('');
    rebuildCharts(rawBeatsRef.current, posMs);
  };

  useEffect(() => {
    if (!open || loading || gameMode !== 'piano') return;
    let raf = 0;
    let lastKickFlash = 0;

    const tick = () => {
      const posMs = (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) * 1000;
      const tiles = tilesRef.current;
      if (posMs < prevPosRef.current - 1500) {
        for (let i = 0; i < tiles.length; i++) {
          if (tiles[i].t >= posMs + 400) { tiles[i].hit = false; tiles[i].missed = false; }
        }
      }
      prevPosRef.current = posMs;
      setIsPlaying(Boolean(window.state?.isPlaying));

      const active: Array<GameTile & { yPct: number }> = [];
      let missedAny = false;

      for (let i = 0; i < tiles.length; i++) {
        const tl = tiles[i];
        if (tl.hit || tl.missed) continue;
        const dt = tl.t - posMs;
        if (dt < -190) {
          tl.missed = true; missedAny = true;
          accPtsRef.current.total += 100;
          continue;
        }
        if (dt <= travelMs) {
          const progress = (travelMs - dt) / travelMs;
          active.push({ ...tl, yPct: progress * hitLinePct });
          if (Math.abs(dt) <= 35 && tl.kind === 'kick' && Date.now() - lastKickFlash > 150) {
            lastKickFlash = Date.now();
            setKickPulse(true);
            setTimeout(() => setKickPulse(false), 110);
          }
        }
        if (dt > travelMs + 300) break;
      }
      if (missedAny) {
        comboRef.current = 0; setCombo(0); setJudge('MISS');
        setAcc(accPtsRef.current.total > 0 ? Math.round((accPtsRef.current.earned / accPtsRef.current.total) * 1000) / 10 : 100);
      }
      setVisibleTiles(active);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, loading, gameMode]);

  useEffect(() => {
    if (!open || loading || gameMode !== 'osu') return;
    let raf = 0;

    const tick = () => {
      const cvs = osuCanvasRef.current;
      const posMs = (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) * 1000;
      const nodes = osuNodesRef.current;
      if (posMs < prevPosRef.current - 1500) {
        for (let i = 0; i < nodes.length; i++) {
          if (nodes[i].t >= posMs + 400) { nodes[i].hit = false; nodes[i].missed = false; }
        }
      }
      prevPosRef.current = posMs;
      setIsPlaying(Boolean(window.state?.isPlaying));

      if (cvs) {
        const rect = cvs.getBoundingClientRect();
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const tw = Math.max(1, Math.round(rect.width * dpr));
        const th = Math.max(1, Math.round(rect.height * dpr));
        if (cvs.width !== tw || cvs.height !== th) { cvs.width = tw; cvs.height = th; }
        const ctx = cvs.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);
          const W = rect.width;
          const H = rect.height;
          ctx.clearRect(0, 0, W, H);

          const padX = 48, padY = 48;
          const uw = Math.max(40, W - padX * 2);
          const uh = Math.max(40, H - padY * 2);
          const toXY = (n: OsuNode) => ({ x: padX + n.nx * uw, y: padY + n.ny * uh });

          let missedAny = false;
          const visible: OsuNode[] = [];
          for (let i = 0; i < nodes.length; i++) {
            const nd = nodes[i];
            if (nd.hit || nd.missed) continue;
            const dt = nd.t - posMs;
            if (dt < -240) {
              nd.missed = true;
              missedAny = true;
              accPtsRef.current.total += 300;
              const p = toXY(nd);
              osuBurstsRef.current.push({ x: p.x, y: p.y, label: 'MISS', color: '#fb7185', born: performance.now() });
              continue;
            }
            if (dt <= osuApproachMs) visible.push(nd);
            if (dt > osuApproachMs + 220) break;
          }
          if (missedAny) {
            comboRef.current = 0; setCombo(0); setJudge('MISS');
            setAcc(accPtsRef.current.total > 0 ? Math.round((accPtsRef.current.earned / accPtsRef.current.total) * 1000) / 10 : 100);
          }

          for (let i = 0; i < visible.length - 1; i++) {
            const p0 = toXY(visible[i]);
            const p1 = toXY(visible[i + 1]);
            ctx.save();
            ctx.setLineDash([4, 8]);
            ctx.strokeStyle = 'rgba(255,255,255,0.24)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
            ctx.restore();
          }

          for (let i = visible.length - 1; i >= 0; i--) {
            const nd = visible[i];
            const dt = nd.t - posMs;
            const { x, y } = toXY(nd);
            const R = nd.isKick ? 34 : 30;
            const alpha = Math.max(0.22, Math.min(1, (osuApproachMs - dt) / 240));

            ctx.save();
            ctx.globalAlpha = alpha;

            if (dt > 0) {
              const appR = R * (1 + (dt / osuApproachMs) * 1.95);
              ctx.strokeStyle = nd.color;
              ctx.lineWidth = 3.2;
              ctx.beginPath();
              ctx.arc(x, y, appR, 0, Math.PI * 2);
              ctx.stroke();
            }

            const grd = ctx.createRadialGradient(x - R * 0.25, y - R * 0.25, 4, x, y, R);
            grd.addColorStop(0, nd.color + 'cc');
            grd.addColorStop(1, nd.color + '55');
            ctx.fillStyle = grd;
            ctx.beginPath();
            ctx.arc(x, y, R, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = i === 0 ? '#ffffff' : 'rgba(255,255,255,0.85)';
            ctx.lineWidth = i === 0 ? 4 : 3;
            ctx.beginPath();
            ctx.arc(x, y, R, 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.font = '800 18px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(nd.num), x, y + 1);
            ctx.restore();
          }

          const nowT = performance.now();
          osuBurstsRef.current = osuBurstsRef.current.filter(b => nowT - b.born < 420);
          for (const b of osuBurstsRef.current) {
            const p = (nowT - b.born) / 420;
            ctx.save();
            ctx.globalAlpha = 1 - p;
            ctx.strokeStyle = b.color;
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(b.x, b.y, 28 + p * 26, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = b.color;
            ctx.font = '900 16px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(b.label, b.x, b.y - 10 - p * 18);
            ctx.restore();
          }

          ctx.restore();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, loading, gameMode]);

  const handleLaneTap = (lane: number) => {
    setLaneFlash(prev => prev.map((v, i) => (i === lane ? Date.now() : v)));
    setTimeout(() => setLaneFlash(prev => prev.map((v, i) => (i === lane ? 0 : v))), 120);

    const posMs = (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) * 1000;
    const tiles = tilesRef.current;
    let best: GameTile | null = null;
    let bestAbs = 9999;

    for (let i = 0; i < tiles.length; i++) {
      const tl = tiles[i];
      if (tl.hit || tl.missed || tl.lane !== lane) continue;
      const absDt = Math.abs(tl.t - posMs);
      if (absDt <= 190 && absDt < bestAbs) { bestAbs = absDt; best = tl; }
      if (tl.t - posMs > 300) break;
    }
    if (!best) return;
    best.hit = true;
    let pts = 40, lbl = 'GOOD', accEarn = 50;
    if (bestAbs <= 65) { pts = 100; lbl = 'PERFECT!'; accEarn = 100; }
    else if (bestAbs <= 125) { pts = 70; lbl = 'GREAT'; accEarn = 80; }

    accPtsRef.current.earned += accEarn;
    accPtsRef.current.total += 100;
    const nextCombo = comboRef.current + 1;
    const mult = nextCombo >= 30 ? 4 : nextCombo >= 15 ? 3 : nextCombo >= 5 ? 2 : 1;
    comboRef.current = nextCombo;
    scoreRef.current += pts * mult;
    setCombo(nextCombo);
    setScore(scoreRef.current);
    setAcc(Math.round((accPtsRef.current.earned / accPtsRef.current.total) * 1000) / 10);
    setJudge(lbl);
    try { (navigator as any).vibrate?.(10); } catch {}
  };

  const handleOsuPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const cvs = osuCanvasRef.current;
    if (!cvs) return;
    const rect = cvs.getBoundingClientRect();
    const tx = e.clientX - rect.left;
    const ty = e.clientY - rect.top;
    const padX = 48, padY = 48;
    const uw = Math.max(40, rect.width - padX * 2);
    const uh = Math.max(40, rect.height - padY * 2);

    const posMs = (window.__pmSyncedTimeSec?.() ?? (window.__pmRealTimeSec?.() || 0)) * 1000;
    const nodes = osuNodesRef.current;
    let best: OsuNode | null = null;
    let bestDist = 9999;

    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      if (nd.hit || nd.missed) continue;
      const dt = nd.t - posMs;
      if (dt > osuApproachMs) break;
      if (Math.abs(dt) <= 245) {
        const cx = padX + nd.nx * uw;
        const cy = padY + nd.ny * uh;
        const dist = Math.hypot(tx - cx, ty - cy);
        if (dist <= 62) {
          best = nd; bestDist = dist; break;
        }
      }
    }
    if (!best) return;
    best.hit = true;
    const absDt = Math.abs(best.t - posMs);
    let pts = 50, lbl = '50', col = '#fbbf24';
    if (absDt <= 95 && bestDist <= 50) { pts = 300; lbl = '300'; col = '#38bdf8'; }
    else if (absDt <= 170) { pts = 100; lbl = '100'; col = '#34d399'; }

    const cx = padX + best.nx * uw;
    const cy = padY + best.ny * uh;
    osuBurstsRef.current.push({ x: cx, y: cy, label: lbl, color: col, born: performance.now() });

    accPtsRef.current.earned += pts;
    accPtsRef.current.total += 300;
    const nextCombo = comboRef.current + 1;
    const mult = nextCombo >= 30 ? 4 : nextCombo >= 15 ? 3 : nextCombo >= 5 ? 2 : 1;
    comboRef.current = nextCombo;
    scoreRef.current += pts * mult;
    setCombo(nextCombo);
    setScore(scoreRef.current);
    setAcc(Math.round((accPtsRef.current.earned / accPtsRef.current.total) * 1000) / 10);
    setJudge(lbl === '300' ? 'PERFECT!' : lbl);
    try { (navigator as any).vibrate?.(10); } catch {}
  };

  if (!open) return null;
  const mult = combo >= 30 ? 4 : combo >= 15 ? 3 : combo >= 5 ? 2 : 1;

  return createPortal(
    <div className="fixed inset-0 flex flex-col text-white select-none" style={{ zIndex: 2147482600, background: 'radial-gradient(circle at 20% 10%, rgba(255, 46, 76, 0.25), transparent 46%), radial-gradient(circle at 80% 85%, rgba(56, 189, 248, 0.20), transparent 46%), #06070a' }}>
      <div className="flex items-center justify-between gap-2 px-4 pb-2.5 pt-[max(12px,env(safe-area-inset-top))] border-b border-white/10">
        <GlassButton aria-label="Back" size="sm" material="clear" className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white shrink-0" onClick={() => setOpen(false)}>
          <ArrowLeft size={17} />
        </GlassButton>
        <div className="flex-1 max-w-[210px]">
          <GlassTabs
            aria-label="Game"
            size="sm"
            value={gameMode}
            onValueChange={(v: string) => switchMode(v === 'osu' ? 'osu' : 'piano')}
            className="w-full bg-zinc-900/80 text-white border border-white/15 [&_button]:flex-1 [&_button]:justify-center [&_button]:text-white/75"
            highlightClassName="!bg-white/22 !text-white"
            options={[{ value: 'piano', label: 'Piano Tiles' }, { value: 'osu', label: 'osu!' }]}
          />
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <GlassButton size="sm" material="clear" className="!h-9 !px-2.5 !bg-white/10 !border-white/20 !text-white text-xs font-bold" onClick={() => window.openAudioSyncModal?.()}>
            {`${window.__getAudioOffsetMs?.() || 0}ms`}
          </GlassButton>
          <GlassButton size="sm" material="clear" className="!h-9 !px-2.5 !bg-white/10 !border-white/20 !text-white text-xs font-bold" onClick={() => window.togglePlay?.()}>
            {isPlaying ? (isEn ? 'Pause' : 'Pauza') : (isEn ? 'Play' : 'Graj')}
          </GlassButton>
        </div>
      </div>

      <div className="flex items-center justify-between px-5 py-2 bg-white/5 border-b border-white/10">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-white/50 truncate max-w-[120px]">{beatsInfo.trackTitle}</div>
          <div className="text-[21px] font-black tabular-nums leading-none">{score}</div>
        </div>
        <div className="text-center">
          <div className={`text-[14px] font-black tracking-wide transition-transform ${judge === 'PERFECT!' ? 'text-emerald-300 scale-110' : judge === 'MISS' ? 'text-rose-400' : 'text-amber-300'}`}>
            {judge || (gameMode === 'osu' ? (isEn ? 'TAP CIRCLES!' : 'KLIKAJ KÓŁKA!') : (isEn ? 'TAP ON BEAT!' : 'KLIKAJ W RYTM!'))}
          </div>
          <div className="text-[10.5px] text-white/55 tabular-nums">{beatsInfo.bpm.toFixed(0)} BPM · {acc.toFixed(1)}%</div>
        </div>
        <div className="text-right">
          <div className="text-[10px] uppercase tracking-wider text-white/50">Combo</div>
          <div className="text-[20px] font-black text-rose-300 tabular-nums leading-none">{combo} <span className="text-[12px] text-white/70">x{mult}</span></div>
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden">
        {loading ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="w-10 h-10 rounded-full border-2 border-rose-400 border-t-transparent animate-spin" />
            <div className="text-[15px] font-bold">{isEn ? 'Analyzing kick & bass hits in audio...' : 'Analiza uderzeń kicka i basu w audio...'}</div>
            <div className="text-[12px] text-white/55">{isEn ? 'Building exact millisecond rhythm map' : 'Wyznaczanie dokładnych milisekund uderzeń'}</div>
          </div>
        ) : gameMode === 'piano' ? (
          <div className="grid grid-cols-4 h-full w-full relative">
            {[0, 1, 2, 3].map((lane) => (
              <div key={lane} onPointerDown={(e) => { e.preventDefault(); handleLaneTap(lane); }} className={`relative h-full border-r last:border-r-0 border-white/10 transition-colors duration-75 touch-none ${laneFlash[lane] ? 'bg-white/15' : 'bg-transparent'}`} />
            ))}
            {visibleTiles.map((tl) => {
              const isKick = tl.kind === 'kick';
              return (
                <div key={tl.id} className="absolute pointer-events-none px-1.5" style={{ left: `${tl.lane * 25}%`, width: '25%', top: `${tl.yPct}%`, transform: 'translateY(-100%)' }}>
                  <div className={`w-full rounded-2xl border shadow-xl flex items-end justify-center pb-2 ${isKick ? 'h-[86px] bg-gradient-to-b from-rose-500/85 to-orange-500/90 border-white/45 shadow-[0_8px_24px_rgba(255,46,76,0.45)]' : 'h-[72px] bg-gradient-to-b from-sky-400/80 to-indigo-500/85 border-white/35 shadow-[0_8px_20px_rgba(56,189,248,0.35)]'}`}>
                    <span className="text-[9px] font-black uppercase tracking-wider text-white/85">{isKick ? 'KICK' : 'BEAT'}</span>
                  </div>
                </div>
              );
            })}
            <div className={`absolute left-0 right-0 h-[5px] pointer-events-none transition-all duration-75 ${kickPulse ? 'bg-rose-400 shadow-[0_0_24px_rgba(255,46,76,0.95)] scale-y-150' : 'bg-white/45 shadow-[0_0_12px_rgba(255,255,255,0.4)]'}`} style={{ top: `${hitLinePct}%` }} />
          </div>
        ) : (
          <canvas ref={osuCanvasRef} onPointerDown={handleOsuPointerDown} className="w-full h-full block touch-none" />
        )}
      </div>
    </div>,
    document.body
  );
});

const AudioSyncHost = memo(function AudioSyncHost({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [open, setOpen] = useState<boolean>(false);
  const [offsetMs, setOffsetMs] = useState<number>(() => window.__getAudioOffsetMs?.() || 0);
  const [mode, setMode] = useState<'click' | 'song'>('click');
  const [running, setRunning] = useState<boolean>(false);
  const [flashing, setFlashing] = useState<boolean>(false);
  const [latInfo, setLatInfo] = useState<{ base: number; out: number }>({ base: 0, out: 0 });

  const audioCtxRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<any>(null);
  const offsetRef = useRef<number>(offsetMs);
  offsetRef.current = offsetMs;

  useEffect(() => {
    window.openAudioSyncModal = () => {
      setOffsetMs(window.__getAudioOffsetMs?.() || 0);
      setOpen(true);
    };
  }, []);

  const saveOffset = useCallback((val: number) => {
    const clamped = Math.max(-200, Math.min(1500, Math.round(val)));
    setOffsetMs(clamped);
    offsetRef.current = clamped;
    localStorage.setItem('pm_audio_offset_ms', String(clamped));
    window.dispatchEvent(new CustomEvent('pm-audio-offset-changed', { detail: clamped }));
  }, []);

  const stopTest = useCallback(() => {
    clearInterval(timerRef.current);
    setRunning(false);
    setFlashing(false);
    if (audioCtxRef.current) { try { audioCtxRef.current.close(); } catch {} audioCtxRef.current = null; }
  }, []);

  const startClickTest = useCallback(() => {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    if (audioCtxRef.current) { try { audioCtxRef.current.close(); } catch {} }
    const ctx = new AC();
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch {} }
    audioCtxRef.current = ctx;
    setLatInfo({
      base: Math.round(((ctx as any).baseLatency || 0) * 1000),
      out: Math.round(((ctx as any).outputLatency || 0) * 1000),
    });
    setRunning(true);

    let nextClickT = ctx.currentTime + 0.35;
    const schedule = () => {
      if (!audioCtxRef.current) return;
      while (nextClickT < ctx.currentTime + 1.4) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1100, nextClickT);
        osc.frequency.exponentialRampToValueAtTime(220, nextClickT + 0.045);
        gain.gain.setValueAtTime(0.65, nextClickT);
        gain.gain.exponentialRampToValueAtTime(0.001, nextClickT + 0.055);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(nextClickT);
        osc.stop(nextClickT + 0.065);

        // Blysk nastepuje po czasie T_klik + delayMs (gdy delayMs == opoznienie BT, blysk i uslyszany klik sa jednoczesne!)
        const waitMs = Math.max(0, (nextClickT - ctx.currentTime) * 1000 + offsetRef.current);
        setTimeout(() => {
          if (!audioCtxRef.current) return;
          setFlashing(true);
          setTimeout(() => setFlashing(false), 95);
        }, waitMs);

        nextClickT += 0.95;
      }
    };
    schedule();
    timerRef.current = setInterval(schedule, 150);
  }, []);

  // Podglad z aktualnie grajacej piosenki (z uwzglednieniem opoznienia ViPER4Android + BT)
  useEffect(() => {
    if (!open || mode !== 'song') return;
    let raf = 0;
    let lastFlash = 0;
    const tick = () => {
      const tb = window.__pmTrackBeats;
      if (window.state?.isPlaying && Array.isArray(tb?.beats) && tb.beats.length > 0) {
        const posMs = (window.__pmSyncedTimeSec?.() ?? 0) * 1000;
        for (let i = 0; i < tb.beats.length; i++) {
          if (Math.abs(posMs - tb.beats[i].t) <= 45 && Date.now() - lastFlash > 190) {
            lastFlash = Date.now();
            setFlashing(true);
            setTimeout(() => setFlashing(false), 95);
            break;
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, mode]);

  useEffect(() => {
    if (!open) stopTest();
    return () => { clearInterval(timerRef.current); if (audioCtxRef.current) { try { audioCtxRef.current.close(); } catch {} audioCtxRef.current = null; } };
  }, [open, stopTest]);

  if (!open) return null;

  return (
    <GlassDialog open={open} onOpenChange={(v: boolean) => { if (!v) stopTest(); setOpen(v); }}>
      <GlassDialogContent className="text-white max-h-[88dvh] overflow-y-auto" style={{ zIndex: 2147482900 }}>
        <GlassDialogTitle className="text-center">{isEn ? 'Audio Latency Sync' : 'Synchronizacja opóźnienia'}</GlassDialogTitle>
        <div className="flex flex-col items-center gap-4 text-white pt-1">
          <div className="w-full max-w-[240px]">
            <GlassTabs
              aria-label="Sync mode"
              size="sm"
              value={mode}
              onValueChange={(v: string) => { stopTest(); setMode(v === 'song' ? 'song' : 'click'); }}
              className="w-full bg-white/10 text-white border border-white/15 [&_button]:flex-1 [&_button]:justify-center [&_button]:text-white/75"
              highlightClassName="!bg-white/22 !text-white"
              options={[{ value: 'click', label: isEn ? 'Flash + Click' : 'Błysk + Klik' }, { value: 'song', label: isEn ? 'Current Song' : 'Puls piosenki' }]}
            />
          </div>

          {/* Kolo blysku w stylu tonal.fm */}
          <div className="py-2 flex items-center justify-center">
            <div
              className={`w-36 h-36 rounded-full border-2 transition-all duration-75 flex items-center justify-center ${
                flashing
                  ? 'bg-white border-white scale-105 shadow-[0_0_55px_rgba(255,255,255,0.95)]'
                  : 'bg-zinc-700/55 border-white/25 shadow-inner'
              }`}
            >
              {mode === 'song' && !window.state?.isPlaying ? (
                <span className="text-[11px] font-bold text-white/60 text-center px-3">
                  {isEn ? 'Play a song' : 'Włącz utwór'}
                </span>
              ) : null}
            </div>
          </div>

          {mode === 'click' && (
            <GlassButton
              size="md"
              material="tinted"
              className={`w-full max-w-[240px] !h-11 font-extrabold text-[15px] ${running ? '!bg-rose-600/85 !border-rose-400 !text-white' : '!bg-emerald-500/75 !border-emerald-300 !text-black'}`}
              onClick={() => (running ? stopTest() : startClickTest())}
            >
              <span className="inline-flex items-center gap-2">
                {running ? StopSvg : <Play size={14} />}
                <span>{running ? (isEn ? 'Stop' : 'Zatrzymaj') : (isEn ? 'Start' : 'Start')}</span>
              </span>
            </GlassButton>
          )}

          {/* OPOZNIENIE BLYSKU + suwak naszego repozytorium */}
          <div className="w-full flex flex-col gap-2 pt-1">
            <div className="flex items-baseline justify-between px-1">
              <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-white/65">
                {isEn ? 'FLASH DELAY' : 'OPÓŹNIENIE BŁYSKU'}
              </span>
              <span className="text-[24px] font-black tabular-nums text-white">
                {offsetMs} <span className="text-[14px] font-semibold text-white/65">ms</span>
              </span>
            </div>

            <div className="w-full py-1" onTouchStart={(e) => e.stopPropagation()}>
              <RangeSlider min={-200} max={1500} step={10} value={offsetMs} label="" showValue={false} theme="dark" color="#ffffff" size="md" onChange={saveOffset} />
            </div>

            <div className="grid grid-cols-5 gap-1.5">
              {[-50, -10, 0, 10, 50].map((d) => (
                <GlassButton key={d} size="sm" material="clear" className="!h-8 !px-0 !bg-white/10 !border-white/15 !text-white text-xs font-bold" onClick={() => (d === 0 ? saveOffset(0) : saveOffset(offsetMs + d))}>
                  {d === 0 ? '0 ms' : (d > 0 ? `+${d}` : String(d))}
                </GlassButton>
              ))}
            </div>
          </div>

          <p className="text-[12px] text-white/65 text-center leading-relaxed px-2">
            {isEn
              ? 'Increase the delay until the flash and click appear simultaneous. This value approximately matches your audio output latency.'
              : 'Zwiększaj opóźnienie, aż błysk i klik wydadzą się równoczesne. Ta wartość odpowiada wtedy w przybliżeniu opóźnieniu wyjścia audio.'}
          </p>

          <div className="w-full flex flex-col gap-2 items-center">
            <div className="px-4 py-1.5 rounded-full bg-white/6 border border-white/12 text-[11.5px] text-white/65 tabular-nums">
              {isEn ? 'Browser base latency:' : 'Bazowe opóźnienie przeglądarki:'} <strong className="text-white">{latInfo.base} ms</strong>
            </div>
            <div className="px-4 py-1.5 rounded-full bg-white/6 border border-white/12 text-[11.5px] text-white/65 tabular-nums">
              {isEn ? 'Reported output latency:' : 'Zgłaszane opóźnienie wyjścia:'} <strong className="text-white">{latInfo.out} ms</strong>
            </div>
          </div>
        </div>
        <GlassDialogFooter>
          <GlassDialogClose variant="solid" onClick={stopTest}>{isEn ? 'Done' : 'Gotowe'}</GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
});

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
    if (!localStorage.getItem('pm_client_id')) { setCidOpen(true); return; }
    localStorage.setItem('nm_onboarded', '1');
    setCidOpen(false); setOpen(false);
    window.connectGoogle?.();
  };

  const copyLocalOrigin = async () => {
    try {
      await navigator.clipboard?.writeText('http://localhost:8000');
      window.showToast?.(isEn ? 'Copied http://localhost:8000' : 'Skopiowano http://localhost:8000');
    } catch { window.showToast?.('http://localhost:8000'); }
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
            <GlassBadge dotColor="#22c55e" speed={0.45}>NextMusic</GlassBadge>
            <div className="w-[168px]">
              <GlassTabs aria-label="Language" size="sm" value={lang} onValueChange={setLang} className="w-full bg-zinc-900/80 text-white border border-white/15 [&_button]:flex-1 [&_button]:justify-center [&_button]:text-white/75" highlightClassName="!bg-white/22 !text-white" options={[{ value: 'pl', label: 'Polski' }, { value: 'en', label: 'English' }]} />
            </div>
          </div>

          <div className="w-full max-w-[420px] my-auto flex flex-col items-center">
            <GlassCard material="tinted" tint={0.62} blur={20} className="w-full rounded-[32px] px-6 py-9 border border-white/20 bg-zinc-900/55 text-white shadow-2xl flex flex-col items-center text-center gap-4">
              <div className="w-24 h-24 rounded-[26px] overflow-hidden border border-white/25 shadow-2xl bg-[#101c14] flex items-center justify-center">
                <img src="/icon-192.png" alt="NextMusic" className="w-full h-full object-cover" />
              </div>
              <div className="flex flex-col items-center gap-1">
                <h1 className="text-[34px] font-black tracking-tight text-white leading-none">{isEn ? 'Welcome' : 'Witaj'}</h1>
                <p className="text-[16px] font-semibold text-white/70 mt-1">{isEn ? "Let's begin" : 'Zaczynamy'}</p>
              </div>
            </GlassCard>
          </div>

          <div className="w-full max-w-[420px] flex flex-col gap-3 pb-[max(10px,env(safe-area-inset-bottom))]">
            <GlassSlideToConfirm size="lg" hint shimmer mirror resetAfter={0} fillClassName="bg-emerald-500/35 text-white" pendingLabel={isEn ? 'Starting...' : 'Zaczynamy...'} successLabel={isEn ? 'Welcome!' : 'Witaj!'} onConfirm={() => new Promise<void>((resolve) => { setTimeout(() => { resolve(); setTimeout(enterGuest, 240); }, 100); })}>
              {isEn ? 'Slide to begin' : 'Przesuń, aby zacząć'}
            </GlassSlideToConfirm>
            <GlassButtonGroup aria-label="Start options" size="md" material="clear" className="w-full bg-zinc-900/75 text-white [&_button]:flex-1 [&_button]:justify-center">
              <GlassButtonGroupItem onClick={connectGoogleFlow}>{isEn ? 'Google' : 'Połącz Google'}</GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              <GlassButtonGroupItem onClick={enterDemo}>{isEn ? 'Demo' : 'Tryb Demo'}</GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              <GlassButtonGroupItem onClick={() => setCidOpen(true)}>Client ID</GlassButtonGroupItem>
            </GlassButtonGroup>
          </div>
        </div>
      )}

      <GlassDialog open={cidOpen} onOpenChange={setCidOpen}>
        <GlassDialogContent className="text-white max-h-[84dvh] overflow-y-auto" style={{ zIndex: 2147483100 }}>
          <GlassDialogTitle>Google Client ID</GlassDialogTitle>
          <div className="flex flex-col gap-3">
            <GlassInput size="md" placeholder="...apps.googleusercontent.com" clearLabel={isEn ? 'Clear' : 'Wyczyść'} value={clientId} onValueChange={setClientId} className="w-full" />
            <GlassActionButton size="md" material="tinted" className="w-full bg-emerald-500/80 text-black font-bold" pendingLabel={isEn ? 'Connecting...' : 'Łączenie...'} onAction={async () => { const cid = clientId.trim(); if (!cid) { window.showToast?.(isEn ? 'Paste Client ID' : 'Wklej Client ID'); return; } localStorage.setItem('pm_client_id', cid); if (window.state) window.state.clientId = cid; localStorage.setItem('nm_onboarded', '1'); setCidOpen(false); setOpen(false); window.connectGoogle?.(); }}>
              {isEn ? 'Save & Connect' : 'Zapisz i Połącz'}
            </GlassActionButton>
            <GlassButton size="sm" material="clear" className="w-full !bg-white/10 !border-white/20 !text-white" onClick={() => setShowGuide((v) => !v)}>
              {showGuide ? (isEn ? 'Hide tutorial' : 'Ukryj instrukcję') : (isEn ? 'How to create Google Client ID?' : 'Jak zrobić Google Client ID?')}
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
                  <GlassButton size="sm" material="clear" className="!h-7 !px-2.5 text-[11px] !bg-white/15 !text-white" onClick={copyLocalOrigin}>{isEn ? 'Copy' : 'Kopiuj'}</GlassButton>
                </div>
                <div><strong>6.</strong> {isEn ? 'Copy Client ID (...apps.googleusercontent.com) and paste it above.' : 'Skopiuj Client ID (...apps.googleusercontent.com) i wklej powyżej.'}</div>
              </div>
            )}
          </div>
          <GlassDialogFooter><GlassDialogClose variant="quiet">{isEn ? 'Close' : 'Zamknij'}</GlassDialogClose></GlassDialogFooter>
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
  const [artistsLimit, setArtistsLimit] = useState<number>(8);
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
        setPendingLimit(4); setRecentLimit(4); setArtistsLimit(8);
        fetchAnalysis(true); fetchAnalyzedArtists();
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
      await fetch('/api/worker-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ min_battery_pct: clamped }) });
      window.showToast?.(clamped === 0 ? (isEn ? 'Battery limit disabled' : 'Limit baterii wyłączony') : (isEn ? `Battery threshold: ${clamped}%` : `Próg baterii: ${clamped}%`));
      fetchAnalysis(true);
    } catch {}
  }, [fetchAnalysis, isEn]);

  const armBattRelease = () => {
    battDraggingRef.current = true;
    if (battReleaseBoundRef.current) return;
    battReleaseBoundRef.current = true;
    const onEnd = () => {
      battReleaseBoundRef.current = false; battDraggingRef.current = false;
      window.removeEventListener('pointerup', onEnd, true); window.removeEventListener('touchend', onEnd, true);
      setTimeout(() => commitBattery(battDraftRef.current), 30);
    };
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('touchend', onEnd, true);
  };

  const handleStart = async () => {
    try { await fetch('/api/worker/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); window.showToast?.(isEn ? 'AI Analyzer started' : 'Uruchomiono analizę AI'); fetchAnalysis(true); } catch {}
  };

  const handleStop = async () => {
    try { await fetch('/api/worker/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); window.showToast?.(isEn ? 'AI Analyzer stopped' : 'Zatrzymano analizę AI'); fetchAnalysis(true); } catch {}
  };

  const handleSearchArtist = async () => {
    const q = artistQuery.trim();
    if (!q) { setArtistResults([]); return; }
    setArtistSearching(true);
    try {
      const r = await fetch('/api/artists/search?q=' + encodeURIComponent(q));
      const d = await r.json();
      setArtistResults(Array.isArray(d.artists) ? d.artists : []);
    } catch { setArtistResults([{ name: q, thumb: '', indexed_count: 0 }]); }
    finally { setArtistSearching(false); }
  };

  const handleAnalyzeArtist = async (name: string) => {
    if (!name.trim()) return;
    try {
      await fetch('/api/artist/analyze-all', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() }) });
      window.showToast?.(isEn ? `Analyzing ${name}` : `Dodano do analizy: ${name}`);
      fetchAnalysis(true);
    } catch {}
  };

  if (!open) return null;

  const s = anData?.status || {}, ov = anData?.overview || {};
  const pending = anData?.pending || [], recent = anData?.recent_analyzed || [], failed = anData?.failed || [], bins = ov?.bpm_bins || [];
  const isRunning = Boolean(s.continuous) && !Boolean(s.stopped_by_user);

  const statusText = s.stopped_by_user ? (isEn ? 'Stopped' : 'Zatrzymano') : s.paused_reason ? s.paused_reason : s.active ? s.current_track : isRunning ? (isEn ? 'Looking for tracks...' : 'Szukam kolejnych utworów...') : (isEn ? 'Idle' : 'Gotowy (oczekuje)');
  const badgeLabel = s.paused_reason ? (isEn ? 'Paused' : 'Wstrzymana') : (isRunning || s.active) ? (isEn ? 'Active' : 'Aktywna') : (isEn ? 'Stopped' : 'Zatrzymana');
  const badgeColor = s.paused_reason ? '#f59e0b' : (isRunning || s.active ? '#22c55e' : '#ef4444');

  const fQuery = analyzedFilter.trim().toLowerCase();
  const filteredArtists = fQuery
    ? artistsData.filter((a: any) => (a.name || '').toLowerCase().includes(fQuery) || (a.tracks || []).some((t: any) => (t.title || '').toLowerCase().includes(fQuery)))
    : artistsData;
  const visibleArtists = filteredArtists.slice(0, fQuery ? 12 : artistsLimit);

  return createPortal(
    <div className="fixed inset-0 flex flex-col text-white select-none" style={{ zIndex: 2147482000, background: 'radial-gradient(circle at 15% 10%, rgba(34, 197, 94, 0.18), transparent 44%), radial-gradient(circle at 88% 18%, rgba(255, 46, 76, 0.16), transparent 42%), #07080b', backdropFilter: 'blur(28px)', WebkitBackdropFilter: 'blur(28px)' }}>
      <div className="flex items-center justify-between px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))] border-b border-white/10">
        <GlassButton aria-label={isEn ? 'Back' : 'Wróć'} size="sm" material="clear" className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white" onClick={() => window.closeAnalysisSheet?.()}><ArrowLeft size={17} /></GlassButton>
        <div className="flex items-center gap-2">
          <span className="text-[16px] font-extrabold tracking-tight">{isEn ? 'AI Analysis' : 'Analiza AI'}</span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-zinc-900/80 border border-white/15 text-[11px] font-bold text-white"><span className="w-2 h-2 rounded-full" style={{ backgroundColor: badgeColor }} /><span>{badgeLabel}</span></span>
        </div>
        <GlassButton aria-label={isEn ? 'Refresh' : 'Odśwież'} size="sm" material="clear" className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white" onClick={() => { fetchAnalysis(true); fetchAnalyzedArtists(); }}><RefreshCw size={15} /></GlassButton>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3.5 pb-[max(28px,env(safe-area-inset-bottom))]">
        <GlassCard material="tinted" tint={0.62} blur={16} className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-white/55">{isEn ? 'Background DSP Engine' : 'Silnik analizy w tle (DSP)'}</span>
            <span className="text-[11px] font-semibold text-white/60">{isEn ? 'Index' : 'Indeks'}: <strong className="text-white">{s.total_index || 0}</strong> · +{s.processed_session || 0}</span>
          </div>
          <div className="text-[15px] font-bold text-white leading-snug break-words">{statusText}</div>
          {s.current_stage ? <div className="text-[12px] font-medium text-emerald-300/90 -mt-1.5">{s.current_stage}</div> : null}
          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold text-white/80">
            <span className="px-2.5 py-1 rounded-full bg-white/10 border border-white/10">{isEn ? 'Queue' : 'Kolejka'}: {pending.length}</span>
            <span className="px-2.5 py-1 rounded-full bg-white/10 border border-white/10">{isEn ? 'Battery' : 'Bateria'}: {s.battery_pct !== undefined && s.battery_pct !== null ? `${s.battery_pct}%` : '—'}{s.battery_charging ? ' ⚡' : ''}</span>
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/20 text-emerald-200">MFCC + Chroma + Camelot</span>
          </div>
          <GlassButtonGroup aria-label="Analyzer control" size="md" material="clear" className="w-full bg-black/35 text-white [&_button]:flex-1 [&_button]:justify-center">
            <GlassButtonGroupItem onClick={handleStart} className={isRunning ? '!bg-emerald-500/30 !text-emerald-200 font-bold' : 'font-semibold'}><span className="inline-flex items-center gap-1.5"><Play size={13} /><span>Start</span></span></GlassButtonGroupItem>
            <GlassButtonGroupSeparator />
            <GlassButtonGroupItem onClick={handleStop} className={!isRunning ? '!bg-rose-500/25 !text-rose-200 font-bold' : 'font-semibold'}><span className="inline-flex items-center gap-1.5">{StopSvg}<span>Stop</span></span></GlassButtonGroupItem>
          </GlassButtonGroup>
        </GlassCard>

        <GlassCard material="tinted" tint={0.62} blur={16} className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-white">{isEn ? 'Battery threshold (pause below)' : 'Próg baterii (nie analizuj poniżej)'}</span>
            <span className="text-[13px] font-extrabold text-emerald-300 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/20">{battVal === 0 ? (isEn ? 'Off' : 'Wył.') : `${battVal}%`}</span>
          </div>
          <div className="w-full touch-none select-none py-1" style={{ touchAction: 'none' }} onPointerDownCapture={armBattRelease} onTouchStartCapture={armBattRelease}>
            <RangeSlider min={0} max={80} step={5} value={battVal} label="" showValue={false} theme="dark" color="#22c55e" size="md" onChange={(v: number) => { battDraftRef.current = v; setBattVal(v); }} />
          </div>
        </GlassCard>

        <GlassCard material="tinted" tint={0.62} blur={16} className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3">
          <div className="text-[14px] font-extrabold text-white">{isEn ? 'Add artist to analysis' : 'Dodaj wykonawcę do analizy'}</div>
          <div className="flex items-center gap-2">
            <GlassInput size="sm" material="tinted" placeholder={isEn ? 'Search artist...' : 'Wpisz nazwę wykonawcy...'} clearLabel={isEn ? 'Clear' : 'Wyczyść'} value={artistQuery} onValueChange={setArtistQuery} onKeyDown={(e: any) => { if (e.key === 'Enter') handleSearchArtist(); }} className="flex-1 bg-white/10 text-white border border-white/15" inputClassName="text-white placeholder:text-white/45" />
            <GlassButton size="sm" material="tinted" className="!h-8 !px-3.5 bg-white/15 text-white border border-white/20 shrink-0" onClick={handleSearchArtist}><span className="inline-flex items-center gap-1.5">{SearchSvg}<span>{artistSearching ? '...' : (isEn ? 'Find' : 'Szukaj')}</span></span></GlassButton>
          </div>
          {artistResults.length > 0 && (
            <div className="flex flex-col gap-2">
              {artistResults.slice(0, 6).map((ar: any) => (
                <div key={ar.name} className="flex items-center justify-between gap-2.5 p-2 rounded-2xl bg-white/5 border border-white/10">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-bold text-white truncate">{ar.name}</div>
                    <div className="text-[11px] text-white/55">{isEn ? `In index: ${ar.indexed_count || 0}` : `W indeksie: ${ar.indexed_count || 0} utw.`}</div>
                  </div>
                  <GlassButton size="sm" material="tinted" className="!h-8 !px-3 bg-emerald-500/25 border border-emerald-400/30 text-emerald-100 font-semibold shrink-0" onClick={() => handleAnalyzeArtist(ar.name)}><span className="inline-flex items-center gap-1"><Plus size={13} /><span>{isEn ? 'Analyze' : 'Analizuj'}</span></span></GlassButton>
                </div>
              ))}
            </div>
          )}
        </GlassCard>

        <GlassCard material="tinted" tint={0.62} blur={16} className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[14px] font-extrabold text-white">{isEn ? `Analyzed artists (${totalArtists})` : `Przeanalizowani artyści (${totalArtists})`}</span>
          </div>
          <GlassInput size="sm" material="tinted" placeholder={isEn ? 'Filter artists or tracks...' : 'Filtruj artystę lub tytuł...'} clearLabel={isEn ? 'Clear' : 'Wyczyść'} value={analyzedFilter} onValueChange={setAnalyzedFilter} className="w-full bg-white/10 text-white border border-white/15" inputClassName="text-white placeholder:text-white/45" />
          {visibleArtists.length > 0 ? (
            <GlassAccordion variant="tiles" tempo="quick" className="w-full" data-theme="dark">
              {visibleArtists.map((art: any) => (
                <GlassAccordionItem key={art.name} value={art.name} className="!bg-zinc-900/80 !text-white !border-white/15 !px-4">
                  <GlassAccordionTrigger className="!text-white !text-[14px] !py-2.5 !no-underline">
                    <span className="flex items-center justify-between w-full pr-2 min-w-0 gap-2"><span className="truncate font-bold">{art.name}</span><span className="text-[11px] font-semibold text-white/65 shrink-0 px-2 py-0.5 rounded-full bg-white/10">{art.count} {isEn ? 'tr.' : 'utw.'}</span></span>
                  </GlassAccordionTrigger>
                  <GlassAccordionContent className="!text-white/85">
                    <div className="flex flex-col gap-1.5 pt-1">
                      {(art.tracks || []).map((tr: any, tIdx: number) => (
                        <div key={tr.id || tIdx} className="flex items-center gap-2.5 p-2 rounded-xl bg-white/5 border border-white/10">
                          <img src={`/api/thumb?id=${encodeURIComponent(tr.id)}&u=${encodeURIComponent(tr.thumb || '')}`} alt="" className="w-9 h-9 rounded-lg object-cover shrink-0 bg-white/10" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] font-bold text-white truncate">{tr.title}</div>
                            <div className="text-[10.5px] text-white/60">{tr.bpm} BPM · {tr.camelot} · {tr.energy_pct}%</div>
                          </div>
                          <GlassButton aria-label="Play" size="sm" material="clear" className="!h-8 !w-8 !px-0 !bg-white/10 !border-white/15 !text-white shrink-0" onClick={() => { window.closeAnalysisSheet?.(); window.playTrackList?.([{ ...tr, _singlePick: true }], 0); }}><Play size={13} /></GlassButton>
                        </div>
                      ))}
                    </div>
                  </GlassAccordionContent>
                </GlassAccordionItem>
              ))}
            </GlassAccordion>
          ) : (
            <div className="text-[12px] text-white/55">{isEn ? 'No analyzed artists matching filter.' : 'Brak przeanalizowanych artystów.'}</div>
          )}
          {!fQuery && filteredArtists.length > artistsLimit && (
            <GlassButton size="sm" material="clear" className="w-full !bg-white/10 !border-white/15 !text-white" onClick={() => setArtistsLimit((c) => c + 12)}>{isEn ? `Show 12 more (${filteredArtists.length - artistsLimit} left)` : `Pokaż 12 więcej (zostało ${filteredArtists.length - artistsLimit})`}</GlassButton>
          )}
        </GlassCard>

        <GlassCard material="tinted" tint={0.62} blur={16} className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-2.5">
          <div className="text-[14px] font-extrabold text-white">{isEn ? `Pending queue (${pending.length})` : `Kolejka do analizy (${pending.length})`}</div>
          {pending.length > 0 ? (
            <div className="flex flex-col gap-2">
              {pending.slice(0, pendingLimit).map((t: any, i: number) => (
                <div key={t.id || i} className="flex items-center gap-2.5 p-2 rounded-2xl bg-white/5 border border-white/10">
                  <span className="text-[11px] text-white/45 w-4 text-center">{i + 1}</span>
                  <img src={`/api/thumb?id=${encodeURIComponent(t.id)}&u=${encodeURIComponent(t.thumb || '')}`} alt="" className="w-10 h-10 rounded-xl object-cover shrink-0" />
                  <div className="min-w-0 flex-1"><div className="text-[13px] font-bold text-white truncate">{t.title}</div><div className="text-[11px] text-white/60 truncate">{t.artist} · {t.source || ''}</div></div>
                </div>
              ))}
              {pending.length > pendingLimit && <GlassButton size="sm" material="clear" className="w-full !bg-white/10 !border-white/15 !text-white" onClick={() => setPendingLimit((c) => c + 6)}>{isEn ? 'Show more' : `Pokaż więcej (${pending.length - pendingLimit})`}</GlassButton>}
            </div>
          ) : <div className="text-[12px] text-white/55">{isEn ? 'Queue is empty — press Start to discover tracks.' : 'Kolejka pusta — kliknij Start, aby wyszukać i analizować utwory.'}</div>}
        </GlassCard>

        <GlassCard material="tinted" tint={0.62} blur={16} className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-2.5">
          <div className="text-[14px] font-extrabold text-white">{isEn ? `Recently analyzed (${recent.length})` : `Ostatnio przeanalizowane (${recent.length})`}</div>
          {recent.length > 0 ? (
            <div className="flex flex-col gap-2">
              {recent.slice(0, recentLimit).map((r: any, idx: number) => (
                <div key={r.id || idx} className="flex flex-col gap-2 p-2.5 rounded-2xl bg-white/5 border border-white/10">
                  <div className="flex items-center gap-2.5">
                    <img src={`/api/thumb?id=${encodeURIComponent(r.id)}&u=${encodeURIComponent(r.thumb || '')}`} alt="" className="w-10 h-10 rounded-xl object-cover shrink-0" />
                    <div className="min-w-0 flex-1"><div className="text-[13px] font-bold text-white truncate">{r.title}</div><div className="text-[11px] text-white/60 truncate">{r.artist} · {r.time_str || ''}</div></div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10.5px] font-bold">
                    <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200">{Number(r.bpm || 0).toFixed(1)} BPM</span>
                    <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200">{r.camelot}</span>
                    <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/80">{isEn ? 'Energy' : 'Energia'} {r.energy_pct}%</span>
                    <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/80">{Number(r.loudness_db || 0).toFixed(1)} dB</span>
                  </div>
                </div>
              ))}
              {recent.length > recentLimit && <GlassButton size="sm" material="clear" className="w-full !bg-white/10 !border-white/15 !text-white" onClick={() => setRecentLimit((c) => c + 6)}>{isEn ? 'Show more' : 'Pokaż więcej'}</GlassButton>}
            </div>
          ) : <div className="text-[12px] text-white/55">{isEn ? 'No analyzed tracks yet.' : 'Brak przeanalizowanych utworów.'}</div>}
        </GlassCard>

        {(bins.length > 0 || failed.length > 0) && (
          <GlassCard material="tinted" tint={0.62} blur={16} className="w-full rounded-[26px] p-4 border border-white/15 bg-zinc-900/65 text-white shadow-xl flex flex-col gap-3">
            {bins.length > 0 && (
              <div>
                <div className="text-[13px] font-bold text-white mb-2">{isEn ? 'Index BPM distribution' : 'Rozkład BPM w indeksie'}</div>
                <div className="grid grid-cols-5 gap-1.5 items-end h-20 pt-2">
                  {bins.map((b: any) => {
                    const maxC = Math.max(1, ...bins.map((x: any) => Number(x.count || 0)));
                    const hPct = Math.max(10, Math.round((Number(b.count || 0) / maxC) * 100));
                    return <div key={b.label} className="flex flex-col items-center gap-1 h-full justify-end"><span className="text-[10px] font-bold text-white/80">{b.count}</span><div className="w-full rounded-t-md bg-emerald-400/70" style={{ height: `${Math.max(8, Math.round(hPct * 0.52))}px` }} /><span className="text-[9.5px] text-white/55">{b.label}</span></div>;
                  })}
                </div>
              </div>
            )}
            {failed.length > 0 && (
              <div className="border-t border-white/10 pt-2.5 flex flex-col gap-1.5">
                <div className="text-[13px] font-bold text-white/90">{isEn ? `Skipped (${failed.length})` : `Pominięte (${failed.length})`}</div>
                {failed.slice(0, 5).map((f: any, idx: number) => <div key={idx} className="flex items-center justify-between gap-2 text-[11px] text-white/65"><span className="truncate">{f.artist} - {f.title}</span><span className="text-rose-300 shrink-0">{f.reason}</span></div>)}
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
      if (window.state?.view !== 'home') { setSlotEl(prev => prev === null ? prev : null); return; }
      const row = document.querySelector('#viewport .chips-row') as HTMLElement | null;
      if (!row) { setSlotEl(prev => prev === null ? prev : null); return; }
      Array.from(row.children).forEach((ch: any) => { if (!ch.classList?.contains('lg-moods-slot')) ch.style.display = 'none'; });
      let s = row.querySelector(':scope > .lg-moods-slot') as HTMLElement | null;
      if (!s) { s = document.createElement('span'); s.className = 'lg-moods-slot'; s.style.display = 'contents'; row.appendChild(s); }
      setSlotEl(prev => prev === s ? prev : s);
      const cur = (window as any).__activeHomeMood || 'Wszystko';
      setMood(prev => prev === cur ? prev : cur);
    };
    ensureSlot();
    const obs = new MutationObserver(ensureSlot);
    const vp = document.getElementById('viewport');
    if (vp) obs.observe(vp, { childList: true });
    window.addEventListener('pm-view-sync', ensureSlot);
    window.addEventListener('pm-lang-changed', ensureSlot);
    const t = setInterval(ensureSlot, 200);
    return () => { clearInterval(t); obs.disconnect(); window.removeEventListener('pm-view-sync', ensureSlot); window.removeEventListener('pm-lang-changed', ensureSlot); };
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
          <GlassButton key={m.id} size="sm" material={active ? 'tinted' : 'clear'} className={active ? '!h-9 !px-4 shrink-0 whitespace-nowrap !bg-white/25 !border-white/40 !text-white font-bold shadow-lg' : '!h-9 !px-4 shrink-0 whitespace-nowrap !bg-zinc-900/70 !border-white/15 !text-white/75 font-medium'} onClick={() => { setMood(m.id); (window as any).__activeHomeMood = m.id; (window as any).selectHomeMood?.(m.id); }}>
            {isEn ? m.en : m.pl}
          </GlassButton>
        );
      })}
    </div>,
    slotEl
  );
});

function MainTabsFallback({ view, onChange, lang }: { view: string; onChange: (v: string) => void; lang: string }) {
  const isEn = lang === 'en';
  const tabs = [
    { value: 'home', label: isEn ? 'Home' : 'Główna', icon: <Home size={16} /> },
    { value: 'library', label: isEn ? 'Library' : 'Biblioteka', icon: <Library size={16} /> },
    { value: 'ai-queue', label: isEn ? 'Session' : 'Ustawienia sesji', icon: SessionSlidersIcon },
  ];
  return (
    <div className="w-full flex items-center gap-1 p-1.5 rounded-full bg-zinc-900/88 backdrop-blur-2xl border border-white/15 shadow-2xl">
      {tabs.map(t => (
        <button key={t.value} type="button" onClick={() => onChange(t.value)} className={`flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 px-1 rounded-full text-[10px] font-semibold transition-colors ${view === t.value ? 'bg-white/20 text-white' : 'text-white/65'}`}>
          {t.icon}<span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}

const StandaloneMainTabs = memo(function StandaloneMainTabs() {
  const [lang] = useAppLang();
  const [view, setView] = useState<string>(() => window.state?.view || 'home');
  const isEn = lang === 'en';

  useEffect(() => {
    const sync = () => {
      const v = window.state?.view;
      if (v && ['home', 'library', 'ai-queue'].includes(v)) setView(prev => prev === v ? prev : v);
    };
    window.addEventListener('pm-view-sync', sync);
    const t = setInterval(sync, 250);
    return () => { clearInterval(t); window.removeEventListener('pm-view-sync', sync); };
  }, []);

  const handleChange = useCallback((v: string) => {
    setView(v);
    if (window.state?.view !== v) window.navigate?.(v);
  }, []);

  const options = [
    { value: 'home', label: isEn ? 'Home' : 'Główna', icon: <Home size={16} /> },
    { value: 'library', label: isEn ? 'Library' : 'Biblioteka', icon: <Library size={16} /> },
    { value: 'ai-queue', label: isEn ? 'Session' : 'Ustawienia sesji', icon: SessionSlidersIcon },
  ];

  return (
    <HostErrorBoundary name="MainTabs" fallback={<MainTabsFallback view={view} onChange={handleChange} lang={lang} />}>
      <GlassTabs aria-label={isEn ? 'Navigation' : 'Nawigacja'} size="md" className="w-full bg-zinc-900/75 text-white border border-white/15 shadow-2xl touch-none select-none [&_button]:flex-1 [&_button]:basis-0 [&_button]:flex-col [&_button]:justify-center [&_button]:items-center [&_button]:gap-0.5 [&_button]:py-1.5 [&_button]:px-1 [&_button]:text-[10px] [&_button]:leading-tight [&_button]:text-white/70" highlightClassName="!bg-white/20 !text-white !shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]" value={view} onValueChange={handleChange} options={options} />
    </HostErrorBoundary>
  );
});

const BackHeaderHost = memo(function BackHeaderHost({ lang }: { lang: string }) {
  const [curView, setCurView] = useState<string>(() => window.state?.view || 'home');
  const [mountEl, setMountEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const ensureMount = () => {
      const left = document.querySelector('.topbar-left');
      let m = document.getElementById('pm-back-mount');
      if (!m) { m = document.createElement('div'); m.id = 'pm-back-mount'; if (left) left.insertBefore(m, left.firstChild); }
      else if (left && m.parentElement !== left) { left.insertBefore(m, left.firstChild); }
      setMountEl(prev => prev === m ? prev : m);
    };
    const sync = () => { ensureMount(); const v = window.state?.view || 'home'; setCurView(prev => prev === v ? prev : v); };
    sync();
    const t = setInterval(sync, 180);
    window.addEventListener('pm-view-sync', sync);
    return () => { clearInterval(t); window.removeEventListener('pm-view-sync', sync); };
  }, []);
  if (!mountEl || ['home', 'library', 'ai-queue'].includes(curView)) return null;
  return createPortal(
    <GlassButton aria-label={lang === 'en' ? 'Back' : 'Wstecz'} size="sm" material="clear" className="!h-9 !w-9 !px-0 !bg-white/10 !border-white/20 !text-white" onClick={() => { if (window.state?.history?.length) window.goBack?.(); else window.navigate?.(curView === 'playlist' ? 'library' : 'home'); }}>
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
  const [ytHistLinked, setYtHistLinked] = useState<boolean>(false);
  const [audioOffMs, setAudioOffMs] = useState<number>(() => window.__getAudioOffsetMs?.() || 0);

  useEffect(() => {
    const ensureMount = () => {
      const right = document.querySelector('.topbar-right');
      let m = document.getElementById('pm-profile-mount');
      if (!m) { m = document.createElement('div'); m.id = 'pm-profile-mount'; if (right) right.appendChild(m); else document.body.appendChild(m); }
      else if (right && m.parentElement !== right) { right.appendChild(m); }
      setMountEl(prev => prev === m ? prev : m);
    };
    const sync = () => {
      ensureMount();
      const st = window.state;
      const tok = st?.accessToken || localStorage.getItem('pm_oauth_tok_v1') || '';
      const demo = Boolean(st?.isDemo);
      const isConn = Boolean(tok || demo);
      const ch = st?.channel, prof = st?.profile;
      const pic = ch?.snippet?.thumbnails?.default?.url || ch?.snippet?.thumbnails?.high?.url || prof?.picture || '';
      const name = ch?.snippet?.title || prof?.name || (demo ? (isEn ? 'Demo Mode' : 'Tryb Demo') : (isConn ? (isEn ? 'YT Profile' : 'Profil YT') : (isEn ? 'Guest' : 'Gość')));
      const nextSig = `${isConn ? 1 : 0}|${name}|${pic}`;
      setAuthSig(prev => prev === nextSig ? prev : nextSig);
      const ck = window.PulseNative?.getYtCookies?.() || '';
      setYtHistLinked(ck.includes('SAPISID'));
      setAudioOffMs(window.__getAudioOffsetMs?.() || 0);
    };
    sync();
    const t = setInterval(sync, 600);
    (window as any).__togglePulseProfile = (force?: boolean) => setMenuOpen(prev => typeof force === 'boolean' ? force : !prev);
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
      if (window.state) { window.state.accessToken = null; window.state.isDemo = false; window.state.profile = null; window.state.channel = null; }
      localStorage.removeItem('pm_oauth_tok_v1');
      localStorage.removeItem('pm_oauth_exp_v1');
      window.updateAuthHeader?.();
      window.render?.();
    }
  };

  return createPortal(
    <div className="inline-flex items-center gap-1.5">
      <GlassDropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <GlassDropdownMenuTrigger aria-label="Menu" className="!h-9 !w-9 !px-0 !gap-0 !bg-white/10 !border-white/20 !text-white">
          {pic ? <img src={pic} className="w-7 h-7 rounded-full object-cover pointer-events-none" alt="" /> : <User size={17} className="pointer-events-none" />}
        </GlassDropdownMenuTrigger>
        <GlassDropdownMenuContent align="end" sideOffset={10} className="z-[9999] min-w-[235px] text-white">
          <div className="px-3.5 py-2 border-b border-white/15 mb-1">
            <div className="text-[13.5px] font-bold text-white truncate max-w-[195px]">{name || (isEn ? 'Guest' : 'Gość')}</div>
            <div className="text-[11px] text-white/60 truncate max-w-[195px]">
              {window.state?.channel?.snippet?.customUrl || window.state?.profile?.email || (window.state?.isDemo ? (isEn ? 'Demo Mode' : 'Tryb Demo') : (isConn ? (isEn ? 'Connected to YT Music' : 'Połączono z YT Music') : 'NextMusic'))}
            </div>
          </div>
          {isConn ? (
            <>
              <GlassDropdownMenuItem onSelect={() => window.navigate?.('profile')}><User /><span>{isEn ? 'Profile & stats' : 'Profil i statystyki'}</span></GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => (window as any).refreshAllUserData?.()}><RefreshCw /><span>{isEn ? 'Refresh library' : 'Odśwież bibliotekę'}</span></GlassDropdownMenuItem>
            </>
          ) : (
            <>
              <GlassDropdownMenuItem onSelect={() => window.connectGoogle?.()}><User /><span>{isEn ? 'Connect Google' : 'Połącz konto Google'}</span></GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => (window as any).openClientIdGuide?.()}><Settings /><span>{isEn ? 'Client ID + Tutorial' : 'Client ID + Instrukcja'}</span></GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => window.loadDemoMode?.()}><Play /><span>{isEn ? 'Demo Mode' : 'Tryb Demo'}</span></GlassDropdownMenuItem>
            </>
          )}
          <GlassDropdownMenuItem onSelect={() => window.PulseNative?.openYtMusicLogin?.()}>
            <RefreshCw />
            <span>{ytHistLinked ? (isEn ? 'YT Music History: Active' : 'Historia YT Music: Aktywna') : (isEn ? 'Connect YT Music History' : 'Połącz historię YT Music')}</span>
          </GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => (window as any).openAnalysisSheet?.()}>{ActivityIcon}<span>{isEn ? 'AI Analysis' : 'Analiza AI'}</span></GlassDropdownMenuItem>
                    <GlassDropdownMenuItem onSelect={() => window.openAudioSyncModal?.()}>
            <RefreshCw />
            <span>{isEn ? `Audio Delay Sync (${audioOffMs} ms)` : `Synchronizacja opóźnienia (${audioOffMs} ms)`}</span>
          </GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => window.openConfigModal?.()}><Settings /><span>{isEn ? 'Settings & API' : 'Ustawienia'}</span></GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => setLang(isEn ? 'pl' : 'en')}><Globe /><span>{isEn ? 'Language: English → PL' : 'Język: Polski → EN'}</span></GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => (window as any).openWelcomeScreen?.()}><Sparkles /><span>{isEn ? 'Welcome screen' : 'Ekran powitania'}</span></GlassDropdownMenuItem>
          <GlassDropdownMenuItem onSelect={() => window.openLogsModal?.()}><FileText /><span>{isEn ? 'System logs' : 'Logi systemu'}</span></GlassDropdownMenuItem>
          {isConn && (
            <>
              <GlassDropdownMenuSeparator />
              <GlassDropdownMenuItem destructive onSelect={handleLogout}><LogOut /><span>{isEn ? 'Log out' : 'Wyloguj się'}</span></GlassDropdownMenuItem>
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
      setTitle(''); setPrivacy('private'); setInvalid(false); setSaving(false); setOpen(true);
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = title.trim();
    if (!trimmed) { setInvalid(false); requestAnimationFrame(() => setInvalid(true)); window.showToast?.(isEn ? 'Enter playlist title' : 'Wpisz tytuł playlisty'); return; }
    setSaving(true);
    try { await (window as any).__createPulsePlaylist?.(trimmed, privacy); setOpen(false); }
    finally { setSaving(false); }
  };

  return (
    <GlassDialog open={open} onOpenChange={setOpen}>
      <GlassDialogContent className="z-[9995] text-white">
        <GlassDialogTitle>{isEn ? 'New playlist' : 'Nowa playlista'}</GlassDialogTitle>
        <form className="flex flex-col gap-3.5" onSubmit={handleSubmit} noValidate>
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-semibold text-white/65 px-1">{isEn ? 'Title' : 'Tytuł'}</label>
            <GlassInput size="md" placeholder={isEn ? 'Enter playlist name...' : 'Wpisz nazwę playlisty...'} clearLabel={isEn ? 'Clear' : 'Wyczyść'} value={title} onValueChange={(v: string) => { setTitle(v); if (v.trim()) setInvalid(false); }} aria-invalid={invalid || undefined} className="w-full" />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-semibold text-white/65 px-1">{isEn ? 'Visibility' : 'Widoczność'}</label>
            <GlassTabs aria-label="Visibility" size="sm" value={privacy} onValueChange={setPrivacy} className="w-full bg-white/10 text-white border border-white/15 [&_button]:flex-1 [&_button]:justify-center [&_button]:text-white/70" highlightClassName="!bg-white/22 !text-white" options={[{ value: 'private', label: isEn ? 'Private' : 'Prywatna' }, { value: 'unlisted', label: isEn ? 'Unlisted' : 'Niepubliczna' }, { value: 'public', label: isEn ? 'Public' : 'Publiczna' }]} />
          </div>
          <GlassDialogFooter>
            <GlassDialogClose variant="quiet" disabled={saving}>{isEn ? 'Cancel' : 'Anuluj'}</GlassDialogClose>
            <GlassDialogClose variant="solid" type="submit" disabled={saving}>{saving ? (isEn ? 'Creating...' : 'Tworzę...') : (isEn ? 'Create' : 'Dalej')}</GlassDialogClose>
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
      } else { setMountEl(prev => prev === null ? prev : null); }
    };
    sync();
    const t = setInterval(sync, 180);
    window.addEventListener('pm-view-sync', sync);
    return () => { clearInterval(t); window.removeEventListener('pm-view-sync', sync); };
  }, []);

  if (!mountEl || window.state?.view !== 'library') return null;

  return createPortal(
    <GlassTabs aria-label={isEn ? 'Library source' : 'Źródło biblioteki'} size="sm" className="w-full bg-zinc-900/75 text-white border border-white/15 shadow-lg touch-none select-none [&_button]:flex-1 [&_button]:basis-0 [&_button]:justify-center [&_button]:text-white/75" highlightClassName="!bg-white/20 !text-white !shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]" value={libTab} onValueChange={(v: string) => { setLibTab(v); (window as any).__setLibTab?.(v); }} options={[{ value: 'cloud', label: isEn ? 'Cloud' : 'Chmura' }, { value: 'local', label: isEn ? 'Local' : 'Lokalne' }]} />,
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
    if (!wasDirty) { if (window.state) window.state.isSeeking = false; return; }
    setTimeout(() => onChange?.(targetVal), 15);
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

  return (
    <div className="w-full touch-none select-none [&_.justify-between]:hidden [&_label]:hidden [&_[class*=thumb]]:!h-5 [&_[class*=thumb]]:!w-8" style={{ touchAction: 'none' }} onPointerDownCapture={armReleaseListeners} onTouchStartCapture={armReleaseListeners}>
      <RangeSlider min={min} max={max} value={val} onChange={(v: number) => { valRef.current = v; setVal(v); dirtyRef.current = true; onInput?.(v); }} />
    </div>
  );
}

window.createIos27Slider = function (container: HTMLElement, opts: any) {
  if (!container) return { setValue: () => {} };
  let setter: ((v: number) => void) | null = null;
  getRoot(container).render(<SliderHost min={opts.min ?? 0} max={opts.max ?? 100} initial={opts.value ?? 50} onInput={opts.onInput} onChange={opts.onChange} registerSetter={(fn: any) => { setter = fn; }} />);
  return { setValue: (v: number) => { if (setter) setter(v); } };
};

function SwitchHost({ initial = false, label = '', onChange, registerSetter }: any) {
  const [checked, setChecked] = useState<boolean>(Boolean(initial));
  useEffect(() => { registerSetter((v: boolean) => setChecked(Boolean(v))); }, []);
  return (
    <div className="flex items-center justify-between gap-3 w-full">
      {label ? <span className="text-[13px] font-semibold text-white">{label}</span> : null}
      <Switch checked={checked} onChange={(next: boolean) => { setChecked(next); onChange?.(next); }} label="" />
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


const AiInspectorPanel = memo(function AiInspectorPanel({ lang }: { lang: string }) {
  const isEn = lang === 'en';
  const [tab, setTab] = useState<'next' | 'state' | 'logs' | 'rules'>('next');
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [queueSnap, setQueueSnap] = useState<{ queue: any[]; idx: number }>(() => ({
    queue: [...(window.state?.queue || [])],
    idx: window.state?.currentIndex ?? -1,
  }));

  const loadData = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/ai-inspector');
      if (r.ok) setData(await r.json());
    } catch {}
    setQueueSnap({
      queue: [...(window.state?.queue || [])],
      idx: window.state?.currentIndex ?? -1,
    });
    setBusy(false);
  }, []);

  useEffect(() => {
    loadData();
    const onSync = () => loadData();
    window.addEventListener('pm-queue-updated', onSync);
    window.addEventListener('pm-np-sync', onSync);
    return () => {
      window.removeEventListener('pm-queue-updated', onSync);
      window.removeEventListener('pm-np-sync', onSync);
    };
  }, [loadData]);

  const recalcTail = async () => {
    setBusy(true);
    await window.fetchAiRecommendations?.({ replaceAiTail: true, skipTrigger: 'inspector' });
    await loadData();
  };

  const st = data?.stats || {};
  const p5 = st.phase5 || {};
  const lastDec = data?.last_decision || {};
  const decTracks: any[] = Array.isArray(lastDec.tracks) ? lastDec.tracks : [];
  const decMap: Record<string, any> = {};
  for (const dt of decTracks) { if (dt?.id) decMap[dt.id] = dt; }

  const curIdx = Math.max(-1, queueSnap.idx);
  const curTrack = curIdx >= 0 ? queueSnap.queue[curIdx] : null;
  const upcoming = curIdx >= 0 ? queueSnap.queue.slice(curIdx + 1, curIdx + 6) : queueSnap.queue.slice(0, 5);
  const displayNextList = upcoming.length > 0 ? upcoming : decTracks.slice(0, 4);

  const cwList: any[] = Array.isArray(data?.cluster_weights) ? data.cluster_weights : [];
  const activeClIdx = Number(lastDec.cluster_idx ?? 0);
  const activeCw = cwList.find((x: any) => Number(x.cluster_idx) === activeClIdx) || cwList[0] || null;
  const ledger: any[] = Array.isArray(data?.recent_ledger) ? data.recent_ledger : [];
  const rules: any[] = Array.isArray(data?.rules) ? data.rules : [];
  const topLoved: any[] = Array.isArray(data?.top_loved) ? data.top_loved : [];
  const cooldowns: any[] = Array.isArray(data?.cooldowns) ? data.cooldowns : [];
  const bannedArts: string[] = Array.isArray(data?.banned_artists) ? data.banned_artists : [];

  const fmtTimeAgo = (ts: number) => {
    if (!ts) return '';
    const d = Math.max(0, Math.round(Date.now() / 1000 - ts));
    if (d < 60) return `${d}s`;
    if (d < 3600) return `${Math.floor(d / 60)}m`;
    if (d < 86400) return `${Math.floor(d / 3600)}h`;
    return `${Math.floor(d / 86400)}d`;
  };

  return (
    <div className="ios27-glass rounded-[22px] p-4 mb-6 flex flex-col gap-3.5 text-white">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[16px] font-extrabold tracking-tight">{isEn ? 'AI Inspector' : 'Inspektor AI'}</div>
          <div className="text-[11px] text-white/55">
            {st.engine_mode || 'PRO v5'} · {st.index_tracks || 0} {isEn ? 'indexed' : 'w indeksie'} · {st.total_events || 0} {isEn ? 'events' : 'zdarzeń'}
          </div>
        </div>
        <GlassButton size="sm" material="clear" className="!h-8 !px-3 !bg-white/10 !border-white/20 !text-white text-xs font-bold" onClick={loadData}>
          <span className="inline-flex items-center gap-1.5"><RefreshCw size={12} className={busy ? 'animate-spin' : ''} /><span>{isEn ? 'Refresh' : 'Odśwież'}</span></span>
        </GlassButton>
      </div>

      <GlassTabs
        aria-label="AI Inspector"
        size="sm"
        value={tab}
        onValueChange={(v: string) => setTab((v as any) || 'next')}
        className="w-full bg-black/35 text-white border border-white/12 [&_button]:flex-1 [&_button]:justify-center [&_button]:text-[11.5px] [&_button]:text-white/70"
        highlightClassName="!bg-white/20 !text-white"
        options={[
          { value: 'next', label: isEn ? 'Why next?' : 'Następna' },
          { value: 'state', label: isEn ? 'AI State' : 'Stan AI' },
          { value: 'logs', label: isEn ? 'Ledger' : 'Dziennik' },
          { value: 'rules', label: isEn ? 'Rules' : 'Zasady' },
        ]}
      />

      {tab === 'next' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-white/6 border border-white/10">
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-white/45">{isEn ? 'Current anchor' : 'Obecny punkt odniesienia'}</div>
              <div className="text-[12.5px] font-bold truncate">{curTrack ? `${curTrack.title} — ${curTrack.artist}` : (isEn ? 'No active track' : 'Brak grającego utworu')}</div>
            </div>
            <GlassButton size="sm" material="tinted" className="!h-8 !px-3 !bg-rose-500/25 !border-rose-400/40 !text-white text-[11px] font-bold shrink-0" onClick={recalcTail}>
              {isEn ? 'Recalc AI' : 'Przelicz AI'}
            </GlassButton>
          </div>

          {lastDec.ts ? (
            <div className="flex flex-wrap gap-1.5 text-[10.5px]">
              <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/80">Klaster #{activeClIdx}</span>
              <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/80">{isEn ? 'Pool' : 'Pula'}: {lastDec.pool_size || 0}</span>
              <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/80">{isEn ? 'Energy target' : 'Cel energii'}: {lastDec.base_energy_pct ?? 65}%</span>
              {lastDec.trigger ? <span className="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-200">Trigger: {lastDec.trigger}</span> : null}
              {lastDec.party_override ? <span className="px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-200">PARTY OVERRIDE</span> : null}
              {lastDec.fatigue_pivot ? <span className="px-2 py-0.5 rounded-full bg-rose-500/25 text-rose-200">FATIGUE PIVOT</span> : null}
            </div>
          ) : null}

          {displayNextList.length === 0 ? (
            <div className="text-[12.5px] text-white/60 text-center py-4">
              {isEn ? 'Play any song or click Recalc AI to inspect why each next song is chosen.' : 'Włącz utwór lub kliknij „Przelicz AI”, aby zobaczyć dokładne powody wyboru następnej piosenki.'}
            </div>
          ) : displayNextList.map((tr: any, i: number) => {
            const why = tr.ai_why || decMap[tr.id]?.ai_why || null;
            const isNext = i === 0 && upcoming.length > 0;
            return (
              <div key={(tr.id || '') + '_' + i} className={`rounded-2xl p-3 border flex flex-col gap-2 ${isNext ? 'bg-rose-500/12 border-rose-400/35' : 'bg-white/5 border-white/10'}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-rose-300">
                      {isNext ? (isEn ? 'NEXT IN QUEUE' : 'NASTĘPNA PIOSENKA') : `#${i + 1} ${tr.origin === 'manual' ? '· Manual' : (tr.origin === 'playlist' ? '· Playlista' : '· AI')}`}
                    </div>
                    <div className="text-[13.5px] font-extrabold truncate">{tr.title}</div>
                    <div className="text-[11.5px] text-white/60 truncate">{tr.artist}</div>
                  </div>
                  {why?.total_score !== undefined ? (
                    <div className="text-right shrink-0">
                      <div className="text-[10px] text-white/45">Score</div>
                      <div className="text-[15px] font-black text-emerald-300 tabular-nums">{why.total_score}</div>
                    </div>
                  ) : null}
                </div>

                {tr.reason ? (
                  <div className="text-[11px] text-rose-200/90 font-semibold">{tr.reason}</div>
                ) : null}

                {why && why.source === 'pro_v5' ? (
                  <div className="grid grid-cols-2 gap-1.5 text-[10.5px] pt-1 border-t border-white/10">
                    <div className="bg-black/25 rounded-lg px-2 py-1">Audio: <strong>{why.audio_sim_pct}%</strong> <span className="text-white/50">(M:{why.mert_pct} T:{why.timbre_pct} R:{why.rhythm_pct} Mel:{why.melody_pct})</span></div>
                    <div className="bg-black/25 rounded-lg px-2 py-1">DJ mix: <strong>{why.dj_trans >= 0 ? `+${why.dj_trans}` : why.dj_trans}</strong> <span className="text-white/50">({why.bpm} BPM · {why.camelot})</span></div>
                    <div className="bg-black/25 rounded-lg px-2 py-1">{isEn ? 'Energy' : 'Energia'}: <strong>{why.energy_pct}%</strong> <span className="text-white/50">({isEn ? 'target' : 'cel'} {why.target_energy_pct}%, +{why.energy_fit})</span></div>
                    <div className="bg-black/25 rounded-lg px-2 py-1">{isEn ? 'Taste & Niche' : 'Gust & Nisza'}: <strong className={why.taste_bias >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{why.taste_bias >= 0 ? `+${why.taste_bias}` : why.taste_bias}</strong> / <strong>{why.niche_score >= 0 ? `+${why.niche_score}` : why.niche_score}</strong></div>
                    {(why.scene_prompt_bonus !== 0 || why.markov_bonus !== 0) ? (
                      <div className="bg-black/25 rounded-lg px-2 py-1">{isEn ? 'Scene/Markov' : 'Scena/Markov'}: <strong>+{((why.scene_prompt_bonus || 0) + (why.markov_bonus || 0)).toFixed(3)}</strong></div>
                    ) : null}
                    <div className="bg-black/25 rounded-lg px-2 py-1">{isEn ? 'Penalties' : 'Kary'}: <strong className="text-rose-300">-{((why.fatigue_pen || 0) + (why.mmr_pen || 0) + (why.art_pen || 0) + (why.rep_pen || 0)).toFixed(3)}</strong> <span className="text-white/45">(MMR:{why.mmr_pen} Zm:{why.fatigue_pen})</span></div>
                  </div>
                ) : why && why.source === 'ytm_radio_online' ? (
                  <div className="text-[11px] text-sky-200/80 pt-1 border-t border-white/10">
                    {isEn ? `Fallback online from YTM Watch-Next (local pool too small: ${why.pool_size})` : `Dobrano online z YTM Radio (mała lokalna pula: ${why.pool_size})`}
                  </div>
                ) : (
                  <div className="text-[11px] text-white/55 pt-1 border-t border-white/10">
                    {tr.origin === 'manual' ? (isEn ? 'Picked manually by user' : 'Dodano ręcznie przez użytkownika') : (isEn ? 'From active playlist' : 'Z otwartej playlisty')}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {tab === 'state' && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 text-[12px]">
            <div className="bg-white/6 border border-white/10 rounded-xl p-2.5">
              <div className="text-[10px] text-white/50 uppercase">Skip Rate / Passa</div>
              <div className="text-[16px] font-black">{st.skip_rate ?? 0}% <span className="text-[11px] text-white/55 font-semibold">· max {p5.max_streak ?? 0}</span></div>
            </div>
            <div className="bg-white/6 border border-white/10 rounded-xl p-2.5">
              <div className="text-[10px] text-white/50 uppercase">Discovery / Complete</div>
              <div className="text-[16px] font-black">{p5.discovery_success_rate ?? 0}% <span className="text-[11px] text-white/55 font-semibold">· {st.completions ?? 0}</span></div>
            </div>
            <div className="bg-white/6 border border-white/10 rounded-xl p-2.5">
              <div className="text-[10px] text-white/50 uppercase">{isEn ? 'Session (+/-)' : 'Sesja (+ / -)'}</div>
              <div className="text-[14px] font-bold">+{lastDec.session_pos_count ?? 0} / -{lastDec.session_neg_count ?? 0} <span className="text-[11px] text-white/55">({lastDec.session_anchors_count ?? 0} {isEn ? 'anchors' : 'kotwic'})</span></div>
            </div>
            <div className="bg-white/6 border border-white/10 rounded-xl p-2.5">
              <div className="text-[10px] text-white/50 uppercase">{isEn ? 'Time / Clusters' : 'Pora / Klastry'}</div>
              <div className="text-[14px] font-bold">{st.time_bucket || '—'} · #{activeClIdx}/{data?.overview?.clusters_count ?? 0}</div>
            </div>
          </div>

          {activeCw && (
            <div className="bg-white/6 border border-white/10 rounded-2xl p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between text-[12px] font-bold">
                <span>{isEn ? `Learned weights — Cluster #${activeCw.cluster_idx}` : `Nauczone wagi AI — Klaster #${activeCw.cluster_idx}`}</span>
                <span className="text-[10.5px] text-emerald-300">{activeCw.updates} {isEn ? 'updates' : 'aktualizacji'}</span>
              </div>
              {[
                ['MERT (ogólne)', activeCw.w_mert, 0.65],
                ['Timbre (barwa)', activeCw.w_tim, 0.40],
                ['Rhythm (rytm)', activeCw.w_rhy, 0.40],
                ['Melody (melodia)', activeCw.w_mel, 0.35],
                ['DJ (BPM+Camelot)', activeCw.w_dj, 0.48],
                ['Energy (energia)', activeCw.w_eng, 0.38],
                ['Novelty (nisza)', activeCw.w_nov, 0.40],
              ].map(([lbl, val, max]: any) => (
                <div key={lbl} className="flex items-center gap-2 text-[11px]">
                  <span className="w-28 truncate text-white/75">{lbl}</span>
                  <div className="flex-1 h-2 rounded-full bg-white/10 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400" style={{ width: `${Math.min(100, Math.round((Number(val) / max) * 100))}%` }} />
                  </div>
                  <span className="w-10 text-right tabular-nums font-bold">{Number(val).toFixed(2)}</span>
                </div>
              ))}
            </div>
          )}

          {topLoved.length > 0 && (
            <div className="bg-white/6 border border-white/10 rounded-2xl p-3 flex flex-col gap-1.5">
              <div className="text-[12px] font-bold mb-1">{isEn ? 'Highest taste_score tracks' : 'Najwyższy wynik gustu (taste_score)'}</div>
              {topLoved.map((t: any) => (
                <div key={t.id} className="flex items-center justify-between gap-2 text-[11.5px] py-1 border-b last:border-b-0 border-white/8">
                  <div className="truncate flex-1">{t.title} <span className="text-white/50">— {t.artist}</span></div>
                  <span className="font-bold text-emerald-300 shrink-0">+{t.taste_score}{t.rating ? ` · ★${t.rating}` : ''}</span>
                </div>
              ))}
            </div>
          )}

          {(cooldowns.length > 0 || bannedArts.length > 0) && (
            <div className="bg-white/6 border border-white/10 rounded-2xl p-3 flex flex-col gap-1.5">
              <div className="text-[12px] font-bold text-rose-300 mb-1">{isEn ? 'Cooldowns & Blocked' : 'Blokady i cooldowny AI'}</div>
              {bannedArts.length > 0 && (
                <div className="text-[11px] text-rose-200/90 mb-1">{isEn ? 'Banned artists:' : 'Zablokowani wykonawcy:'} {bannedArts.join(', ')}</div>
              )}
              {cooldowns.map((c: any) => (
                <div key={c.id} className="flex items-center justify-between gap-2 text-[11px] py-1 border-b last:border-b-0 border-white/8">
                  <div className="truncate flex-1">{c.title} <span className="text-white/50">({c.taste_score})</span></div>
                  <span className="font-bold text-amber-300 shrink-0">{c.days_left}d</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'logs' && (
        <div className="flex flex-col gap-1.5 max-h-[380px] overflow-y-auto pr-1">
          {ledger.length === 0 ? (
            <div className="text-[12px] text-white/55 text-center py-4">{isEn ? 'No reward/penalty events yet.' : 'Brak jeszcze zdarzeń nagród i kar.'}</div>
          ) : ledger.map((ev: any, idx: number) => {
            const w = Number(ev.weight || 0);
            const cls = w > 0 ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/30' : (w < 0 ? 'bg-rose-500/20 text-rose-300 border-rose-400/30' : 'bg-white/10 text-white/70 border-white/15');
            return (
              <div key={idx} className="flex items-center justify-between gap-2 bg-white/5 border border-white/8 rounded-xl px-2.5 py-2 text-[11.5px]">
                <div className="min-w-0 flex-1">
                  <div className="font-bold truncate">{ev.title || ev.event_type}</div>
                  <div className="text-[10.5px] text-white/55 truncate">
                    {ev.event_type}{ev.orig_event ? ` (z ${ev.orig_event})` : ''}
                    {ev.rating ? ` ★${ev.rating}/10` : ''}
                    {ev.pos > 0 ? ` · ${ev.pos}s` : ''}{ev.dur > 0 ? `/${ev.dur}s` : ''}
                    {` · suma: ${ev.taste_score}`}
                    {ev.cooldown_days > 0 ? ` · CD ${ev.cooldown_days}d` : ''}
                    {` · ${fmtTimeAgo(ev.ts)}`}
                  </div>
                </div>
                <span className={`px-2 py-0.5 rounded-full border text-[11px] font-black tabular-nums shrink-0 ${cls}`}>
                  {w > 0 ? `+${w}` : w}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {tab === 'rules' && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[11px] text-white/65 leading-relaxed mb-1">
            {isEn
              ? 'Exact rewards & penalties used by AppDatabase + VectorEngine online RL:'
              : 'Dokładne nagrody i kary używane przez AppDatabase + VectorEngine (uczenie online):'}
          </div>
          {rules.map((r: any) => (
            <div key={r.event} className="bg-white/5 border border-white/8 rounded-xl px-2.5 py-2 text-[11px] flex flex-col gap-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-white">{r.label} <span className="text-white/40 font-mono">({r.event})</span></span>
                <span className={`font-black tabular-nums ${String(r.cache_delta).startsWith('-') ? 'text-rose-300' : (String(r.cache_delta).startsWith('+') ? 'text-emerald-300' : 'text-white/70')}`}>
                  {r.cache_delta}
                </span>
              </div>
              <div className="text-[10px] text-white/55">
                Sesja: {r.session_weight} · Klaster LR: {r.cluster_reward} · Cooldown: {r.cooldown}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

function LiquidGlassShell() {
  const [lang, setLang] = useAppLang();
  const [qlMode, setQlMode] = useState<string>('queue');
  const [portals, setPortals] = useState<PortalItem[]>([]);

  useEffect(() => {
    let scanTimer: any = null;
    let lastPortalSig = '';

    const wrapFn = (fnName: string, delay = 30) => {
      const orig = (window as any)[fnName];
      if (orig && !orig.__lgWrapped) {
        const wrapped = function (this: any, ...args: any[]) {
          const r = orig.apply(this, args);
          window.dispatchEvent(new Event('pm-view-sync'));
          scheduleScan(delay);
          return r;
        };
        (wrapped as any).__lgWrapped = true;
        (window as any)[fnName] = wrapped;
      }
    };

    const isOpen = (id: string) => Boolean(document.getElementById(id)?.classList.contains('open'));

    const scanPortals = () => {
      ['navigate', 'goBack', 'render', 'updateAuthHeader', 'openConfigModal', 'closeConfigModal', 'openLogsModal', 'openAnalysisSheet', 'openQlSheet'].forEach(fn => wrapFn(fn, 45));

      const en = (localStorage.getItem('pm_lang') || 'pl') === 'en';
      const list: PortalItem[] = [];
      const add = (id: string, sel: string | HTMLElement | null, node: React.ReactNode) => {
        const el = typeof sel === 'string' ? document.querySelector(sel) as HTMLElement | null : sel;
        if (!el) return;
        Array.from(el.children).forEach((ch: any) => { if (!ch.classList?.contains('lg-portal-slot')) ch.style.display = 'none'; });
        let slot = el.querySelector(':scope > .lg-portal-slot') as HTMLElement | null;
        if (!slot) { slot = document.createElement('span'); slot.className = 'lg-portal-slot'; slot.style.display = 'contents'; el.appendChild(slot); }
        list.push({ id, target: slot, node });
      };
      const replaceBtn = (id: string, sel: string, node: React.ReactNode, show = true) => {
        const btn = document.querySelector(sel) as HTMLElement | null;
        if (!btn || !btn.parentElement) return;
        btn.style.setProperty('display', 'none', 'important'); btn.setAttribute('hidden', 'true');
        let slot = btn.parentElement.querySelector(`:scope > .lg-btn-slot-${id}`) as HTMLElement | null;
        if (!slot) { slot = document.createElement('span'); slot.className = `lg-btn-slot-${id}`; slot.style.display = 'contents'; btn.parentElement.insertBefore(slot, btn); }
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
          <GlassButton size="sm" material="tinted" className="bg-zinc-900/85 text-white border border-white/15 !px-4 !h-9" onClick={() => { const l = [...(window.state.activePlaylist?.tracks || [])]; (l as any)._isPlaylist = true; window.playTrackList?.(l, 0); }}>
            <span className="inline-flex items-center gap-1.5 font-semibold"><Play size={13} /><span>{en ? 'Play' : 'Odtwórz'}</span></span>
          </GlassButton>
        );
      } else if (window.state?.view === 'library') {
        const fabMount = document.getElementById('lib-fab-mount');
        if (fabMount) {
          add('lib-fab', fabMount,
            <GlassButton aria-label={en ? 'New playlist' : 'Nowa playlista'} size="md" material="tinted" className="bg-zinc-900/85 text-white border border-white/25 shadow-2xl !h-12 !px-5 !rounded-full active:scale-90 transition-transform duration-150" onClick={() => (window as any).openPlaylistCreator?.()}>
              <span className="inline-flex items-center gap-2 font-bold text-[15px]"><Plus size={20} strokeWidth={2.5} /><span>{en ? 'New' : 'Nowa'}</span></span>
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
        const vp = document.getElementById('viewport');
        if (vp) {
          let inspSlot = document.getElementById('pm-ai-inspector-slot');
          if (!inspSlot) {
            inspSlot = document.createElement('div');
            inspSlot.id = 'pm-ai-inspector-slot';
            vp.appendChild(inspSlot);
          }
          add('ai-inspector', inspSlot, <AiInspectorPanel lang={lang} />);
        }
      }

      if (isOpen('ql-sheet')) {
        replaceBtn('ql-save', '#ql-save-btn',
          <GlassButton size="sm" material="tinted" className="bg-zinc-900/75 text-white !h-8 !px-3 text-xs" icon={<Bookmark size={13} />} onClick={() => (document.getElementById('ql-save-btn') as HTMLElement | null)?.click()}>{en ? 'Save' : 'Zapisz'}</GlassButton>
        );
        const activeQlBtn = document.querySelector('.ql-tab-btn.active')?.getAttribute('data-m');
        if (activeQlBtn && activeQlBtn !== qlMode) setQlMode(activeQlBtn);
        add('ql-tabs', '.ql-tab-pills',
          <GlassTabs aria-label={en ? 'Queue and Lyrics' : 'Kolejka i Tekst'} size="sm" value={activeQlBtn || qlMode} className="bg-zinc-900/75 text-white border border-white/15 touch-none [&_button]:!text-white/75" highlightClassName="!bg-white/20 !text-white" onValueChange={(m: string) => { setQlMode(m); (document.querySelector(`.ql-tab-btn[data-m="${m}"]`) as HTMLElement | null)?.click(); }} options={[{ value: 'queue', label: en ? 'Queue' : 'Kolejka' }, { value: 'lyrics', label: en ? 'Lyrics' : 'Tekst' }]} />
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

    const scheduleScan = (delay = 30) => { clearTimeout(scanTimer); scanTimer = setTimeout(scanPortals, delay); };
    const obs = new MutationObserver(() => {
      ['ql-sheet', 'an-sheet', 'artist-sheet', 'config-modal', 'logs-modal'].forEach(id => {
        const el = document.getElementById(id);
        if (el && !el.dataset.lgObs) {
          el.dataset.lgObs = '1';
          obs.observe(el, { attributes: true, attributeFilter: ['class'] });
        }
      });
      scheduleScan(50);
    });
    const vp = document.getElementById('viewport');
    if (vp) obs.observe(vp, { childList: true });
    obs.observe(document.body, { childList: true });
    window.addEventListener('pm-lang-changed', () => scheduleScan(10));

    scanPortals();
    return () => { clearTimeout(scanTimer); obs.disconnect(); };
  }, []);

  return (
    <>
      <HostErrorBoundary name="Welcome"><WelcomeScreenHost lang={lang} setLang={setLang} /></HostErrorBoundary>
      <HostErrorBoundary name="Analysis"><AnalysisSheetHost lang={lang} /></HostErrorBoundary>
      <HostErrorBoundary name="Games"><GamesHost lang={lang} /></HostErrorBoundary>
      <HostErrorBoundary name="AudioSync"><AudioSyncHost lang={lang} /></HostErrorBoundary>
      <HostErrorBoundary name="HomeMoods"><HomeMoodsHost lang={lang} /></HostErrorBoundary>
      <HostErrorBoundary name="BackHeader"><BackHeaderHost lang={lang} /></HostErrorBoundary>
      <HostErrorBoundary name="ProfileHeader"><ProfileHeaderHost lang={lang} setLang={setLang} /></HostErrorBoundary>
      <HostErrorBoundary name="LibTabs"><LibrarySubTabsHost lang={lang} /></HostErrorBoundary>
      <HostErrorBoundary name="PlCreator"><PlaylistCreatorHost lang={lang} /></HostErrorBoundary>
      {portals.map(p => createPortal(p.node, p.target, p.id))}
    </>
  );
}

function NowPlayingWrapper() {
  const [lang] = useAppLang();
  return (
    <HostErrorBoundary name="NowPlaying">
      <NowPlayingHost lang={lang} />
    </HostErrorBoundary>
  );
}

function boot() {
  const tabsMount = document.getElementById('lg-tabs-mount');
  if (tabsMount && !tabsMount.dataset.reactMounted) {
    tabsMount.dataset.reactMounted = '1';
    createRoot(tabsMount).render(<StandaloneMainTabs />);
  }

  const npModal = document.getElementById('np-modal');
  if (npModal && !document.getElementById('pm-np-react-root')) {
    Array.from(npModal.children).forEach((ch: any) => {
      if (!ch.classList?.contains('np-drag-pill')) ch.remove();
    });
    const npHost = document.createElement('div');
    npHost.id = 'pm-np-react-root';
    npHost.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;width:100%;';
    npModal.appendChild(npHost);
    createRoot(npHost).render(<NowPlayingWrapper />);
  }

  let host = document.getElementById('lg-react-shell-root');
  if (!host) { host = document.createElement('div'); host.id = 'lg-react-shell-root'; document.body.appendChild(host); }
  createRoot(host).render(<LiquidGlassShell />);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
