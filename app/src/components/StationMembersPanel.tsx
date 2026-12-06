'use client';

import { useEffect, useRef, useState } from 'react';
import { collection, onSnapshot, query, Timestamp, where } from 'firebase/firestore';
import { FiX } from 'react-icons/fi';
import { db } from '@/lib/firebase';
import { useAuth } from '@/lib/auth-context';
import { stationMemberFromProfile, searchStationMembers, type StationMember } from '@/lib/station-members';
import { accountIsPresent, PRESENCE_EXPIRY_MS, type PresenceRecord } from '@/lib/account-presence-state';
import { lastLoggedInLabel } from '@/lib/account-login-status';
import { useLoginClock } from '@/lib/use-login-clock';
import { useIsMobile } from '@/lib/use-media-query';
import UserProfileModal, { type ViewingUser } from './UserProfileModal';
import { CrewAssignmentsPanel } from './CrewAssignments';

export default function StationMembersPanel({ stationId, stationName, respondingUids, responsesReady, onClose, allStations = false }: {
  stationId?: string | null; stationName?: string; respondingUids: Set<string>; responsesReady: boolean; onClose: () => void; allStations?: boolean;
}) {
  const { user, role, accountType } = useAuth();
  const isGlobalAdmin = role === 'admin' && allStations;
  const canManageCrews = accountType === 'station' && !!stationId;
  const allowed = !!user && (isGlobalAdmin || (role === 'head' && !!stationId) || canManageCrews);
  const scope = allowed ? `${user.uid}:${isGlobalAdmin ? 'all-stations' : stationId}` : null;
  const now = useLoginClock();
  const [state, setState] = useState<{ scope: string | null; members: StationMember[]; loading: boolean; error: string | null }>({ scope: null, members: [], loading: true, error: null });
  const [presence, setPresence] = useState<{ scope: string | null; records: PresenceRecord[]; receivedAt: number }>({ scope: null, records: [], receivedAt: 0 });
  const [search, setSearch] = useState('');
  const [profile, setProfile] = useState<ViewingUser | null>(null);
  const [tab, setTab] = useState<'members' | 'crews'>('members');
  const isMobile = useIsMobile();
  const [closeOverContent, setCloseOverContent] = useState(false);
  const panelScrollRef = useRef<HTMLDivElement>(null);
  const panelTouchY = useRef<number | null>(null);
  useEffect(() => {
    if (!scope) return;
    const membersQuery = isGlobalAdmin
      ? query(collection(db, 'users'), where('accountType', '==', 'person'))
      : query(collection(db, 'users'), where('stationId', '==', stationId), where('accountType', '==', 'person'));
    const stopMembers = onSnapshot(membersQuery, snapshot => {
      const members = snapshot.docs.flatMap(record => {
        const member = stationMemberFromProfile(record.id, record.data(), stationId);
        return member ? [member] : [];
      });
      setState({ scope, members, loading: false, error: null });
    }, () => setState({ scope, members: [], loading: false, error: 'Station members could not load. Check your connection and station access.' }));
    // Admins see every station, so skip sessions that had already expired when
    // the panel opened instead of reading every session ever recorded (the
    // fixed cutoff keeps one listener; accountIsPresent applies expiry later).
    const presenceQuery = isGlobalAdmin
      ? query(collection(db, 'accountPresenceSessions'), where('lastSeenAt', '>', Timestamp.fromMillis(Date.now() - PRESENCE_EXPIRY_MS)))
      : query(collection(db, 'accountPresenceSessions'), where('stationId', '==', stationId));
    const stopPresence = onSnapshot(presenceQuery, snapshot => {
      setPresence({ scope, records: snapshot.docs.map(record => record.data() as PresenceRecord), receivedAt: Date.now() });
    }, () => setPresence({ scope, records: [], receivedAt: 0 }));
    return () => { stopMembers(); stopPresence(); };
  }, [scope, stationId, isGlobalAdmin]);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [onClose]);
  if (!scope) return null;
  const members = state.scope === scope ? state.members : [];
  const visible = searchStationMembers(members, search);
  const online = (uid: string) => user?.uid === uid || (presence.scope === scope && accountIsPresent(presence.records, uid, Math.max(now, presence.receivedAt)));
  const liveProfile = profile && members.find(member => member.uid === profile.uid);
  const scrollPanel = (delta: number) => {
    const panel = panelScrollRef.current;
    if (!panel || panel.scrollHeight <= panel.clientHeight) return false;
    panel.scrollTop += delta;
    return true;
  };
  return <>
    <button type="button" aria-label="Close station members" onClick={onClose} className="pointer-events-auto absolute inset-0 z-[4000] bg-black/25" />
    <section aria-label="Station members" className={`station-activity-panel pointer-events-auto absolute right-4 top-[calc(4.25rem+env(safe-area-inset-top,0px))] z-[4001] w-[min(28rem,calc(100vw-2rem))] overflow-hidden rounded-xl bg-white shadow-2xl dark:bg-neutral-900 ${isMobile ? 'h-[70dvh]' : 'flex max-h-[75dvh] flex-col'}`}
      onWheel={event => { if (isMobile && scrollPanel(event.deltaY)) event.preventDefault(); }}
      onTouchStart={event => { if (isMobile) panelTouchY.current = event.touches[0]?.clientY ?? null; }}
      onTouchMove={event => { if (!isMobile) return; const currentY = event.touches[0]?.clientY; if (currentY === undefined || panelTouchY.current === null) return; const moved = scrollPanel(panelTouchY.current - currentY); panelTouchY.current = currentY; if (moved) event.preventDefault(); }}
      onTouchEnd={() => { panelTouchY.current = null; }}>
      {isMobile && <button type="button" onClick={onClose} aria-label="Close station members" className={`absolute right-3 top-2 z-20 rounded p-2 transition-colors ${closeOverContent ? 'bg-white/90 text-[#e0353b] shadow-sm hover:bg-white' : 'text-white/80 hover:bg-white/15 hover:text-white'}`}><FiX /></button>}
      <div ref={isMobile ? panelScrollRef : undefined} onScroll={isMobile ? event => setCloseOverContent(event.currentTarget.scrollTop > 28) : undefined} className={isMobile ? 'station-panel-mobile-scroll h-full overflow-x-hidden overflow-y-auto overscroll-contain' : 'contents'}>
      <header className={`flex items-start justify-between gap-3 bg-[#e0353b] px-4 py-3 pr-12 text-white ${isMobile ? 'station-panel-mobile-header' : ''}`}>
        <div><h2 className="text-sm font-extrabold uppercase tracking-wide">{isGlobalAdmin ? 'Station Members Directory' : 'Station Members'}</h2>
          <p className="mt-0.5 text-[11px] text-white/75">{isGlobalAdmin ? 'All stations' : `${stationName ?? stationId} · ${stationId}`}</p></div>
        {!isMobile && <button type="button" onClick={onClose} aria-label="Close station members" className="absolute right-3 top-2 z-20 rounded p-2 text-white/80 hover:bg-white/15 hover:text-white"><FiX /></button>}
      </header>
      {canManageCrews && <div className="flex border-b border-neutral-100 px-4 pt-2 dark:border-neutral-800">
        <button type="button" onClick={() => setTab('members')} className={`border-b-2 px-3 py-2 text-xs font-bold ${tab === 'members' ? 'border-[#e0353b] text-[#e0353b]' : 'border-transparent text-neutral-400'}`}>Members</button>
        <button type="button" onClick={() => setTab('crews')} className={`border-b-2 px-3 py-2 text-xs font-bold ${tab === 'crews' ? 'border-[#e0353b] text-[#e0353b]' : 'border-transparent text-neutral-400'}`}>Crews</button>
      </div>}
      {tab === 'crews' && canManageCrews ? <div className={isMobile ? '' : 'min-h-0 flex-1 overflow-y-auto'}><CrewAssignmentsPanel /></div> : <>
      <div className="space-y-2 border-b border-neutral-100 px-4 py-3 dark:border-neutral-800">
        <p className="text-[11px] text-neutral-500">{members.length} members · {members.filter(member => online(member.uid)).length} active now · {responsesReady ? `${members.filter(member => respondingUids.has(member.uid)).length} responding` : 'Response status unavailable'}</p>
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} aria-label="Search station members" placeholder={isGlobalAdmin ? 'Search name, role, or station' : 'Search name or role'} className="w-full rounded-lg border border-neutral-200 bg-transparent px-3 py-2 text-xs text-neutral-800 outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:text-neutral-100" />
      </div>
      <div className={`${isMobile ? '' : 'min-h-0 flex-1 overflow-y-auto'} divide-y divide-neutral-100 dark:divide-neutral-800`}>
        {(state.scope !== scope || state.loading) && <p role="status" className="px-4 py-6 text-center text-xs text-neutral-400">Loading station members…</p>}
        {state.scope === scope && state.error && <p role="alert" className="px-4 py-4 text-xs text-red-600">{state.error}</p>}
        {visible.map(member => <button key={member.uid} type="button"
          onClick={() => setProfile({ uid: member.uid, name: member.name, role: member.role, station: member.stationName, accountType: 'person', status: member.membership, lastLoginAt: member.lastLoginAt })}
          className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-neutral-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#e0353b] dark:hover:bg-neutral-800/50">
          <span className="min-w-0"><span className="block break-words text-xs font-bold text-neutral-800 dark:text-neutral-100">{member.name}</span>
            <span className="mt-0.5 block text-[10px] text-neutral-500">{member.role}{isGlobalAdmin ? ` · ${member.stationName}` : ''}</span>
            <span className={`mt-1 flex items-start gap-1.5 text-[10px] ${online(member.uid) ? 'text-green-600 dark:text-green-400' : 'text-neutral-400'}`}>
              <span className={`mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${online(member.uid) ? 'bg-green-500' : 'bg-neutral-400'}`} />
              {online(member.uid) ? 'Active now' : lastLoggedInLabel(member.lastLoginAt)}
            </span></span>
          <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ${respondingUids.has(member.uid) ? 'bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300' : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800'}`}>
            {!responsesReady ? 'Status unavailable' : respondingUids.has(member.uid) ? 'Responding' : 'Not responding'}
          </span>
        </button>)}
        {state.scope === scope && !state.loading && !state.error && !visible.length && <p className="px-4 py-6 text-center text-xs text-neutral-400">{members.length ? 'No matching members.' : 'No assigned members yet.'}</p>}
      </div>
      <p className="border-t border-neutral-100 px-4 py-2 text-[10px] text-neutral-400 dark:border-neutral-800">{isGlobalAdmin ? 'All assigned station members are shown. Select a member to view their profile.' : 'Pending requests stay in Member Approvals. Select a member to view their profile.'}</p>
      </>}
      </div>
    </section>
    {liveProfile && <UserProfileModal user={{ ...profile!, name: liveProfile.name, role: liveProfile.role, status: liveProfile.membership, lastLoginAt: liveProfile.lastLoginAt }} onClose={() => setProfile(null)} />}
  </>;
}
