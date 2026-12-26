import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, signOut, type Auth } from 'firebase/auth';
import {
  collection,
  doc,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  type Firestore
} from 'firebase/firestore';
import { normalizeAppIncident, type RawApkIncidentPayload } from './appContract';
import { getFirebaseEnvConfig } from './firebaseConfig';
import type { AppIncident, AuditLogEntry, DispatchUnit, Hospital, IncidentDispatchState } from '../types/domain';

interface LiveClients {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}

let cachedClients: LiveClients | null = null;

export function getLiveFirebaseClients(): LiveClients | null {
  const cfg = getFirebaseEnvConfig();
  if (!cfg.configured || !cfg.apiKey || !cfg.projectId) return null;
  if (cachedClients) return cachedClients;

  const app = initializeApp({
    apiKey: cfg.apiKey,
    authDomain: cfg.authDomain,
    projectId: cfg.projectId,
    appId: cfg.appId
  });
  cachedClients = {
    app,
    auth: getAuth(app),
    db: getFirestore(app)
  };
  return cachedClients;
}

export async function signInLiveUser(email: string, password: string): Promise<string> {
  const clients = getLiveFirebaseClients();
  if (!clients) throw new Error('Firebase environment variables are not configured.');
  const cred = await signInWithEmailAndPassword(clients.auth, email, password);
  return cred.user.uid;
}

export async function signOutLiveUser(): Promise<void> {
  const clients = getLiveFirebaseClients();
  if (!clients) return;
  await signOut(clients.auth);
}

/**
 * Subscribes live to Firestore `incidents` (read-only app collection) and normalizes
 * both canonical and exact com.lifeline.poc APK document shapes without overwriting app fields.
 */
export function subscribeLiveIncidents(
  onData: (incidents: AppIncident[]) => void,
  onError: (message: string) => void
): () => void {
  const clients = getLiveFirebaseClients();
  if (!clients) return () => {};

  const q = query(collection(clients.db, 'incidents'), orderBy('score', 'desc'), limit(40));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) =>
        normalizeAppIncident({ ...(d.data() as RawApkIncidentPayload), incidentId: d.id })
      );
      onData(list);
    },
    (err) => {
      onError(`Firestore incidents listener error: ${err.message}`);
    }
  );
}

/**
 * Atomic Firestore transaction assigning units, reserving hospital beds, and appending auditLog
 * without touching the read-only `incidents` collection.
 */
export async function commitFirestoreDispatchTransaction(params: {
  incidentId: string;
  unitIds: string[];
  hospitalId: string | null;
  dispatchState: IncidentDispatchState;
  auditEntry: AuditLogEntry;
}): Promise<void> {
  const clients = getLiveFirebaseClients();
  if (!clients) return;

  await runTransaction(clients.db, async (tx) => {
    for (const uid of params.unitIds) {
      const uRef = doc(clients.db, 'units', uid);
      const uSnap = await tx.get(uRef);
      if (uSnap.exists()) {
        const uData = uSnap.data() as DispatchUnit;
        if (uData.status !== 'available' && uData.activeIncidentId !== params.incidentId) {
          throw new Error(`Unit ${uid} already ${uData.status} in Firestore.`);
        }
        tx.update(uRef, { status: 'assigned', activeIncidentId: params.incidentId });
      }
    }

    if (params.hospitalId) {
      const hRef = doc(clients.db, 'hospitals', params.hospitalId);
      const hSnap = await tx.get(hRef);
      if (hSnap.exists()) {
        const hData = hSnap.data() as Hospital;
        tx.update(hRef, { reservedEmergencyBeds: (hData.reservedEmergencyBeds ?? 0) + 1 });
      }
    }

    const dRef = doc(clients.db, 'dispatches', params.incidentId);
    tx.set(dRef, params.dispatchState, { merge: true });

    const logRef = doc(clients.db, 'auditLog', params.auditEntry.logId);
    tx.set(logRef, params.auditEntry);
  });
}

export async function pushAuditEntryToFirestore(entry: AuditLogEntry): Promise<void> {
  const clients = getLiveFirebaseClients();
  if (!clients) return;
  await setDoc(doc(clients.db, 'auditLog', entry.logId), entry);
}
