import { useState } from 'react';
import { FRESH_LOCATION_MAX_SECONDS, formatAge } from '../lib/geo';
import type { DispatchUnit, UnitStatus, UnitType } from '../types/domain';

interface UnitsScreenProps {
  units: DispatchUnit[];
  nowMs: number;
  onUpdateUnitStatus: (unitId: string, status: UnitStatus) => void;
  onRefreshUnitGps: (unitId: string) => void;
  onSimulateFailure: (unitId: string, reason: 'declined' | 'timeout_30s' | 'breakdown' | 'offline') => void;
  onAddUnit: (unit: DispatchUnit) => void;
}

export function UnitsScreen({
  units,
  nowMs,
  onUpdateUnitStatus,
  onRefreshUnitGps,
  onSimulateFailure,
  onAddUnit
}: UnitsScreenProps) {
  const [callSign, setCallSign] = useState('AMB-A4 (ALS)');
  const [type, setType] = useState<UnitType>('AMBULANCE_ALS');
  const [homeZone, setHomeZone] = useState('West Bengaluru');

  const handleCreate = () => {
    if (!callSign.trim()) return;
    onAddUnit({
      unitId: `SIM-${Math.floor(100 + Math.random() * 899)}`,
      callSign: callSign.trim(),
      type,
      label: `Fictional ${type} unit (${homeZone})`,
      capabilities: type === 'AMBULANCE_ALS' ? ['ALS', 'Defibrillator'] : ['Support'],
      latitude: 12.971 + (Math.random() - 0.5) * 0.04,
      longitude: 77.594 + (Math.random() - 0.5) * 0.04,
      locationUpdatedAt: Date.now(),
      status: 'available',
      activeIncidentId: null,
      homeZone: homeZone.trim() || 'Bengaluru',
      fictional: true,
      volunteerConsent: type === 'VOLUNTEER'
    });
  };

  return (
    <div className="page-container">
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Simulated fleet &amp; unit management ({units.length} units)</h2>
        </div>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Unit / Call Sign</th>
                <th>Type &amp; Zone</th>
                <th>Status</th>
                <th>Active Incident</th>
                <th>GPS Age</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {units.map((u) => {
                const ageSec = Math.max(0, Math.round((nowMs - u.locationUpdatedAt) / 1000));
                const stale = ageSec > FRESH_LOCATION_MAX_SECONDS;
                return (
                  <tr key={u.unitId}>
                    <td>
                      <strong>{u.callSign}</strong>
                      <div style={{ fontSize: 11.5, color: '#4a535e' }}>{u.label}</div>
                    </td>
                    <td>
                      {u.type}
                      <div style={{ fontSize: 11.5, color: '#4a535e' }}>{u.homeZone}</div>
                    </td>
                    <td>
                      <select
                        className="select-inline"
                        value={u.status}
                        aria-label={`Status for ${u.callSign}`}
                        onChange={(e) => onUpdateUnitStatus(u.unitId, e.target.value as UnitStatus)}
                      >
                        <option value="available">available</option>
                        <option value="assigned">assigned</option>
                        <option value="en_route">en_route</option>
                        <option value="on_scene">on_scene</option>
                        <option value="transporting">transporting</option>
                        <option value="offline">offline</option>
                      </select>
                    </td>
                    <td className="tabular">{u.activeIncidentId ?? '—'}</td>
                    <td>
                      <span className={`badge ${stale ? 'badge-amber' : 'badge-green'}`}>
                        {formatAge(ageSec)} {stale ? '(STALE)' : '(Fresh)'}
                      </span>
                    </td>
                    <td>
                      <div className="action-row">
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => onRefreshUnitGps(u.unitId)}>
                          Refresh GPS
                        </button>
                        {u.activeIncidentId && (
                          <button
                            type="button"
                            className="btn btn-danger-outline btn-sm"
                            onClick={() => onSimulateFailure(u.unitId, 'breakdown')}
                          >
                            Breakdown / reassign
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Add fictional demo unit</h2>
        </div>
        <div className="panel-card-body">
          <div className="form-grid">
            <div>
              <label className="field-label" htmlFor="new-unit-cs">Call sign</label>
              <input
                id="new-unit-cs"
                className="text-input"
                value={callSign}
                onChange={(e) => setCallSign(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="new-unit-type">Type</label>
              <select
                id="new-unit-type"
                className="select-input"
                value={type}
                onChange={(e) => setType(e.target.value as UnitType)}
              >
                <option value="AMBULANCE_ALS">AMBULANCE_ALS</option>
                <option value="AMBULANCE_BLS">AMBULANCE_BLS</option>
                <option value="POLICE">POLICE</option>
                <option value="FIRE_RESCUE">FIRE_RESCUE</option>
                <option value="VOLUNTEER">VOLUNTEER (consenting)</option>
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="new-unit-zone">Home zone</label>
              <input
                id="new-unit-zone"
                className="text-input"
                value={homeZone}
                onChange={(e) => setHomeZone(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
              <button type="button" className="btn btn-primary" onClick={handleCreate}>
                Add simulated unit
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
