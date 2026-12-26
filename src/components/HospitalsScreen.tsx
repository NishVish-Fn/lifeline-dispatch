import { STALE_READINESS_MAX_MINUTES } from '../lib/geo';
import type { PreArrivalOffer } from '../lib/hospitalWorkflow';
import type { Hospital, TraumaLevel } from '../types/domain';

interface HospitalsScreenProps {
  hospitals: Hospital[];
  restrictedHospitalId?: string;
  preArrivalOffers: PreArrivalOffer[];
  nowMs: number;
  onUpdateHospital: (hospitalId: string, patch: Partial<Hospital>, reason: string) => void;
  onRespondPreArrival: (hospitalId: string, decision: 'accepted' | 'declined') => void;
  onSendTestPreArrival: () => void;
}

export function HospitalsScreen({
  hospitals,
  restrictedHospitalId,
  preArrivalOffers,
  nowMs,
  onUpdateHospital,
  onRespondPreArrival,
  onSendTestPreArrival
}: HospitalsScreenProps) {
  const visibleHospitals = restrictedHospitalId
    ? hospitals.filter((h) => h.hospitalId === restrictedHospitalId)
    : hospitals;

  const visibleOffers = restrictedHospitalId
    ? preArrivalOffers.filter((o) => o.hospitalId === restrictedHospitalId)
    : preArrivalOffers;

  return (
    <div className="page-container">
      {restrictedHospitalId && (
        <div className="alert-box alert-box-navy" style={{ marginBottom: 12 }}>
          <strong>Hospital staff restricted view:</strong> Showing readiness and pre-arrival alerts only for your assigned facility ({restrictedHospitalId}).
        </div>
      )}

      {/* Pre-arrival alert inbox (60 s countdown) */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Pre-arrival alert inbox (60 s reply window)</h2>
          {!restrictedHospitalId && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onSendTestPreArrival}>
              Send D1 pre-arrival alert
            </button>
          )}
        </div>
        <div className="panel-card-body">
          {visibleOffers.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12.5, color: '#4a535e' }}>
              No active pre-arrival alerts. Dispatchers can send a simulated alert with case type, triage answers, and ETA. On decline or 60 s timeout, the next suitable hospital is offered automatically.
            </p>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Hospital</th>
                    <th>Case Summary &amp; Triage</th>
                    <th>ETA</th>
                    <th>Status / Countdown</th>
                    <th>Response</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOffers.map((offer, idx) => {
                    const remaining = Math.max(0, Math.ceil((offer.expiresAt - nowMs) / 1000));
                    return (
                      <tr key={`${offer.hospitalId}-${idx}`}>
                        <td><strong>{offer.hospitalName}</strong></td>
                        <td>{offer.caseSummary}</td>
                        <td className="tabular">{offer.etaMinutes.toFixed(1)} min</td>
                        <td>
                          <span
                            className={`badge ${
                              offer.status === 'accepted'
                                ? 'badge-green'
                                : offer.status === 'pending'
                                  ? 'badge-amber'
                                  : 'badge-red'
                            }`}
                          >
                            {offer.status === 'pending' ? `Pending (${remaining} s left)` : offer.status}
                          </span>
                        </td>
                        <td>
                          {offer.status === 'pending' ? (
                            <div className="action-row">
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => onRespondPreArrival(offer.hospitalId, 'accepted')}
                              >
                                Accept
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger-outline btn-sm"
                                onClick={() => onRespondPreArrival(offer.hospitalId, 'declined')}
                              >
                                Decline
                              </button>
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Editable hospital readiness table */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Trauma-care readiness (all simulated; &gt;30 min treated as unconfirmed)</h2>
        </div>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Facility</th>
                <th>Level</th>
                <th>ED Beds (Free / Total / Resv)</th>
                <th>ICU / Vent</th>
                <th>Capabilities</th>
                <th>Accepting</th>
                <th>Last Updated</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleHospitals.map((h) => {
                const ageMin = Math.max(0, Math.round((nowMs - h.readinessUpdatedAt) / 60000));
                const stale = ageMin > STALE_READINESS_MAX_MINUTES;
                const free = Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds);
                return (
                  <tr key={h.hospitalId}>
                    <td>
                      <strong>{h.name}</strong>
                      <div style={{ fontSize: 11.5, color: '#4a535e' }}>{h.zone}</div>
                    </td>
                    <td>
                      <select
                        className="select-inline"
                        value={h.traumaLevel}
                        aria-label={`Trauma level for ${h.shortName}`}
                        onChange={(e) =>
                          onUpdateHospital(
                            h.hospitalId,
                            { traumaLevel: e.target.value as TraumaLevel, readinessUpdatedAt: Date.now() },
                            `Updated trauma level to ${e.target.value}.`
                          )
                        }
                      >
                        <option value="L1">L1</option>
                        <option value="L2">L2</option>
                        <option value="L3">L3</option>
                        <option value="CLINIC">CLINIC</option>
                      </select>
                    </td>
                    <td className="tabular">
                      <strong>{free}</strong> /{' '}
                      <input
                        type="number"
                        min={0}
                        max={40}
                        className="select-inline"
                        style={{ width: 54 }}
                        aria-label={`Emergency beds for ${h.shortName}`}
                        value={h.emergencyBeds}
                        onChange={(e) =>
                          onUpdateHospital(
                            h.hospitalId,
                            { emergencyBeds: Math.max(0, Number(e.target.value)), readinessUpdatedAt: Date.now() },
                            `Updated emergency beds to ${e.target.value}.`
                          )
                        }
                      />{' '}
                      (resv {h.reservedEmergencyBeds})
                    </td>
                    <td className="tabular">
                      <input
                        type="number"
                        min={0}
                        max={30}
                        className="select-inline"
                        style={{ width: 48 }}
                        aria-label={`ICU beds for ${h.shortName}`}
                        value={h.icuBeds}
                        onChange={(e) =>
                          onUpdateHospital(
                            h.hospitalId,
                            { icuBeds: Math.max(0, Number(e.target.value)), readinessUpdatedAt: Date.now() },
                            `Updated ICU beds to ${e.target.value}.`
                          )
                        }
                      />{' '}
                      /{' '}
                      <input
                        type="number"
                        min={0}
                        max={30}
                        className="select-inline"
                        style={{ width: 48 }}
                        aria-label={`Ventilators for ${h.shortName}`}
                        value={h.ventilators}
                        onChange={(e) =>
                          onUpdateHospital(
                            h.hospitalId,
                            { ventilators: Math.max(0, Number(e.target.value)), readinessUpdatedAt: Date.now() },
                            `Updated ventilators to ${e.target.value}.`
                          )
                        }
                      />
                    </td>
                    <td>
                      <div className="queue-flags">
                        {(
                          [
                            ['hasNeurosurgery', 'Neuro'],
                            ['hasOrthopaedics', 'Ortho'],
                            ['hasCT', 'CT'],
                            ['hasBlood', 'Blood'],
                            ['hasSurgery', 'Surgery'],
                            ['canResuscitate', 'Resus']
                          ] as const
                        ).map(([key, label]) => (
                          <label key={key} className={`checkbox-chip ${h[key] ? '' : 'is-checked'}`} style={{ padding: '2px 5px', fontSize: 11 }}>
                            <input
                              type="checkbox"
                              checked={h[key]}
                              onChange={(e) =>
                                onUpdateHospital(
                                  h.hospitalId,
                                  { [key]: e.target.checked, readinessUpdatedAt: Date.now() },
                                  `Set ${label} to ${e.target.checked}.`
                                )
                              }
                            />
                            {label}
                          </label>
                        ))}
                      </div>
                    </td>
                    <td>
                      <label className="checkbox-chip" style={{ padding: '3px 7px' }}>
                        <input
                          type="checkbox"
                          checked={h.accepting}
                          onChange={(e) =>
                            onUpdateHospital(
                              h.hospitalId,
                              { accepting: e.target.checked, readinessUpdatedAt: Date.now() },
                              `Set accepting to ${e.target.checked}.`
                            )
                          }
                        />
                        {h.accepting ? 'Accepting' : 'Paused'}
                      </label>
                    </td>
                    <td>
                      <span className={`badge ${stale ? 'badge-amber' : 'badge-green'}`}>
                        {ageMin} min ago {stale ? '(Unconfirmed)' : ''}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() =>
                          onUpdateHospital(
                            h.hospitalId,
                            { readinessUpdatedAt: Date.now() },
                            'Staff confirmed readiness status.'
                          )
                        }
                      >
                        Confirm now
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
