'use client';

import { useEffect, useState } from 'react';
import { FiCheck, FiUsers, FiX } from 'react-icons/fi';
import { useAuth } from '@/lib/auth-context';

type Responder = { responseId: string; uid: string; displayName: string };
type Assignment = { id: string; crewName: string; task: string; hydrantId: string; hydrantName: string; recipientName: string; status: 'assigned' | 'acknowledged' };

export default function CrewAssignments() {
  const { user, accountType } = useAuth();
  const isStation = accountType === 'station';
  const [open, setOpen] = useState(false);
  const [responders, setResponders] = useState<Responder[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [crewName, setCrewName] = useState('Crew A');
  const [hydrantId, setHydrantId] = useState('');
  const [task, setTask] = useState('Respond to the assigned hydrant.');
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const response = await fetch('/api/crew-assignments', { credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load crew assignments.');
    setAssignments(Array.isArray(data.assignments) ? data.assignments : []);
    setResponders(Array.isArray(data.responders) ? data.responders : []);
  };
  useEffect(() => {
    const toggle = () => { setOpen(value => !value); };
    window.addEventListener('hydroscout:toggle-crew-assignments', toggle);
    return () => window.removeEventListener('hydroscout:toggle-crew-assignments', toggle);
  }, []);
  useEffect(() => { if (open) void load().catch(err => setError(err.message)); }, [open]);
  useEffect(() => {
    if (isStation || !user) return;
    void load().catch(() => {});
    // Assignments are server-authorized records. A lightweight refresh keeps
    // an already-open responder dashboard informed without requiring reload.
    const timer = window.setInterval(() => { void load().catch(() => {}); }, 10_000);
    return () => window.clearInterval(timer);
  }, [isStation, user]);
  const create = async () => {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/crew-assignments', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', crewName, hydrantId, task, responseIds: selected }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not assign the crew.');
      setSelected([]); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not assign the crew.'); }
    finally { setBusy(false); }
  };
  const acknowledge = async (assignmentId: string) => {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/crew-assignments', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'acknowledge', assignmentId }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not acknowledge assignment.');
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not acknowledge assignment.'); }
    finally { setBusy(false); }
  };
  const active = assignments.filter(item => item.status === 'assigned' || item.status === 'acknowledged');
  if (!user) return null;
  return <>
    {!isStation && active.filter(item => item.status === 'assigned').map(item => <aside key={item.id} className="pointer-events-auto fixed bottom-5 left-1/2 z-[2600] w-[min(25rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl bg-neutral-900 p-4 text-white shadow-2xl">
      <p className="text-[10px] font-bold uppercase tracking-wide text-[#FED42E]">Crew assignment · {item.crewName}</p><p className="mt-1 text-sm font-bold">{item.hydrantId} · {item.hydrantName}</p><p className="mt-1 text-xs text-white/75">{item.task}</p>
      <button disabled={busy} onClick={() => void acknowledge(item.id)} className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#e0353b] px-3 py-2 text-xs font-bold disabled:opacity-60"><FiCheck /> Acknowledge</button>
    </aside>)}
    {open && isStation && <><button aria-label="Close crew assignments" onClick={() => setOpen(false)} className="fixed inset-0 z-[4000] bg-black/30" />
      <section className="fixed right-4 top-20 z-[4001] flex max-h-[75dvh] w-[min(28rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl bg-white shadow-2xl dark:bg-neutral-900">
        <header className="flex items-start justify-between bg-[#e0353b] px-4 py-3 text-white"><div><h2 className="text-sm font-extrabold uppercase tracking-wide">Crew assignments</h2><p className="mt-0.5 text-[11px] text-white/75">Station coordination</p></div><button onClick={() => setOpen(false)} aria-label="Close crew assignments"><FiX /></button></header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"><p className="text-xs text-neutral-500">Select active responders, then send their crew assignment.</p>
          <input value={crewName} onChange={e => setCrewName(e.target.value)} placeholder="Crew name" className="w-full rounded-lg border p-2 text-sm dark:bg-neutral-800" />
          <input value={hydrantId} onChange={e => setHydrantId(e.target.value.toUpperCase())} placeholder="Hydrant ID, e.g. HYD-001" className="w-full rounded-lg border p-2 text-sm dark:bg-neutral-800" />
          <textarea value={task} onChange={e => setTask(e.target.value)} placeholder="Assignment task" className="min-h-20 w-full rounded-lg border p-2 text-sm dark:bg-neutral-800" />
          <div className="rounded-lg border p-2"><p className="mb-2 text-xs font-bold">Active responders</p>{responders.map(person => <label key={person.responseId} className="flex items-center gap-2 py-1.5 text-sm"><input type="checkbox" checked={selected.includes(person.responseId)} onChange={() => setSelected(current => current.includes(person.responseId) ? current.filter(id => id !== person.responseId) : [...current, person.responseId])} />{person.displayName}</label>)}{!responders.length && <p className="text-xs text-neutral-500">No active responders for this station.</p>}</div>
          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}<button disabled={busy || !selected.length} onClick={() => void create()} className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#e0353b] px-3 py-2 text-sm font-bold text-white disabled:opacity-50"><FiUsers /> {busy ? 'Saving…' : 'Assign crew'}</button>
          {active.length > 0 && <div className="border-t pt-3"><p className="mb-2 text-xs font-bold">Current assignments</p>{active.map(item => <p key={item.id} className="py-1 text-xs"><b>{item.crewName}</b> · {item.recipientName} · {item.hydrantId} · {item.status}</p>)}</div>}
        </div>
      </section></>}
  </>;
}
