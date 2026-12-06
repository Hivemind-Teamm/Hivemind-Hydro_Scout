'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FiCheck, FiX } from 'react-icons/fi';
import { useStationNotifications, type JoinRequest, type StationNotification } from '@/lib/use-station-notifications';
import { responseDuration, stationNotificationCardKey } from '@/lib/station-notification-feed';
import { getUserProfile } from '@/lib/user-profile';
import UserProfileModal, { type ViewingUser } from './UserProfileModal';
import PillBadge from './PillBadge';
import { notificationStyle } from '@/lib/notification-style';
import NotificationCountBadge from './NotificationCountBadge';
import { accountLoginStatus } from '@/lib/account-login-status';
import { useAuth } from '@/lib/auth-context';
import { getStationControlStatus, resolveStationControlRequest } from '@/lib/station-control-session';
import { useIsMobile } from '@/lib/use-media-query';

function time(value?: { toDate?: () => Date } | null) {
  const date = value?.toDate?.();
  return date ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Manila' }).format(date) : 'Not recorded';
}
function elapsed(start?: { toDate?: () => Date } | null, end?: { toDate?: () => Date } | null, now = Date.now()) {
  const started = start?.toDate?.().getTime();
  const finished = end?.toDate?.().getTime() ?? now;
  if (!started || !Number.isFinite(finished) || finished < started) return 'Not recorded';
  const seconds = Math.floor((finished - started) / 1000);
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} hr ${Math.floor(seconds % 3600 / 60)} min`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;
}
function UnreadDot({ label }: { label: string }) {
  return <span role="img" aria-label={label} className="h-2 w-2 shrink-0 rounded-full bg-[#e0353b]" />;
}

/** A concise, consistently coloured source label for activity from many stations. */
function StationLabel({ name, id }: { name: string; id?: string | null }) {
  return <p className="text-[11px] font-extrabold text-[#0b5ea8] dark:text-[#60a5fa]">{name || id || 'N/A'}</p>;
}

function NotificationDialog({ title, category, categoryColor, children, onClose }: { title: string; category: string; categoryColor: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby="notification-detail-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    className="notification-details-dialog m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-2xl font-sans shadow-2xl backdrop:bg-black/70">
    <header className="notification-details-header flex items-start justify-between gap-4 px-5 py-4">
      <div className="min-w-0"><p className="inline-flex rounded-full bg-black/30 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-[0.16em] shadow-[0_2px_8px_rgba(0,0,0,0.25)]" style={{ color: categoryColor }}>{category}</p><h2 id="notification-detail-title" className="mt-1 text-sm font-extrabold leading-relaxed text-white">{title}</h2></div>
      <button type="button" onClick={onClose} aria-label="Close notification details" className="rounded-full border border-white/30 p-1.5 text-white transition hover:bg-white/15"><FiX /></button>
    </header>
    <div className="notification-details-content px-5 py-5">{children}</div>
  </dialog>;
}

export default function StationNotificationPanels({ stationName, activityOpen, membersOpen, closeActivity, closeMembers, reviewRequest, onViewFireLocation }: {
  stationName: string; activityOpen: boolean; membersOpen: boolean;
  closeActivity: () => void; closeMembers: () => void;
  reviewRequest: (request: JoinRequest, approved: boolean) => Promise<void>;
  onViewFireLocation: (lat: number, lng: number) => void;
}) {
  const { notifications, requests, error: notificationError, activityUnreadCount, isMemberUnread, readActivity, readMember, fullDetails, clearNotifications, notificationsCleared } = useStationNotifications();
  const { role, stationId, user, accountType } = useAuth();
  const isMobile = useIsMobile();
  const isGlobalAdmin = role === 'admin';
  const [profile, setProfile] = useState<ViewingUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [stationSearch, setStationSearch] = useState('');
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [resolvedStationRequests, setResolvedStationRequests] = useState<Record<string, 'approve' | 'reject'>>({});
  const [controllerRequestId, setControllerRequestId] = useState<string | null>(null);
  const [closeOverContent, setCloseOverContent] = useState(false);
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const panelTouchY = useRef<number | null>(null);
  // A pending confirmation never survives closing the panel.
  if (confirmingClear && !activityOpen) setConfirmingClear(false);
  useEffect(() => {
    if (!activityOpen && !membersOpen) setCloseOverContent(false);
  }, [activityOpen, membersOpen]);
  const selected = notifications.find(item => stationNotificationCardKey(item) === selectedKey);
  const visibleNotifications = useMemo(() => {
    const term = stationSearch.trim().toLowerCase();
    if (!isGlobalAdmin || !term) return notifications;
    return notifications.filter(item => `${item.stationName ?? ''} ${item.stationId ?? ''}`.toLowerCase().includes(term));
  }, [isGlobalAdmin, notifications, stationSearch]);
  // A notification can outlive the browser session it was addressed to. Only
  // the server can confirm that this browser still controls the station and
  // which request it may resolve; never show takeover controls from a stale
  // feed card alone.
  useEffect(() => {
    if (accountType !== 'station' || !user) { setControllerRequestId(null); return; }
    let disposed = false;
    const refresh = async () => {
      try {
        const status = await getStationControlStatus(await user.getIdToken(), user.uid);
        if (!disposed) setControllerRequestId(status.state === 'active' ? status.requestId : null);
      } catch {
        if (!disposed) setControllerRequestId(null);
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 2_000);
    window.addEventListener('hydroscout:station-session-request', refresh);
    return () => { disposed = true; window.clearInterval(timer); window.removeEventListener('hydroscout:station-session-request', refresh); };
  }, [accountType, user]);
  const hasActiveResponse = notifications.some(item => item.response?.status === 'active' || (item.responseGroup?.activeCount ?? 0) > 0);
  const hasActiveFire = notifications.some(item => item.type === 'fire-pinned');
  const opening = useRef(false);

  useEffect(() => {
    if ((!hasActiveResponse && !hasActiveFire) || (!activityOpen && !selectedKey)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasActiveResponse, hasActiveFire, activityOpen, selectedKey]);

  function openNotification(item: StationNotification) {
    setNow(Date.now());
    setSelectedKey(stationNotificationCardKey(item));
    if (!item.responseGroup) readActivity(item);
  }

  async function openProfile(uid: string, fallback: ViewingUser, markRead: () => void) {
    if (opening.current) return;
    opening.current = true;
    setSelectedKey(null);
    setLoading(true);
    setError(null);
    try {
      const result = await getUserProfile(uid);
      if (!result.data) { setError('This account no longer exists.'); return; }
      const data = result.data;
      const roles: Record<string, string> = { admin: 'Admin', head: 'Head', authorized: 'Authorized User', general: 'General User' };
      setProfile({ uid, name: data.displayName || fallback.name, role: roles[data.role] ?? fallback.role,
        accountType: data.accountType, station: data.station, status: data.stationMembershipStatus,
        lastLoginAt: accountLoginStatus(data.lastLoginAt).lastLoginAt });
      markRead();
    } catch (err) {
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'permission-denied') {
        // Use the identity already disclosed by the notification. Do not expose private admin fields.
        setProfile({ ...fallback, uid });
        markRead();
      } else { setError('Could not open the account. Please try again.'); }
    } finally { opening.current = false; setLoading(false); }
  }

  async function resolveStationRequest(item: StationNotification, action: 'approve' | 'reject') {
    if (!user || !item.sessionRequestId) return;
    setLoading(true);
    setError(null);
    try {
      await resolveStationControlRequest(await user.getIdToken(), user.uid, item.sessionRequestId, action);
      setResolvedStationRequests(current => ({ ...current, [item.sessionRequestId!]: action }));
      setControllerRequestId(null);
      readActivity(item);
      // The restricted station feed is server-polled. Refresh it immediately
      // so the resolved card loses its action buttons without waiting.
      window.dispatchEvent(new Event('hydroscout:station-session-request'));
    } catch (error) {
      // A request can be superseded between rendering and a click. Its card
      // will refresh to the unavailable state; do not add a global panel alert.
      console.warn('Station login request could not be resolved:', error);
    } finally { setLoading(false); }
  }

  const accountLink = (uid: string, name: string, role: string, markRead: () => void) => (
    <button disabled={loading} onClick={() => void openProfile(uid, { name, role }, markRead)}
      className="pointer-events-auto relative font-semibold text-[#e0353b] hover:underline focus-visible:outline-2 focus-visible:outline-red-500 disabled:opacity-50">{name}</button>
  );
  const panel = 'station-activity-panel pointer-events-auto absolute right-4 top-[calc(4.25rem+env(safe-area-inset-top,0px))] z-[4001] flex h-[70dvh] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl bg-white font-sans shadow-2xl dark:bg-neutral-900';
  const scrollActivityFromPanel = (delta: number) => {
    const panel = panelScrollRef.current;
    if (!panel || panel.scrollHeight <= panel.clientHeight) return false;
    panel.scrollTop += delta;
    return true;
  };
  const header = (title: string, subtitle: string) => (
    <header className={`pr-12 bg-[#e0353b] px-4 py-3 text-white ${isMobile ? 'station-panel-mobile-header' : ''}`}>
      <div>
        <h2 className="text-sm font-extrabold uppercase tracking-wide">{title}</h2>
        <p className="text-[10px] text-white/75">{isGlobalAdmin ? subtitle : `${stationName} · ${subtitle}`}</p>
      </div>
    </header>
  );
  return <>
    {(activityOpen || membersOpen) && <button type="button" aria-label="Close notifications"
      onClick={activityOpen ? closeActivity : closeMembers}
      className="pointer-events-auto absolute inset-0 z-[4000] bg-black/25" />}
    {(activityOpen || membersOpen) && <section aria-label={activityOpen ? 'Station activity' : 'Member approvals'} className={panel}
      onWheel={event => { if (isMobile && scrollActivityFromPanel(event.deltaY)) event.preventDefault(); }}
      onTouchStart={event => { if (isMobile) panelTouchY.current = event.touches[0]?.clientY ?? null; }}
      onTouchMove={event => { if (!isMobile) return; const currentY = event.touches[0]?.clientY; if (currentY === undefined || panelTouchY.current === null) return; const moved = scrollActivityFromPanel(panelTouchY.current - currentY); panelTouchY.current = currentY; if (moved) event.preventDefault(); }}
      onTouchEnd={() => { panelTouchY.current = null; }}>
      <button onClick={activityOpen ? closeActivity : closeMembers} aria-label={`Close ${(activityOpen ? 'station activity' : 'member approvals')}`} className={`absolute right-3 top-2 z-20 rounded p-2 transition-colors ${isMobile && closeOverContent ? 'bg-white/90 text-[#e0353b] shadow-sm hover:bg-white' : 'text-white/80 hover:bg-white/15 hover:text-white'}`}><FiX /></button>
      <div ref={isMobile ? panelScrollRef : undefined} onScroll={isMobile ? event => setCloseOverContent(event.currentTarget.scrollTop > 28) : undefined} className={isMobile ? 'station-panel-mobile-scroll scroll-fade h-full overflow-x-hidden overflow-y-auto overscroll-contain' : 'contents'}>
      <div className={isMobile ? undefined : 'shrink-0 bg-white dark:bg-neutral-900'}>
        {activityOpen ? header(isGlobalAdmin ? 'Station activity' : fullDetails ? 'Station activity' : 'Notifications', isGlobalAdmin ? 'All stations' : fullDetails ? 'Map, account and response updates' : 'Station operations and your updates') : header('Member approvals', 'Pending membership requests')}
        <p className="border-b border-neutral-100 px-4 py-2 text-[10px] text-neutral-400 dark:border-neutral-800">Open a notification to read it. In daily response groups, expand each entry to mark it read. Times are shown in PHT.</p>
        {activityOpen && notifications.length > 0 && <div className="flex min-h-10 items-center justify-end gap-2 border-b border-neutral-100 px-4 py-1.5 text-[11px] dark:border-neutral-800">
          {confirmingClear ? <>
            <p role="alert" className="mr-auto text-neutral-600 dark:text-neutral-300">Clear all {notifications.length} from this device only?</p>
            <button type="button" autoFocus onClick={() => setConfirmingClear(false)} className="rounded-md px-2.5 py-1 font-semibold text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800">Cancel</button>
            <button type="button" onClick={() => { clearNotifications(); setConfirmingClear(false); setSelectedKey(null); }} className="rounded-md bg-[#e0353b] px-2.5 py-1 font-semibold text-white hover:bg-[#c42d33]">Clear</button>
          </> : <button type="button" onClick={() => setConfirmingClear(true)} title="Hide these notifications on this device. Nothing is deleted." className="rounded-md px-2.5 py-1 font-semibold text-[#e0353b] hover:bg-red-50 dark:hover:bg-red-950/40">Clear all</button>}
        </div>}
        {activityOpen && isGlobalAdmin && <div className="border-b border-neutral-100 px-4 py-2.5 dark:border-neutral-800"><input type="search" value={stationSearch} onChange={event => setStationSearch(event.target.value)} aria-label="Filter station activity by station" placeholder="Search station ID or name" className="w-full rounded-lg border border-neutral-200 bg-transparent px-3 py-2 text-xs text-neutral-800 outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:text-neutral-100" /></div>}
      </div>
      <div ref={!isMobile ? panelScrollRef : undefined} className={isMobile ? undefined : 'scroll-fade min-h-0 flex-1 overflow-y-auto overscroll-contain'}>
      {(error || notificationError) && <p role="alert" className="px-4 py-2 text-xs text-red-600">{error || notificationError}</p>}
      {loading && <p role="status" className="px-4 py-2 text-xs text-neutral-500">Opening account…</p>}
      <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
        {activityOpen ? visibleNotifications.map(item => {
          const stationSessionRequest = item.type === 'station-session-request';
          if (stationSessionRequest) {
            const locallyResolved = item.sessionRequestId ? resolvedStationRequests[item.sessionRequestId] : undefined;
            const requestStatus = locallyResolved === 'approve' ? 'approved' : locallyResolved === 'reject' ? 'rejected' : item.sessionRequestStatus;
            const pending = requestStatus === 'pending';
            const activeRequest = pending && item.sessionRequestId === controllerRequestId;
            const expired = requestStatus === 'expired' || requestStatus === 'superseded' || (pending && !activeRequest);
            const canResolve = activeRequest && accountType === 'station' && !!user;
            return <article key={stationNotificationCardKey(item)} style={{ borderLeftColor: notificationStyle(item.type).color }} className="border-l-[3px] px-4 py-3">
              <button type="button" onClick={() => openNotification(item)} aria-label="Open station login request details" className="block w-full text-left">
                <div className="mb-1 flex items-center justify-between gap-3"><PillBadge dot={notificationStyle(item.type).color} color={notificationStyle(item.type).color} label="Station login request" /><NotificationCountBadge count={activityUnreadCount(item)} label="unread station login requests" /></div>
                <div className="mb-2"><StationLabel name={item.stationName || stationName} id={item.stationId || stationId} /></div>
                <p className="text-xs font-semibold leading-relaxed text-neutral-800 dark:text-neutral-100">{item.message}</p>
                <p className="mt-1 text-[10px] text-neutral-400 dark:text-neutral-500">{time(item.createdAt)}</p>
              </button>
              {canResolve && <div className="mt-3 flex gap-2">
                <button type="button" disabled={loading} onClick={() => void resolveStationRequest(item, 'reject')} className="rounded-full border border-neutral-300 px-3 py-1.5 text-[11px] font-bold text-neutral-700 hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-800">Cancel</button>
                <button type="button" disabled={loading} onClick={() => void resolveStationRequest(item, 'approve')} className="station-takeover-button rounded-full px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50">Allow Takeover</button>
              </div>}
              {expired && <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-[11px] font-semibold text-red-600 dark:bg-red-950/35 dark:text-red-300">This station login request is no longer available.</p>}
              {requestStatus === 'rejected' && <p className="mt-3 text-[11px] font-semibold text-neutral-500">Canceled</p>}
              {requestStatus === 'approved' && <p className="mt-3 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">Takeover approved</p>}
            </article>;
          }
          const assignment = item.type === 'personal-station-assigned';
          const response = item.response;
          const group = item.responseGroup;
          const active = response?.status === 'active' || (group?.activeCount ?? 0) > 0;
          const checking = item.type === 'hydrant-checking';
          const { color, label } = notificationStyle(response || group ? active ? 'response-started' : 'response-ended' : item.type);
          const read = () => readActivity(item);
          return <article key={stationNotificationCardKey(item)} style={{ borderLeftColor: color }} className={`relative border-l-[3px] px-4 py-3 transition-colors hover:bg-neutral-50 focus-within:bg-neutral-50 dark:hover:bg-neutral-800/50 dark:focus-within:bg-neutral-800/50 ${active ? 'response-notification-active' : ''}`}>
            <button type="button" onClick={() => openNotification(item)} aria-label={`${item.type === 'fire-pinned' || item.type === 'fire-cleared' ? 'Open fire incident details' : 'Open notification'}: ${item.message}`} aria-haspopup="dialog"
              className="absolute inset-0 h-full w-full cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-amber-500" />
            <div className="pointer-events-none relative">
            <div className="mb-1 flex items-center justify-between gap-3">
              <PillBadge dot={color} color={color} label={group ? 'Response activity' : label} />
              <NotificationCountBadge count={activityUnreadCount(item)} label="unread activity updates" />
            </div>
            <div className="mb-2">
              <StationLabel name={item.stationName || response?.stationName || item.stationId || response?.stationId || (isGlobalAdmin ? 'N/A' : stationName)} id={item.stationId || response?.stationId || stationId} />
            </div>
            {group && <div className="mt-2 space-y-1 text-[10px] leading-relaxed text-neutral-500 dark:text-neutral-400">
              <p>{group.day} · {group.entries.length} {group.entries.length === 1 ? 'response' : 'responses'} · {group.activeCount} active · {group.entries.length - group.activeCount} ended</p>
              <p className="font-semibold">Open to view {item.limited ? 'response summaries' : 'personnel details'}</p>
            </div>}
            <div className="text-xs font-semibold leading-relaxed text-neutral-800 dark:text-neutral-100">
              {assignment && item.uid && item.targetUid ? <>
                {accountLink(item.uid, item.displayName || item.adminEmail || 'Admin', 'Admin', read)}
                {' assigned '}
                {accountLink(item.targetUid, item.targetName || 'Member', 'Member', read)}
                {' to '}{stationName}.
              </> : item.message}
            </div>
            {response && <dl className="mt-2 space-y-1 text-[10px] leading-relaxed text-neutral-500 dark:text-neutral-400">
              <div><dt className="inline font-semibold">Started: </dt><dd className="inline">{time(response.startedAt)}</dd></div>
              <div><dt className="inline font-semibold">Ended: </dt><dd className="inline">{active ? 'Response ongoing' : time(response.endedAt)}</dd></div>
              <div><dt className="inline font-semibold">Duration: </dt><dd className="inline">{responseDuration(response, now)}</dd></div>
              {response.endReason === 'station-head' && <div className="font-semibold text-amber-700 dark:text-amber-400">Closed by station management</div>}
            </dl>}
            {checking && <dl className="mt-2 space-y-1 text-[10px] leading-relaxed text-neutral-500 dark:text-neutral-400">
              <div><dt className="inline font-semibold">Session: </dt><dd className="inline">{item.checkingName || 'Hydrant checking'}</dd></div>
              <div><dt className="inline font-semibold">Status: </dt><dd className="inline">{item.checkingStatus === 'completed' ? 'Completed' : 'In progress'}</dd></div>
              <div><dt className="inline font-semibold">Coverage: </dt><dd className="inline">{item.checkedCount ?? 0} / {item.targetHydrantCount ?? 0} recorded</dd></div>
              <div><dt className="inline font-semibold">Started: </dt><dd className="inline">{time(item.startedAt ?? item.createdAt)}</dd></div>
            </dl>}
            <p className="mt-1 text-[10px] text-neutral-400 dark:text-neutral-500">
              {!assignment && item.uid && <>{accountLink(item.uid, item.displayName || 'View account', 'Member', read)}{' · '}</>}
              {time(item.createdAt)}
            </p>
            </div>
          </article>;
        }) : requests.map(request => <article key={request.id} style={{ borderLeftColor: notificationStyle('membership-pending').color }} className="relative border-l-[3px] px-4 py-3 transition-colors hover:bg-neutral-50 dark:hover:bg-neutral-800/50">
          <button type="button" disabled={loading}
            onClick={() => void openProfile(request.uid, { name: request.displayName, role: 'General User' }, () => readMember(request))}
            aria-label={`Open membership request from ${request.displayName}`} aria-haspopup="dialog"
            className="absolute inset-0 h-full w-full cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-amber-500" />
          <div className="pointer-events-none relative">
          <div className="mb-1 flex items-center justify-between gap-3">
            <PillBadge dot={notificationStyle('membership-pending').color} color={notificationStyle('membership-pending').color} label="Membership request" />
            {isMemberUnread(request) && <UnreadDot label="Unread member request" />}
          </div>
          <div className="mb-2"><StationLabel name={stationName === 'All stations' ? request.stationId || 'N/A' : stationName} id={request.stationId || stationId} /></div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 text-xs">
              {accountLink(request.uid, request.displayName, 'General User', () => readMember(request))}
              <p className="mt-0.5 truncate text-[11px] text-neutral-500">{request.email}</p>
              <p className="mt-1 text-[10px] text-neutral-400">{time(request.createdAt)}</p>
            </div>
            <div className="pointer-events-auto relative flex shrink-0 gap-1">
              <button onClick={() => void reviewRequest(request, true)} aria-label={`Approve ${request.displayName} and assign station`} title="Approve and assign station" className="rounded bg-green-600 p-2 text-white"><FiCheck /></button>
              <button onClick={() => void reviewRequest(request, false)} aria-label={`Reject ${request.displayName}`} title="Reject" className="rounded bg-red-600 p-2 text-white"><FiX /></button>
            </div>
          </div>
          </div>
        </article>)}
        {(activityOpen ? !visibleNotifications.length : !requests.length) && <p className="px-4 py-8 text-center text-xs text-neutral-400">{activityOpen ? (isGlobalAdmin && stationSearch ? 'No activity matches that station.' : notificationsCleared ? 'All caught up. New activity will appear here.' : 'No station activity yet.') : 'No pending member requests.'}</p>}
      </div>
      </div>
      </div>
    </section>}
    {selected && <NotificationDialog category={notificationStyle(selected.response || selected.responseGroup ? (selected.response?.status === 'active' || (selected.responseGroup?.activeCount ?? 0) > 0 ? 'response-started' : 'response-ended') : selected.type).label} categoryColor={notificationStyle(selected.response || selected.responseGroup ? (selected.response?.status === 'active' || (selected.responseGroup?.activeCount ?? 0) > 0 ? 'response-started' : 'response-ended') : selected.type).color} title={selected.type === 'personal-station-assigned' && selected.uid && selected.targetUid
      ? `${selected.displayName || selected.adminEmail || 'Admin'} assigned ${selected.targetName || 'Member'} to ${stationName}.`
      : selected.message} onClose={() => setSelectedKey(null)}>
      {selected.responseGroup && <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 text-xs">
          <div className="space-y-2"><StationLabel name={selected.stationName || selected.stationId || (isGlobalAdmin ? 'N/A' : stationName)} id={selected.stationId || stationId} /><p className="font-semibold">{selected.responseGroup.day} (PHT)</p></div>
          <NotificationCountBadge count={activityUnreadCount(selected)} label="unread response updates" />
        </div>
        <p className="text-[11px] text-neutral-500">Expand an entry to view its details and mark that update as read.</p>
        {selected.responseGroup.entries.map(entry => {
          const response = entry.response!;
          const active = response.status === 'active';
          return <details key={stationNotificationCardKey(entry)}
            onToggle={event => { if (event.currentTarget.open) readActivity(entry); }}
            className={`rounded-xl border border-neutral-200 p-3 dark:border-neutral-700 ${active ? 'response-notification-active' : ''}`}>
            <summary className="cursor-pointer text-xs font-semibold">
              <span className="inline-flex w-[calc(100%-1rem)] items-center justify-between gap-2 align-middle">
                <span>{entry.limited ? response.stationName || entry.stationName || selected.stationName || stationName : entry.displayName || response.displayName || 'Responder'}
                  <span className="mt-0.5 block text-[10px] font-normal text-neutral-500">{active ? 'Responding' : 'Response ended'} · {time(response.startedAt)}</span>
                </span>
                <NotificationCountBadge count={activityUnreadCount(entry)} label="unread response updates" />
              </span>
            </summary>
            <dl className="mt-3 space-y-2 border-t border-neutral-100 pt-3 text-xs dark:border-neutral-800">
              {!entry.limited && entry.uid && <div><dt className="text-neutral-400">Personnel</dt><dd>{accountLink(entry.uid, entry.displayName || 'View account', 'Member', () => readActivity(entry))}</dd></div>}
              <div><dt className="text-neutral-400">Status</dt><dd>{active ? 'Responding' : 'Ended'}</dd></div>
              <div><dt className="text-neutral-400">Started</dt><dd>{time(response.startedAt)}</dd></div>
              <div><dt className="text-neutral-400">Ended</dt><dd>{active ? 'Response ongoing' : time(response.endedAt)}</dd></div>
              <div><dt className="text-neutral-400">Duration</dt><dd>{responseDuration(response, now)}</dd></div>
              {typeof response.incidentLat === 'number' && typeof response.incidentLng === 'number' && <>
                <div><dt className="text-neutral-400">Fire incident latitude</dt><dd>{response.incidentLat.toFixed(6)}</dd></div>
                <div><dt className="text-neutral-400">Fire incident longitude</dt><dd>{response.incidentLng.toFixed(6)}</dd></div>
                <div><button type="button" className="font-semibold text-[#e0353b] hover:underline" onClick={() => {
                  readActivity(entry); setSelectedKey(null); closeActivity(); onViewFireLocation(response.incidentLat!, response.incidentLng!);
                }}>View in map</button></div>
              </>}
              {response.endReason === 'incident-cleared' && <div>Ended automatically when the fire incident was cleared.</div>}
              {!entry.limited && <>
                <div><dt className="text-neutral-400">Last location report</dt><dd>{time(response.lastLocationAt)}</dd></div>
                {response.endedByName && <div><dt className="text-neutral-400">Ended by</dt><dd>{response.endedByUid ? accountLink(response.endedByUid, response.endedByName, 'Member', () => readActivity(entry)) : response.endedByName}</dd></div>}
                {response.endReason === 'station-head' && <div className="text-amber-600">Closed by station management</div>}
              </>}
              <div><dt className="text-neutral-400">Latest update</dt><dd>{time(entry.createdAt)}</dd></div>
            </dl>
          </details>;
        })}
      </div>}
      {selected.hydrantId && <p className="mb-2 text-xs font-semibold">Hydrant: {selected.hydrantId}</p>}
      {selected.type !== 'fire-pinned' && selected.type !== 'fire-cleared' && typeof selected.lat === 'number' && typeof selected.lng === 'number' && <p className="mb-2 text-xs">Location: {selected.lat.toFixed(6)}, {selected.lng.toFixed(6)}</p>}
      <p className="mb-3 text-[10px] uppercase tracking-wide text-neutral-400">Notification details · Philippine time (PHT)</p>
      {(selected.type === 'fire-pinned' || selected.type === 'fire-cleared') && <dl className="space-y-3 text-xs">
        <div><dt className="text-neutral-400">Station</dt><dd className="mt-1"><StationLabel name={selected.stationName || selected.stationId || (isGlobalAdmin ? 'N/A' : stationName)} id={selected.stationId || stationId} /></dd></div>
        <div><dt className="text-neutral-400">Incident status</dt><dd className="mt-1 font-semibold">{selected.type === 'fire-cleared' ? 'Cleared' : 'Active'}</dd></div>
        <div><dt className="text-neutral-400">Pinned</dt><dd className="mt-1">{time(selected.type === 'fire-cleared' ? selected.startedAt : selected.createdAt)}</dd></div>
        {selected.type === 'fire-cleared' && <div><dt className="text-neutral-400">Cleared</dt><dd className="mt-1">{time(selected.createdAt)}</dd></div>}
        <div><dt className="text-neutral-400">Active duration</dt><dd className="mt-1">{elapsed(selected.type === 'fire-cleared' ? selected.startedAt : selected.createdAt, selected.type === 'fire-cleared' ? selected.createdAt : null, now)}</dd></div>
        {typeof selected.lat === 'number' && typeof selected.lng === 'number' && <>
          <div><dt className="text-neutral-400">Latitude</dt><dd className="mt-1">{selected.lat.toFixed(6)}</dd></div>
          <div><dt className="text-neutral-400">Longitude</dt><dd className="mt-1">{selected.lng.toFixed(6)}</dd></div>
          <div><button type="button" className="font-semibold text-[#e0353b] hover:underline" onClick={() => {
            readActivity(selected); setSelectedKey(null); closeActivity(); onViewFireLocation(selected.lat!, selected.lng!);
          }}>View in map</button></div>
        </>}
        {!selected.limited && selected.uid && <div><dt className="text-neutral-400">Updated by</dt><dd className="mt-1">{accountLink(selected.uid, selected.displayName || 'View account', 'Member', () => readActivity(selected))}</dd></div>}
      </dl>}
      {selected.type === 'station-session-request' && <dl className="space-y-3 text-xs">
        <div><dt className="text-neutral-400">Station</dt><dd className="mt-1"><StationLabel name={selected.stationName || selected.stationId || stationName} id={selected.stationId || stationId} /></dd></div>
        <div><dt className="text-neutral-400">Request status</dt><dd className="mt-1 font-semibold">{selected.sessionRequestStatus === 'approved' ? 'Takeover approved' : selected.sessionRequestStatus === 'rejected' ? 'Canceled' : selected.sessionRequestStatus === 'pending' ? 'Awaiting a decision from the active station session' : 'No longer available'}</dd></div>
        <div><dt className="text-neutral-400">What this does</dt><dd className="mt-1">Approving signs out the current station session and lets the requesting device continue.</dd></div>
        <div><dt className="text-neutral-400">Request date and time</dt><dd className="mt-1">{time(selected.createdAt)}</dd></div>
      </dl>}
      {!selected.responseGroup && selected.type !== 'fire-pinned' && selected.type !== 'fire-cleared' && selected.type !== 'station-session-request' && <dl className="space-y-3 text-xs">
        <div><dd><StationLabel name={selected.stationName || selected.response?.stationName || selected.stationId || selected.response?.stationId || (isGlobalAdmin ? 'N/A' : stationName)} id={selected.stationId || selected.response?.stationId || stationId} /></dd></div>
        {selected.response ? <>
          {!selected.limited && <div><dt className="text-neutral-400">Responder</dt><dd className="mt-1">{selected.uid ? accountLink(selected.uid, selected.displayName || 'Responder', 'Member', () => readActivity(selected)) : selected.displayName}</dd></div>}
          <div><dt className="text-neutral-400">Status</dt><dd className="mt-1 font-semibold">{selected.response.status === 'active' ? 'Responding' : 'Ended'}</dd></div>
          <div><dt className="text-neutral-400">Started</dt><dd className="mt-1">{time(selected.response.startedAt)}</dd></div>
          <div><dt className="text-neutral-400">Ended</dt><dd className="mt-1">{selected.response.status === 'active' ? 'Response ongoing' : time(selected.response.endedAt)}</dd></div>
          <div><dt className="text-neutral-400">Duration</dt><dd className="mt-1">{responseDuration(selected.response, now)}</dd></div>
          {!selected.limited && <div><dt className="text-neutral-400">Last location report</dt><dd className="mt-1">{time(selected.response.lastLocationAt)}</dd></div>}
          {selected.response.endedByName && <div><dt className="text-neutral-400">Ended by</dt><dd className="mt-1">{selected.response.endedByUid ? accountLink(selected.response.endedByUid, selected.response.endedByName, 'Member', () => readActivity(selected)) : selected.response.endedByName}{selected.response.endReason === 'station-head' ? ' · Station management' : ''}</dd></div>}
          {!selected.limited && <div><dt className="text-neutral-400">Response ID</dt><dd className="mt-1 break-all font-mono text-[10px]">{selected.responseId}</dd></div>}
        </> : selected.type === 'hydrant-checking' ? <>
          <div><dt className="text-neutral-400">Session</dt><dd className="mt-1 font-semibold">{selected.checkingName || 'Hydrant checking'}</dd></div>
          <div><dt className="text-neutral-400">Status</dt><dd className="mt-1 font-semibold">{selected.checkingStatus === 'completed' ? 'Completed' : 'In progress'}</dd></div>
          <div><dt className="text-neutral-400">Coverage</dt><dd className="mt-1">{selected.checkedCount ?? 0} of {selected.targetHydrantCount ?? 0} hydrants recorded</dd></div>
          <div><dt className="text-neutral-400">Pending</dt><dd className="mt-1">{selected.pendingCount ?? 0}</dd></div>
          <div><dt className="text-neutral-400">Needs follow-up</dt><dd className="mt-1">{selected.followUpCount ?? 0}</dd></div>
          <div><dt className="text-neutral-400">Started</dt><dd className="mt-1">{time(selected.startedAt ?? selected.createdAt)}</dd></div>
          {selected.checkingStatus === 'completed' && <div><dt className="text-neutral-400">Completed</dt><dd className="mt-1">{time(selected.endedAt)}</dd></div>}
        </> : <>
          {selected.uid && <div><dt className="text-neutral-400">{selected.type === 'personal-station-assigned' ? 'Admin' : 'Account'}</dt><dd className="mt-1">{accountLink(selected.uid, selected.displayName || selected.adminEmail || 'View account', selected.type === 'personal-station-assigned' ? 'Admin' : 'Member', () => readActivity(selected))}</dd></div>}
          {selected.targetUid && <div><dt className="text-neutral-400">Edited account</dt><dd className="mt-1">{accountLink(selected.targetUid, selected.targetName || 'View account', 'Member', () => readActivity(selected))}</dd></div>}
        </>}
        <div><dt className="text-neutral-400">Notification date and time</dt><dd className="mt-1">{time(selected.createdAt)}</dd></div>
      </dl>}
    </NotificationDialog>}
    {fullDetails && profile && <UserProfileModal user={profile} onClose={() => setProfile(null)} />}
  </>;
}
