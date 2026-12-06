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
    console.error('Crew coordination could not initialize Firebase Admin.', error);
    return { error: reply({ error: 'Crew coordination is temporarily unavailable.' }, 503) } as const;
  }
  let uid: string;
  try { uid = (await getAuth(app).verifySessionCookie(session, true)).uid; } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('auth/')) return { error: reply({ error: 'Authentication required.' }, 401) } as const;
    console.error('Crew coordination session verification failed.', error);
    return { error: reply({ error: 'Crew coordination is temporarily unavailable.' }, 503) } as const;
  }
  const db = getFirestore(app);
  return { db, uid, profile: await verifiedProfile(db, uid) } as const;
}

async function activeResponseFor(account: { db: ReturnType<typeof getFirestore>; uid: string }, stationId: string) {
  const responses = await account.db.collection('stationResponses').where('uid', '==', account.uid).get();
  return responses.docs.find(item => item.data().status === 'active' && item.data().stationId === stationId) ?? null;
}

export async function GET(req: NextRequest) {
  const account = await viewer(req);
  if ('error' in account) return account.error;
  try {
    const stationId = typeof account.profile.stationId === 'string' ? account.profile.stationId : null;
    if (!stationId) return reply({ station: false, crews: [], assignments: [] });
    if (account.profile.accountType === 'station') {
      const [responses, crews, assignments] = await Promise.all([
        account.db.collection('stationResponses').where('stationId', '==', stationId).get(),
        account.db.collection('crews').where('stationId', '==', stationId).get(),
        account.db.collection('crewAssignments').where('stationId', '==', stationId).get(),
      ]);
      return reply({ station: true, crews: crews.docs.map(item => ({ id: item.id, ...item.data() })), assignments: assignments.docs.map(item => ({ id: item.id, ...item.data() })), responders: responses.docs.filter(item => item.data().status === 'active').map(item => ({ responseId: item.id, uid: item.data().uid, displayName: item.data().displayName })) });
    }
    const response = await activeResponseFor(account, stationId);
    if (!response) return reply({ station: false, crews: [], assignments: [] });
    const [crews, assignments] = await Promise.all([
      account.db.collection('crews').where('stationId', '==', stationId).get(),
      account.db.collection('crewAssignments').where('recipientUid', '==', account.uid).get(),
    ]);
    return reply({ station: false, crews: crews.docs.filter(item => item.data().open !== false).map(item => ({ id: item.id, ...item.data() })), assignments: assignments.docs.filter(item => item.data().responseId === response.id).map(item => ({ id: item.id, ...item.data() })) });
  } catch (error) {
    console.error('Could not load crews.', error);
    return reply({ error: 'Could not load crews.' }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'Invalid origin.' }, 403);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply({ error: 'Invalid request.' }, 400); }
  const account = await viewer(req);
  if ('error' in account) return account.error;
  try {
    const stationId = typeof account.profile.stationId === 'string' ? account.profile.stationId : null;
    if (!stationId) return reply({ error: 'This account has no station.' }, 403);
    if (body.action === 'create') {
      if (account.profile.accountType !== 'station') return reply({ error: 'Only the station account can create crews.' }, 403);
      const crewName = clean(body.crewName, 80);
      if (!crewName) return reply({ error: 'Enter a crew name.' }, 400);
      const crewId = crypto.randomUUID();
      await account.db.doc(`crews/${crewId}`).set({ crewName, stationId, open: true, createdAt: FieldValue.serverTimestamp(), createdByUid: account.uid, createdByName: clean(account.profile.displayName, 120) || stationId });
      return reply({ ok: true, crewId }, 201);
    }
    if (body.action === 'assign') {
      if (account.profile.accountType !== 'station') return reply({ error: 'Only the station account can assign crew work.' }, 403);
      const crewId = clean(body.crewId, 36);
      const task = clean(body.task, 300);
      const id = clean(body.hydrantId, 16);
      if (!uuid.test(crewId) || !task) return reply({ error: 'Enter a task for this crew.' }, 400);
      const crew = await account.db.doc(`crews/${crewId}`).get();
      if (!crew.exists || crew.data()?.stationId !== stationId) return reply({ error: 'Crew not found.' }, 404);
      let hydrantName: string | null = null;
      if (id) {
        if (!hydrantId.test(id)) return reply({ error: 'Use a valid hydrant ID, or leave it blank.' }, 400);
        const hydrant = await account.db.doc(`hydrants/${id}`).get();
        if (!hydrant.exists) return reply({ error: 'Hydrant not found.' }, 404);
        hydrantName = clean(hydrant.data()?.name, 160) || id;
      }
      await crew.ref.update({ task, hydrantId: id || null, hydrantName, assignedAt: FieldValue.serverTimestamp(), assignedByUid: account.uid });
      return reply({ ok: true });
    }
    if (body.action === 'join') {
      const crewId = clean(body.crewId, 36);
      if (!uuid.test(crewId)) return reply({ error: 'Invalid crew.' }, 400);
      if (account.profile.accountType === 'station') return reply({ error: 'Station accounts cannot join a crew.' }, 403);
      const [crew, response] = await Promise.all([account.db.doc(`crews/${crewId}`).get(), activeResponseFor(account, stationId)]);
      if (!crew.exists || crew.data()?.stationId !== stationId || crew.data()?.open === false) return reply({ error: 'That crew is no longer open.' }, 404);
      if (!response) return reply({ error: 'Start responding before joining a crew.' }, 409);
      const existing = await account.db.collection('crewAssignments').where('recipientUid', '==', account.uid).get();
      if (existing.docs.some(item => item.data().responseId === response.id)) return reply({ error: 'You have already joined a crew for this response.' }, 409);
      const data = crew.data()!;
      // The response is the server-authoritative source for the public map
      // label. Browsers can therefore only publish the crew they joined.
      const batch = account.db.batch();
      batch.set(account.db.doc(`crewAssignments/${crypto.randomUUID()}`), {
        crewId,
        crewName: data.crewName,
        stationId,
        responseId: response.id,
        recipientUid: account.uid,
        recipientName: clean(account.profile.displayName, 120) || 'Responder',
        status: 'joined',
        joinedAt: FieldValue.serverTimestamp(),
      });
      batch.update(response.ref, { crewId, crewName: data.crewName });
      await batch.commit();
      return reply({ ok: true }, 201);
    }
    return reply({ error: 'Invalid request.' }, 400);
  } catch (error) {
    console.error('Could not update crews.', error);
    return reply({ error: 'Could not update crews.' }, 503);
  }
}
