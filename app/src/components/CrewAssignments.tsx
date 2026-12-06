'use client';

import { useEffect, useMemo, useState } from 'react';
import { FiCheck, FiPlus, FiUsers } from 'react-icons/fi';
import { useAuth } from '@/lib/auth-context';

type Crew = { id: string; crewName: string; task: string; hydrantId: string; hydrantName: string; open?: boolean };
type Assignment = { id: string; crewId?: string; crewName: string; task: string; hydrantId: string; hydrantName: string; recipientName: string; status: 'assigned' | 'acknowledged' | 'joined' };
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
  const [hydrantId, setHydrantId] = useState('');
  const [task, setTask] = useState('Respond to the assigned hydrant.');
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
      const response = await fetch('/api/crew-assignments', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', crewName, hydrantId, task }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not create the crew.');
      setCreating(false); setCrewName(''); setHydrantId(''); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create the crew.'); }
    finally { setBusy(false); }
  };
  if (accountType !== 'station') return null;
  return <div className="space-y-3 px-4 py-3">
    <p className="text-[11px] text-neutral-500">Create open crews for responders to join during a fire response.</p>
    <button type="button" onClick={() => { setCreating(true); setError(null); }} className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-neutral-200 px-3 py-4 text-xs font-bold text-neutral-500 transition-colors hover:border-[#e0353b] hover:bg-red-50 hover:text-[#e0353b] dark:border-neutral-700 dark:hover:bg-red-950/30"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-neutral-100 text-lg dark:bg-neutral-800"><FiPlus /></span>Create crew</button>
    {creating && <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-700 dark:bg-neutral-800/50"><p className="mb-3 text-xs font-extrabold text-neutral-800 dark:text-neutral-100">New open crew</p><div className="space-y-2"><input value={crewName} onChange={event => setCrewName(event.target.value)} placeholder="Crew name, e.g. Crew A" className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100" /><input value={hydrantId} onChange={event => setHydrantId(event.target.value.toUpperCase())} placeholder="Hydrant ID, e.g. HYD-001" className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100" /><textarea value={task} onChange={event => setTask(event.target.value)} placeholder="Crew task" className="min-h-16 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 outline-none focus:border-[#e0353b] dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100" /><div className="flex justify-end gap-2"><button type="button" onClick={() => setCreating(false)} className="rounded-lg px-3 py-2 text-xs font-bold text-neutral-500">Cancel</button><button disabled={busy} onClick={() => void create()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#e0353b] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"><FiUsers /> {busy ? 'Creating…' : 'Create crew'}</button></div></div></div>}
    {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    {crews.map(crew => { const members = membersByCrew[crew.id] ?? []; return <article key={crew.id} className="rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900"><div className="flex items-start justify-between gap-2"><div><h3 className="text-xs font-extrabold text-neutral-800 dark:text-neutral-100">{crew.crewName}</h3><p className="mt-0.5 text-[10px] text-neutral-500">{crew.hydrantId} · {crew.hydrantName}</p></div><span className="rounded-full bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">Open</span></div><p className="mt-2 text-xs text-neutral-600 dark:text-neutral-300">{crew.task}</p><div className="mt-2 flex flex-wrap gap-1.5">{members.map(member => <span key={member.id} className="rounded-full bg-neutral-100 px-2 py-1 text-[10px] font-semibold text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">{member.recipientName}</span>)}{!members.length && <span className="text-[10px] text-neutral-400">No responders have joined yet.</span>}</div></article>; })}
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
  if (joined) return <aside className="pointer-events-auto fixed bottom-5 left-1/2 z-[2600] w-[min(25rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl bg-neutral-900 p-4 text-white shadow-2xl"><p className="text-[10px] font-bold uppercase tracking-wide text-[#FED42E]">Joined crew · {joined.crewName}</p><p className="mt-1 text-sm font-bold">{joined.hydrantId} · {joined.hydrantName}</p><p className="mt-1 text-xs text-white/75">{joined.task}</p></aside>;
  if (!crews.length && !error) return null;
  return <aside className="pointer-events-auto fixed bottom-5 left-1/2 z-[2600] w-[min(25rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl bg-neutral-900 p-4 text-white shadow-2xl"><p className="text-[10px] font-bold uppercase tracking-wide text-[#FED42E]">Open crews</p><p className="mt-1 text-xs text-white/75">Join one crew for this response.</p><div className="mt-3 max-h-52 space-y-2 overflow-y-auto">{crews.map(crew => <div key={crew.id} className="rounded-lg bg-white/10 p-2.5"><p className="text-xs font-bold">{crew.crewName} · {crew.hydrantId}</p><p className="mt-0.5 text-[11px] text-white/70">{crew.task}</p><button disabled={busy !== null} onClick={() => void join(crew.id)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#e0353b] px-3 py-1.5 text-xs font-bold disabled:opacity-60"><FiCheck /> {busy === crew.id ? 'Joining…' : 'Join crew'}</button></div>)}</div>{error && <p role="alert" className="mt-2 text-xs text-red-200">{error}</p>}</aside>;
}
