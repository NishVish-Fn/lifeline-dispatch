import { useState } from 'react';
import { getFirebaseEnvConfig } from '../lib/firebaseConfig';
import type { UserRole } from '../types/domain';

export interface SessionUser {
  uid: string;
  displayName: string;
  role: UserRole;
  unitId?: string;
  hospitalId?: string;
}

interface LoginScreenProps {
  onSignIn: (user: SessionUser) => void;
}

const DEMO_ACCOUNTS: Array<{ user: SessionUser; summary: string; access: string }> = [
  {
    user: { uid: 'disp-01', displayName: 'Meera Nair', role: 'dispatcher' },
    summary: 'Primary Dispatcher — Control Room',
    access: 'Sees live queue, map, Hungarian optimizer, units, hospitals, simulator, metrics, and audit log.'
  },
  {
    user: { uid: 'disp-02', displayName: 'Arvind Rao', role: 'backup_dispatcher' },
    summary: 'Backup Dispatcher — Escalation Desk',
    access: 'Receives 30 s unconfirmed D1 escalation alerts; full dispatch & override permissions.'
  },
  {
    user: { uid: 'resp-amb-a1', displayName: 'Rakesh Kumar', role: 'responder', unitId: 'AMB-A1' },
    summary: 'First Responder — AMB-A1 (ALS)',
    access: 'Restricted view: sees only assigned case, mobile triage buttons, offline update queue, and checklist.'
  },
  {
    user: {
      uid: 'hosp-01',
      displayName: 'Dr. Kavita Sharma',
      role: 'hospital',
      hospitalId: 'HOSP-DEMO-01'
    },
    summary: 'Hospital Staff — Indiranagar Civic Trauma (Demo)',
    access: 'Restricted view: manages own readiness/beds and pre-arrival alert inbox (60 s accept/decline).'
  }
];

export function LoginScreen({ onSignIn }: LoginScreenProps) {
  const [selectedUid, setSelectedUid] = useState(DEMO_ACCOUNTS[0].user.uid);
  const fb = getFirebaseEnvConfig();

  const chosen = DEMO_ACCOUNTS.find((a) => a.user.uid === selectedUid) ?? DEMO_ACCOUNTS[0];

  return (
    <div className="login-wrap">
      <section className="login-card" aria-label="Sign in to LIFELINE Dispatch">
        <h2 style={{ marginTop: 0, color: '#162e51' }}>Sign in — LIFELINE Dispatch (POC)</h2>
        <p style={{ fontSize: 13, color: '#4a535e', marginTop: 4 }}>
          One responsive website for dispatchers, responders, and hospital staff behind role-based access control.
          Each role sees only the patient data it needs.
        </p>

        <div className="alert-box alert-box-amber">
          <strong>Simulation authentication:</strong>{' '}
          {fb.configured
            ? `Firebase Spark project (${fb.projectId}) detected. Local demo accounts are also enabled for POC testing.`
            : 'No VITE_FIREBASE_* environment variables configured. Running in local simulation mode — not connected to live Firebase Auth/Firestore.'}
        </div>

        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend className="field-label">Select a demo role to enter:</legend>
          <div className="role-option-grid">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.user.uid}
                type="button"
                className={`role-option ${selectedUid === acct.user.uid ? 'is-selected' : ''}`}
                onClick={() => setSelectedUid(acct.user.uid)}
              >
                <div style={{ fontWeight: 700, color: '#162e51' }}>{acct.summary}</div>
                <div style={{ fontSize: 12, marginTop: 2, fontWeight: 600 }}>{acct.user.displayName}</div>
                <div style={{ fontSize: 11.5, color: '#4a535e', marginTop: 4 }}>{acct.access}</div>
              </button>
            ))}
          </div>
        </fieldset>

        <div className="action-row" style={{ marginTop: 12, justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#4a535e' }}>
            Security policy: citizen `user` accounts cannot elevate to staff roles (see `firestore.rules`).
          </span>
          <button type="button" className="btn btn-primary" onClick={() => onSignIn(chosen.user)}>
            Sign in as {chosen.user.role.replace('_', ' ')}
          </button>
        </div>
      </section>
    </div>
  );
}
