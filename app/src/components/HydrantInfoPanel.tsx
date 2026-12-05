'use client';

import { useAuth } from '@/lib/auth-context';
import { useIsMobile, useIsMobileLandscape } from '@/lib/use-media-query';
import { useRef, useState, useEffect, useCallback } from 'react';
import { type Hydrant, STATUS_META } from '../data/hydrants';
import { proxiedPhotoUrl } from '@/lib/photo-url';
import { FiX } from 'react-icons/fi';
import type { HydrantCheck, HydrantCheckingSession, HydrantCheckStatus } from '@/lib/hydrant-checking';

interface HydrantInfoPanelProps {
  hydrant: Hydrant;
  onClose: () => void;
  onOpenFullDetails: () => void;
  onEdit: () => void;
  onReport: () => void;
  onFlyTo: (lat: number, lng: number) => void;
  onRoute: () => void;
  onRouteDismiss: () => void;
  isOtw: boolean;
  /** True while the route is toggled on but the directions are still loading. */
  routeCalculating?: boolean;
  /** Direct GPS distance from the signed-in user to this hydrant. */
  straightLineDistanceM?: number | null;
  /** Driving route distance when routing to this hydrant is active. */
  roadDistanceM?: number | null;
  /** Forwarded to the inner scrollable div — used by the map scroll-mode gesture. */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  checkingSession?: HydrantCheckingSession | null;
  check?: HydrantCheck | null;
  onRecordCheck?: (status: HydrantCheckStatus) => Promise<void>;
}

const PRESSURE_COLOR: Record<string, string> = {
  Strong:   '#2fbf4f',
  Moderate: '#f5a623',
  Low:      '#e05c2a',
  None:     '#9aa0a6',
};

export default function HydrantInfoPanel({
  hydrant, onClose, onOpenFullDetails, onEdit, onReport,
  onFlyTo, onRoute, onRouteDismiss, isOtw, routeCalculating = false, straightLineDistanceM = null, roadDistanceM = null, scrollRef, checkingSession = null, check = null, onRecordCheck,
}: HydrantInfoPanelProps) {
  const { role, accountType, aorBarangays } = useAuth();
  const isMobile = useIsMobile();
  const isMobileLandscape = useIsMobileLandscape();
  const meta = STATUS_META[hydrant.status];
  // Editing and reporting are limited to the station's Area of Responsibility.
  const inAor     = role === 'admin' || ((accountType === 'station' || role === 'authorized' || role === 'head') && aorBarangays.includes(hydrant.barangay));
  // Authorized members edit operational status only (see EditStatusPanel).
  const editRole  = accountType === 'station' || role === 'authorized' || role === 'head' || role === 'admin';
  const reportRole = editRole;
  const canEdit   = editRole && inAor;
  const canReport = reportRole && inAor;
  const outsideAor = (editRole || reportRole) && !inAor;
  // General users (and guests) are view-only — no routing.
  const canRoute  = role === 'authorized' || role === 'head' || role === 'admin';
  const canCheck = !!checkingSession && checkingSession.status === 'active' && canEdit && !!onRecordCheck;
  const [checkSaving, setCheckSaving] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(false);

  async function recordCheck(status: HydrantCheckStatus) {
    if (!onRecordCheck) return;
    setCheckSaving(true); setCheckError(null);
    try { await onRecordCheck(status); }
    catch { setCheckError('Could not save the checking result.'); }
    finally { setCheckSaving(false); }
  }

  // Touch device (phone / tablet) = primary pointer is coarse (finger).
  // Desktop with a mouse = primary pointer is fine.
  // This is the right signal for "needs inner scroll" — screen width is unreliable
  // because iPads can be 1024 px+ wide yet still need touch-friendly scrolling.
  const [isTouchDevice, setIsTouchDevice] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(pointer: coarse)').matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)');
    const h = (e: MediaQueryListEvent) => setIsTouchDevice(e.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);

  // Touch devices (mobile + tablet) get inner scroll; desktop mouse does not
  const hasInnerScroll = isTouchDevice;
  // Expanded supporting details must never push primary actions below the panel.
  // Desktop normally resizes instead of scrolling, but scrolls for this expanded view.
  const contentScrollable = hasInnerScroll || showMore;

  const panelRef  = useRef<HTMLDivElement>(null);
  const photoRef  = useRef<HTMLImageElement>(null);
  const infoRef   = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState<number | null>(null);
  const dragStartY  = useRef(0);
  const dragStartH  = useRef(0);

  // Reset everything when a new hydrant is selected
  useEffect(() => {
    // Deliberately resync local panel UI state to the newly selected hydrant.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPanelHeight(null);
    setShowMore(false);
  }, [hydrant.id]);

  // Touch devices (mobile + tablet): scroll past the photo so info shows first.
  // User swipes up to reveal the full photo above.
  useEffect(() => {
    if (!scrollRef?.current || !isTouchDevice || hydrant.photos.length === 0) return;
    requestAnimationFrame(() => {
      if (!scrollRef?.current) return;
      scrollRef.current.scrollTop = photoRef.current?.offsetHeight ?? 0;
    });
  }, [hydrant.id, scrollRef, isTouchDevice]);

  const onDragHandlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    // Buttons retain their normal tap behaviour. Every other part of the
    // header and the grip begins resizing immediately on first contact.
    if ((e.target as HTMLElement).closest('button, a, input, textarea, select')) return;
    e.preventDefault();
    const el = e.currentTarget;
    const pid = e.pointerId;
    el.setPointerCapture(pid);
    dragStartY.current = e.clientY;
    dragStartH.current = panelRef.current?.offsetHeight ?? 0;

    const headerH = (panelRef.current?.children[1] as HTMLElement | undefined)?.offsetHeight ?? 60;
    const MAX_H = Math.floor(window.innerHeight * (isMobileLandscape ? 0.9 : 0.72));
    // A touch sheet scrolls internally, so it must not use the full details
    // content as its minimum height. On a short landscape screen that can be
    // taller than the maximum and would leave the drag with no valid range.
    const contentMinimum = isTouchDevice ? 96 : (infoRef.current?.offsetHeight ?? 200);
    const MIN_H = Math.min(MAX_H - 24, 20 + headerH + contentMinimum);

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      const delta = ev.clientY - dragStartY.current; // positive = drag down = shrink
      setPanelHeight(Math.min(MAX_H, Math.max(MIN_H, dragStartH.current - delta)));
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      // Scale mode intentionally stays ON — user double-taps again to turn it off
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  }, [isMobileLandscape, isTouchDevice]);


  return (
    <div
      ref={panelRef}
      className={
        isMobile
          ? 'anim-slide-up pointer-events-auto absolute inset-x-0 bottom-0 z-[2000] flex flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl dark:bg-neutral-800'
          : 'anim-slide-up pointer-events-auto absolute bottom-6 left-4 z-[2000] flex flex-col overflow-hidden rounded-xl bg-white shadow-2xl dark:bg-neutral-800'
      }
      style={{
        width:     isMobile ? '100%' : 'clamp(13rem, 22vw, 17rem)',
        maxHeight: isMobile ? (isMobileLandscape ? '90dvh' : '72dvh') : 'calc(100dvh - 16rem)',
        ...(panelHeight !== null ? { height: panelHeight } : {}),
      }}
    >
      {/* ── Drag handle ──
          Touch: double-tap (within 1 s) to activate scale mode (stays red).
                 Double-tap again to deactivate.
                 While active, any single drag resizes the panel.
          Mouse: drag activates resize immediately, no double-tap needed.
      */}
      <div
        onPointerDown={onDragHandlePointerDown}
        style={{ touchAction: 'none' }}
        className="shrink-0 flex h-5 items-center justify-center select-none cursor-s-resize bg-neutral-50 dark:bg-neutral-800"
        title="Press and drag to resize"
      >
        <span className="h-1 w-10 rounded-full bg-neutral-300 dark:bg-neutral-600" />
      </div>

      {/* ── Header ── */}
      <div onPointerDown={onDragHandlePointerDown} style={{ touchAction: 'none' }} className="flex shrink-0 cursor-s-resize select-none items-start justify-between bg-neutral-50 px-5 pb-4 dark:bg-neutral-700">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500">{hydrant.id}</p>
          <button
            onClick={() => onFlyTo(hydrant.lat, hydrant.lng)}
            className="flex items-center gap-1 text-left text-base font-bold text-neutral-800 dark:text-neutral-100 hover:underline"
            title="Zoom to hydrant"
          >
            <LocateIcon />
            {hydrant.name}
          </button>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="ml-2 mt-0.5 flex h-8 w-8 items-center justify-center rounded-full text-neutral-400 hover:bg-neutral-200 hover:text-neutral-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
        >
          <FiX className="h-4 w-4" strokeWidth={2.5} />
        </button>
      </div>

      {/*
        ── Scrollable content (tablet + mobile only) ──
        DOM order: photo first (top), info section below.
        On tablet the effect above sets scrollTop = photo height so info
        is visible first; swiping UP reveals the photo.
        overscroll-contain prevents rubber-band past the last element.
        Desktop uses overflow-hidden (no inner scroll — resize instead).
      */}
      <div
        ref={scrollRef as React.RefObject<HTMLDivElement>}
        className={`flex-1 min-h-0 ${contentScrollable ? 'overflow-y-auto overscroll-contain' : 'overflow-hidden'}`}
      >
        {hydrant.photos.length > 0 && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={photoRef}
            src={proxiedPhotoUrl(hydrant.photos[0], 1024)}
            alt={`${hydrant.name} field photo`}
            decoding="async"
            className="aspect-square w-full object-cover"
          />
        )}

        {/* Info section — MIN_H anchors to this so it's always visible */}
        <div ref={infoRef} className="px-5 pt-4 pb-3">
          <div className="mb-3 flex flex-col divide-y divide-neutral-100 dark:divide-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700">
            <div className="flex items-center justify-between px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">Status</p>
              <p className="text-xs font-bold" style={{ color: meta.color }}>{meta.legendLabel}</p>
            </div>
            <div className="flex items-center justify-between px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">Pressure</p>
              <p className="text-xs font-bold" style={{ color: PRESSURE_COLOR[hydrant.pressure] ?? '#555' }}>{hydrant.pressure}</p>
            </div>
            {straightLineDistanceM !== null && (
              <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                <p className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">Distance</p>
                <p className="text-right text-xs font-bold text-neutral-700 dark:text-neutral-200">
                  {formatDistance(straightLineDistanceM)} straight-line
                  {roadDistanceM !== null ? <span className="text-[#e0353b]"> · {formatDistance(roadDistanceM)} by road</span> : isOtw && routeCalculating ? <span className="font-medium text-neutral-400"> · calculating road route…</span> : null}
                </p>
              </div>
            )}
          </div>

          <button
            type="button"
            aria-expanded={showMore}
            onClick={() => setShowMore(value => !value)}
            className="mb-3 flex w-full items-center justify-between rounded-lg border border-neutral-200 px-3 py-2 text-left text-xs font-bold text-neutral-600 transition-colors hover:bg-neutral-50 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-700"
          >
            {showMore ? 'Hide details' : 'Show more'}
            <span aria-hidden="true" className="text-base leading-none">{showMore ? '−' : '+'}</span>
          </button>

          {showMore && (
            <div className="mb-3 overflow-hidden rounded-lg border border-neutral-100 bg-white text-xs dark:border-neutral-600 dark:bg-neutral-800">
              <DetailRow label="Key" value={hydrant.key} />
              <DetailRow label="Address" value={hydrant.address} />
              <DetailRow label="Landmark" value={hydrant.landmark} />
              <DetailRow label="Last verified" value={verificationAge(hydrant.inspectionDate)} />
            </div>
          )}

          {checkingSession && (
            <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/20">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-200">Hydrant checking · {checkingSession.name}</p>
              <p className="mt-1 text-xs font-bold text-neutral-800 dark:text-neutral-100">{check ? ({ checked: 'Checked', 'follow-up': 'Needs follow-up', skipped: 'Skipped' }[check.status]) : 'Not checked in this session'}</p>
              {canCheck && <div className="mt-2 flex flex-wrap gap-1.5">
                <button disabled={checkSaving} onClick={() => recordCheck('checked')} className="rounded-md bg-[#2fbf4f] px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-60">Checked</button>
                <button disabled={checkSaving} onClick={() => recordCheck('follow-up')} className="rounded-md bg-[#f59e0b] px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-60">Follow-up</button>
                <button disabled={checkSaving} onClick={() => recordCheck('skipped')} className="rounded-md bg-neutral-500 px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-60">Skipped</button>
              </div>}
              {checkError && <p role="alert" className="mt-2 text-[10px] text-red-600">{checkError}</p>}
            </div>
          )}

          {(canRoute || canEdit || canReport) && (
          <div className="flex items-center gap-2">
            {canRoute && (
            <button
              onClick={() => { if (isOtw) { onRouteDismiss(); } else { onRoute(); } }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold text-white transition-colors ${isOtw ? 'bg-red-700 hover:bg-red-800 active:bg-red-900' : 'bg-[#e0353b] hover:bg-[#c42d32] active:bg-[#9e2428]'}`}
            >
              <RouteIcon />
              {isOtw ? 'Routing…' : 'Route'}
            </button>
            )}
            {canEdit && (
              <button
                title="Edit hydrant"
                onClick={onEdit}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <EditIcon />
              </button>
            )}
            {canReport && (
              <button
                title="Report issue"
                onClick={onReport}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 dark:border-neutral-700 text-[#f5a623] hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                <WarnIcon />
              </button>
            )}
          </div>
          )}

          {outsideAor && (
            <p className="mt-2 rounded-lg bg-neutral-100 px-3 py-2 text-[11px] text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
              {hydrant.barangay && hydrant.barangay !== 'Unassigned'
                ? `Barangay ${hydrant.barangay} is outside your station's area of responsibility. You can view its full details, but editing and reports are disabled.`
                : 'This hydrant has no barangay assigned yet, so only an admin can edit it.'}
            </p>
          )}

          {routeCalculating && (
            <div className="mt-2 flex items-center justify-center gap-1.5 text-[11px] font-semibold text-[#e0353b]">
              <span className="h-3 w-3 rounded-full border-2 border-[#e0353b]/30 border-t-[#e0353b] anim-spin" />
              Calculating route…
            </div>
          )}

          <button
            className="mt-2 w-full text-center text-xs text-[#e0353b] hover:underline"
            onClick={onOpenFullDetails}
          >
            Open full details →
          </button>
        </div>
      </div>
    </div>
  );
}

function formatDistance(meters: number) {
  return meters >= 1000 ? (meters / 1000).toFixed(meters >= 10_000 ? 0 : 1) + ' km' : Math.round(meters) + ' m';
}

function verificationAge(value: string) {
  const verified = new Date(value + 'T00:00:00');
  if (!value || Number.isNaN(verified.getTime())) return 'No verification date recorded';
  const days = Math.max(0, Math.floor((Date.now() - verified.getTime()) / 86_400_000));
  if (days === 0) return 'Verified today';
  if (days === 1) return 'Verified 1 day ago';
  return 'Verified ' + days + ' days ago';
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-neutral-100 px-3 py-2.5 last:border-b-0 dark:border-neutral-700">
      <p className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">{label}</p>
      <p className="text-right text-xs font-semibold text-neutral-700 dark:text-neutral-200">{value || '—'}</p>
    </div>
  );
}

/* ---- inline icons ---- */
const s = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

function RouteIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" {...s}>
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" {...s}>
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
    </svg>
  );
}

function WarnIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" {...s}>
      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

function LocateIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" {...s}>
      <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z" />
    </svg>
  );
}
