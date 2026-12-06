'use client';

/**
 * Firestore retains the actual hydrant documents in IndexedDB (configured in
 * lib/firebase.ts). This companion record tells the interface when that
 * retained hydrant snapshot was last confirmed by Firestore's server.
 */
const SNAPSHOT_KEY = 'hydroscout:hydrant-snapshot-v1';

export interface HydrantOfflineSnapshotMeta {
  serverConfirmedAt: Date | null;
}

export function readHydrantOfflineSnapshotMeta(): HydrantOfflineSnapshotMeta {
  if (typeof window === 'undefined') return { serverConfirmedAt: null };

  try {
    const raw = window.localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return { serverConfirmedAt: null };
    const parsed = JSON.parse(raw) as { serverConfirmedAt?: string };
    const date = parsed.serverConfirmedAt ? new Date(parsed.serverConfirmedAt) : null;
    return { serverConfirmedAt: date && Number.isFinite(date.getTime()) ? date : null };
  } catch {
    return { serverConfirmedAt: null };
  }
}

export function saveHydrantOfflineSnapshotMeta(serverConfirmedAt: Date): void {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
      serverConfirmedAt: serverConfirmedAt.toISOString(),
    }));
  } catch {
    // Private browsing or a full browser store must not block hydrant access.
  }
}
