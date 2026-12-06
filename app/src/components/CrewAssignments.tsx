'use client';

import { useEffect, useMemo, useState } from 'react';
import { FiCheck, FiPlus, FiUsers } from 'react-icons/fi';
import { useAuth } from '@/lib/auth-context';

type Crew = { id: string; crewName: string; task?: string | null; hydrantId?: string | null; hydrantName?: string | null; open?: boolean };
type Assignment = { id: string; crewId?: string; crewName: string; recipientName: string; status: 'assigned' | 'acknowledged' | 'joined' };
type CrewData = { crews?: Crew[]; assignments?: Assignment[] };

async function readCrews() {
  const response = await fetch('/api/crew-assignments', { credentials: 'same-origin', cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not load crews.');
  return data as CrewData;
}

/** Station-account content displayed on the Crews tab of Station Members. */
export function CrewAssignmentsPanel() {
  const { accountType } = useAuth();
  const [crews, setCrews] = useState<Crew[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [creating, setCreating] = useState(false);
  const [crewName, setCrewName] = useState('');
  const [editingCrewId, setEditingCrewId] = useState<string | null>(null);
  const [assignmentHydrantId, setAssignmentHydrantId] = useState('');
  const [assignmentTask, setAssignmentTask] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const data = await readCrews();
    setCrews(Array.isArray(data.crews) ? data.crews : []);
    setAssignments(Array.isArray(data.assignments) ? data.assignments : []);
  };
  useEffect(() => { if (accountType === 'station') void load().catch(err => setError(err.message)); }, [accountType]);
  const membersByCrew = useMemo(() => assignments.reduce<Record<string, Assignment[]>>((result, assignment) => {
    if (assignment.crewId) result[assignment.crewId] = [...(result[assignment.crewId] ?? []), assignment];
    return result;
  }, {}), [assignments]);
  const create = async () => {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/crew-assignments', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', crewName }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not create the crew.');
      setCreating(false); setCrewName(''); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create the crew.'); }
    finally { setBusy(false); }
  };
  const openAssignment = (crew: Crew) => {
    setEditingCrewId(crew.id);
    setAssignmentHydrantId(crew.hydrantId ?? '');
    setAssignmentTask(crew.task ?? '');
    setError(null);
  };
  const assign = async (crewId: string) => {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/crew-assignments', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'assign', crewId, hydrantId: assignmentHydrantId, task: assignmentTask }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not assign crew work.');
      setEditingCrewId(null); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not assign crew work.'); }
    finally { setBusy(false); }
  };
  if (accountType !== 'station') return null;
  return <div className="space-y-3 px-4 py-3">
    <p className="text-[11px] text-neutral-500">Create permanent crews. Add work later when a fire response or hydrant check starts.</p>
    <button type="button" onClick={() => { setCreating(true); setError(null); }} className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-200 px-3 py-4 text-xs font-bold text-neutral-500 transition-colors hover:border-[#e0353b] hover:bg-red-50 hover:text-[#e0353b] dark:border-neutral-700 dark:hover:bg-red-950/30"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-neutral-100 text-lg dark:bg-neutral-800"><FiPlus /></span>Create crew</button>
    {creating && <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-700 dark:bg-neutral-800/50"><p className="mb-3 text-xs font-extrabold text-neutral-800 dark:text-neutral-100">New crew</p><div className="space-y-2"><input value={crewName} onChange={event => setCrewName(event.target.value)} placeholder="Crew name, e.g. Crew A" className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100" /><div className="flex justify-end gap-2"><button type="button" onClick={() => setCreating(false)} className="rounded-lg px-3 py-2 text-xs font-bold text-neutral-500">Cancel</button><button disabled={busy} onClick={() => void create()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#e0353b] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"><FiUsers /> {busy ? 'Creating…' : 'Create crew'}</button></div></div></div>}
    {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    {crews.map(crew => { const members = membersByCrew[crew.id] ?? []; const assigning = editingCrewId === crew.id; return <article key={crew.id} className="rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900"><div className="flex items-start justify-between gap-2"><div><h3 className="text-xs font-extrabold text-neutral-800 dark:text-neutral-100">{crew.crewName}</h3><p className="mt-0.5 text-[10px] text-neutral-500">{crew.hydrantId ? `${crew.hydrantId} · ${crew.hydrantName || crew.hydrantId}` : 'No hydrant assigned'}</p></div><span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">Open</span></div><p className="mt-2 text-xs text-neutral-600 dark:text-neutral-300">{crew.task || 'Awaiting station assignment'}</p><button type="button" onClick={() => openAssignment(crew)} className="mt-2 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-[10px] font-bold text-[#e0353b] hover:bg-red-50 dark:border-neutral-700 dark:hover:bg-red-950/30">{crew.task || crew.hydrantId ? 'Update assignment' : 'Assign work'}</button>{assigning && <div className="mt-2 space-y-2 rounded-lg bg-neutral-50 p-2 dark:bg-neutral-800"><input value={assignmentHydrantId} onChange={event => setAssignmentHydrantId(event.target.value.toUpperCase())} placeholder="Optional hydrant ID, e.g. HYD-001" className="w-full rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-xs outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:bg-neutral-900" /><textarea value={assignmentTask} onChange={event => setAssignmentTask(event.target.value)} placeholder="Task, e.g. Hydrant checking" className="min-h-16 w-full rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-xs outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:bg-neutral-900" /><div className="flex justify-end gap-2"><button type="button" onClick={() => setEditingCrewId(null)} className="px-2 py-1 text-[10px] font-bold text-neutral-500">Cancel</button><button disabled={busy} type="button" onClick={() => void assign(crew.id)} className="rounded-md bg-[#e0353b] px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save assignment'}</button></div></div>}<div className="mt-2 flex flex-wrap gap-1.5">{members.map(member => <span key={member.id} className="rounded-full bg-neutral-100 px-2 py-1 text-[10px] font-semibold text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">{member.recipientName}</span>)}{!members.length && <span className="text-[10px] text-neutral-400">No responders have joined yet.</span>}</div></article>; })}
    {!crews.length && !creating && <p className="py-4 text-center text-xs text-neutral-400">No crews have been created.</p>}
  </div>;
}

/** Lets an active responder independently join an open station crew. */
export default function CrewAssignments() {
  const { user, accountType } = useAuth();
  const [crews, setCrews] = useState<Crew[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = async () => {
    const data = await readCrews();
    setCrews(Array.isArray(data.crews) ? data.crews : []);
    setAssignments(Array.isArray(data.assignments) ? data.assignments : []);
  };
  useEffect(() => { if (accountType === 'station' || !user) return; void load().catch(() => {}); const timer = window.setInterval(() => { void load().catch(() => {}); }, 10_000); return () => window.clearInterval(timer); }, [accountType, user]);
  const join = async (crewId: string) => {
    setBusy(crewId); setError(null);
    try {
      const response = await fetch('/api/crew-assignments', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'join', crewId }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not join the crew.');
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not join the crew.'); }
    finally { setBusy(null); }
  };
  if (!user || accountType === 'station') return null;
  const joined = assignments[0];
  const joinedCrew = joined?.crewId ? crews.find(crew => crew.id === joined.crewId) : undefined;
  if (joined) return <aside className="pointer-events-auto fixed bottom-5 left-1/2 z-[2600] w-[min(25rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl bg-neutral-900 p-4 text-white shadow-2xl"><p className="text-[10px] font-bold uppercase tracking-wide text-[#FED42E]">Joined crew · {joined.crewName}</p>{joinedCrew?.hydrantId ? <p className="mt-1 text-sm font-bold">{joinedCrew.hydrantId} · {joinedCrew.hydrantName || joinedCrew.hydrantId}</p> : <p className="mt-1 text-sm font-bold">Awaiting station assignment</p>}<p className="mt-1 text-xs text-white/75">{joinedCrew?.task || 'Your station will add the crew task when it is ready.'}</p></aside>;
  if (!crews.length && !error) return null;
  return <aside className="pointer-events-auto fixed bottom-5 left-1/2 z-[2600] w-[min(25rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl bg-neutral-900 p-4 text-white shadow-2xl"><p className="text-[10px] font-bold uppercase tracking-wide text-[#FED42E]">Open crews</p><p className="mt-1 text-xs text-white/75">Join one crew for this response. A task may be added later.</p><div className="mt-3 max-h-52 space-y-2 overflow-y-auto">{crews.map(crew => <div key={crew.id} className="rounded-lg bg-white/10 p-2.5"><p className="text-xs font-bold">{crew.crewName}{crew.hydrantId ? ` · ${crew.hydrantId}` : ''}</p><p className="mt-0.5 text-[11px] text-white/70">{crew.task || 'Awaiting station assignment'}</p><button disabled={busy !== null} onClick={() => void join(crew.id)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#e0353b] px-3 py-1.5 text-xs font-bold disabled:opacity-60"><FiCheck /> {busy === crew.id ? 'Joining…' : 'Join crew'}</button></div>)}</div>{error && <p role="alert" className="mt-2 text-xs text-red-200">{error}</p>}</aside>;
}
