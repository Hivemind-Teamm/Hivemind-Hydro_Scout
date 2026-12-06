import { NextRequest, NextResponse } from 'next/server';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { adminApp } from '@/lib/firebase-admin';
import { verifiedProfile } from '@/lib/server-profile';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const uuid = /^[a-f0-9-]{36}$/;
const hydrantId = /^HYD-[0-9]{3}$/;
const clean = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

async function viewer(req: NextRequest) {
  const session = req.cookies.get('session')?.value;
  if (!session) return { error: reply({ error: 'Authentication required.' }, 401) } as const;
  let app;
  try { app = adminApp(); } catch (error) {
    console.error('Crew assignments could not initialize Firebase Admin.', error);
    return { error: reply({ error: 'Crew assignments are temporarily unavailable.' }, 503) } as const;
  }
  let uid: string;
  try { uid = (await getAuth(app).verifySessionCookie(session, true)).uid; } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('auth/')) return { error: reply({ error: 'Authentication required.' }, 401) } as const;
    console.error('Crew assignment session verification failed.', error);
    return { error: reply({ error: 'Crew assignments are temporarily unavailable.' }, 503) } as const;
  }
  const db = getFirestore(app);
  const profile = await verifiedProfile(db, uid);
  return { db, uid, profile } as const;
}

export async function GET(req: NextRequest) {
  const account = await viewer(req);
  if ('error' in account) return account.error;
  try {
    const stationId = typeof account.profile.stationId === 'string' ? account.profile.stationId : null;
    const isStation = account.profile.accountType === 'station';
    if (isStation && stationId) {
      const [responses, assignments] = await Promise.all([
        account.db.collection('stationResponses').where('stationId', '==', stationId).get(),
        account.db.collection('crewAssignments').where('stationId', '==', stationId).get(),
      ]);
      return reply({ station: true, responders: responses.docs.filter(item => item.data().status === 'active').map(item => ({
        responseId: item.id, uid: item.data().uid, displayName: item.data().displayName,
      })), assignments: assignments.docs.map(item => ({ id: item.id, ...item.data() })) });
    }
    const assignments = await account.db.collection('crewAssignments').where('recipientUid', '==', account.uid).get();
    return reply({ station: false, assignments: assignments.docs.map(item => ({ id: item.id, ...item.data() })) });
  } catch (error) {
    console.error('Could not load crew assignments.', error);
    return reply({ error: 'Could not load crew assignments.' }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'Invalid origin.' }, 403);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply({ error: 'Invalid request.' }, 400); }
  const account = await viewer(req);
  if ('error' in account) return account.error;
  try {
    if (body.action === 'acknowledge') {
      if (typeof body.assignmentId !== 'string' || !uuid.test(body.assignmentId)) return reply({ error: 'Invalid assignment.' }, 400);
      const ref = account.db.doc(`crewAssignments/${body.assignmentId}`);
      const assignment = await ref.get();
      if (!assignment.exists || assignment.data()?.recipientUid !== account.uid) return reply({ error: 'Assignment not found.' }, 404);
      if (assignment.data()?.status === 'assigned') await ref.update({ status: 'acknowledged', acknowledgedAt: FieldValue.serverTimestamp() });
      return reply({ ok: true });
    }
    if (body.action !== 'create') return reply({ error: 'Invalid request.' }, 400);
    if (account.profile.accountType !== 'station' || typeof account.profile.stationId !== 'string') return reply({ error: 'Only the station account can assign crews.' }, 403);
    const stationId = account.profile.stationId;
    const crewName = clean(body.crewName, 80);
    const task = clean(body.task, 300);
    const id = clean(body.hydrantId, 16);
    const responseIds = Array.isArray(body.responseIds) ? [...new Set(body.responseIds.filter((value): value is string => typeof value === 'string' && uuid.test(value)))].slice(0, 12) : [];
    if (!crewName || !task || !hydrantId.test(id) || !responseIds.length) return reply({ error: 'Enter a crew name, task, hydrant, and at least one active responder.' }, 400);
    const [hydrant, ...responses] = await account.db.getAll(account.db.doc(`hydrants/${id}`), ...responseIds.map(responseId => account.db.doc(`stationResponses/${responseId}`)));
    if (!hydrant.exists) return reply({ error: 'Hydrant not found.' }, 404);
    const invalid = responses.some(response => !response.exists || response.data()?.stationId !== stationId || response.data()?.status !== 'active');
    if (invalid) return reply({ error: 'One or more selected responders are no longer active for this station.' }, 409);
    const crewId = crypto.randomUUID();
    const batch = account.db.batch();
    const now = FieldValue.serverTimestamp();
    for (const response of responses) {
      const data = response.data()!;
      const assignment = account.db.doc(`crewAssignments/${crypto.randomUUID()}`);
      batch.set(assignment, { crewId, crewName, task, hydrantId: id, hydrantName: clean(hydrant.data()?.name, 160) || id,
        stationId, responseId: response.id, recipientUid: data.uid, recipientName: clean(data.displayName, 120) || 'Responder',
        status: 'assigned', createdAt: now, acknowledgedAt: null, assignedByUid: account.uid, assignedByName: clean(account.profile.displayName, 120) || stationId });
    }
    await batch.commit();
    return reply({ ok: true, crewId }, 201);
  } catch (error) {
    console.error('Could not update crew assignments.', error);
    return reply({ error: 'Could not update crew assignments.' }, 503);
  }
}
