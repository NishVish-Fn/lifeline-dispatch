import { useState } from 'react';
import { getFirebaseEnvConfig } from '../lib/firebaseConfig';
import { signInLiveUser } from '../lib/firebaseLive';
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
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const fb = getFirebaseEnvConfig();

  const chosen = DEMO_ACCOUNTS.find((a) => a.user.uid === selectedUid) ?? DEMO_ACCOUNTS[0];

  const handleLiveAuth = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const uid = await signInLiveUser(email.trim(), password);
      onSignIn({
        uid,
        displayName: email.trim(),
        role: chosen.user.role,
        unitId: chosen.user.unitId,
        hospitalId: chosen.user.hospitalId
      });
    } catch (e) {
      setAuthError(e instanceof Error ? e.message : 'Firebase Auth sign-in failed');
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <section className="login-card" aria-label="Sign in to LIFELINE Dispatch">
        <h2 style={{ marginTop: 0, color: '#162e51' }}>Sign in — LIFELINE Dispatch (POC)</h2>
        <p style={{ fontSize: 13, color: '#4a535e', marginTop: 4 }}>
          One responsive website for dispatchers, responders, and hospital staff behind role-based access control.
          Each role sees only the patient data it needs.
        </p>

        <div className="alert-box alert-box-amber">
          <strong>{fb.configured ? 'Live Firebase Spark Auth Ready' : 'Zero-Account Local Mode Active'}:</strong>{' '}
          {fb.configured
            ? `Connected to Firebase project "${fb.projectId}". Sign in with Firebase Auth credentials or enter a POC demo role below.`
            : 'No Firebase or Cloudflare accounts required. Local /notify relay, multi-tab BroadcastChannel sync, OSRM road routing, and OSM tiles all run with zero sign-ups.'}
        </div>

        {fb.configured && (
          <div style={{ border: '1px solid #bcc5d0', padding: 12, marginBottom: 14, background: '#f8fafc', borderRadius: 2 }}>
            <div className="field-label">Firebase Auth Sign-In (Production / Live Project)</div>
            {authError && <div className="alert-box alert-box-red">{authError}</div>}
            <div className="form-grid" style={{ marginBottom: 8 }}>
              <input
                type="email"
                className="text-input"
                placeholder="Dispatcher / Staff email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <input
                type="password"
                className="text-input"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button type="button" className="btn btn-primary" disabled={authBusy || !email || !password} onClick={() => void handleLiveAuth()}>
                {authBusy ? 'Signing in…' : 'Sign in via Firebase'}
              </button>
            </div>
          </div>
        )}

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
