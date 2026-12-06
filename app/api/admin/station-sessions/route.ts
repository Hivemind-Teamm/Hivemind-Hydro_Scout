import { NextRequest, NextResponse } from 'next/server';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { adminApp } from '@/lib/firebase-admin';
import { verifiedProfile } from '@/lib/server-profile';
export const runtime = 'nodejs'; export const dynamic = 'force-dynamic';
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
async function admin(req: NextRequest) {
  const session = req.cookies.get('session')?.value; if (!session) return null;
  const app = adminApp(); const uid = (await getAuth(app).verifySessionCookie(session, true)).uid; const db = getFirestore(app);
  const profile = await verifiedProfile(db, uid); return profile.accountType === 'person' && profile.role === 'admin' ? { db, uid } : null;
}
export async function GET(req: NextRequest) { try { const viewer = await admin(req); if (!viewer) return reply({ error: 'Administrator access required.' }, 401);
  const indexes = await viewer.db.collection('stationAccountIndex').get(); const controls = await viewer.db.getAll(...indexes.docs.map(item => viewer.db.doc(`stationControlSessions/${item.id}`)));
  const details = await Promise.all(indexes.docs.map(async item => { const stationId = item.data().stationId; const profile = (await viewer.db.doc(`stations/${stationId}/accounts/${item.id}`).get()).data(); const control = controls.find(value => value.id === item.id); return { uid: item.id, stationId, stationName: profile?.station ?? stationId, email: profile?.email ?? '', active: !!control?.exists, claimedAt: control?.data()?.claimedAt ?? null }; }));
  return reply({ sessions: details });
} catch (error) { console.error('Could not load station sessions.', error); return reply({ error: 'Station sessions are temporarily unavailable.' }, 503); } }
export async function POST(req: NextRequest) { if (req.headers.get('origin') !== req.nextUrl.origin) return reply({ error: 'Invalid origin.' }, 403); try { const viewer = await admin(req); if (!viewer) return reply({ error: 'Administrator access required.' }, 401); const body = await req.json(); const uid = body?.uid; if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return reply({ error: 'Invalid station account.' }, 400); const index = await viewer.db.doc(`stationAccountIndex/${uid}`).get(); if (!index.exists) return reply({ error: 'Station account not found.' }, 404); await Promise.all([viewer.db.doc(`stationControlSessions/${uid}`).delete(), getAuth(adminApp()).revokeRefreshTokens(uid)]); return reply({ ok: true });
} catch (error) { console.error('Could not force sign out station account.', error); return reply({ error: 'Could not force sign out station account.' }, 503); } }
