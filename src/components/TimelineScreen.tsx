import { useState } from 'react';
import type { AuditLogEntry } from '../types/domain';

interface TimelineScreenProps {
  auditLog: AuditLogEntry[];
}

export function TimelineScreen({ auditLog }: TimelineScreenProps) {
  const [search, setSearch] = useState('');

  const filtered = auditLog.filter((entry) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.action.toLowerCase().includes(q) ||
      entry.reason.toLowerCase().includes(q) ||
      (entry.incidentId ?? '').toLowerCase().includes(q) ||
      entry.actorName.toLowerCase().includes(q)
    );
  });

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(auditLog, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lifeline-audit-log-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page-container">
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Immutable audit log &amp; decision timeline ({filtered.length} entries)</h2>
          <div className="action-row">
            <input
              type="search"
              className="select-inline"
              style={{ width: 240 }}
              placeholder="Filter by action, ID, actor, reason"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button type="button" className="btn btn-outline btn-sm" onClick={handleExport}>
              Export JSON
            </button>
          </div>
        </div>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time (IST)</th>
                <th>Action</th>
                <th>Incident</th>
                <th>Who Made It</th>
                <th>Reason</th>
                <th>Inputs Snapshot</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => (
                <tr key={entry.logId}>
                  <td className="tabular">
                    {new Date(entry.timestamp).toLocaleTimeString('en-IN', { hour12: false })}
                  </td>
                  <td><span className="badge badge-navy">{entry.action}</span></td>
                  <td className="tabular">{entry.incidentId ?? '—'}</td>
                  <td>
                    <strong>{entry.actorName}</strong>
                    <div style={{ fontSize: 11, color: '#4a535e' }}>{entry.actorRole}</div>
                  </td>
                  <td>{entry.reason}</td>
                  <td>
                    <code style={{ fontSize: 11, color: '#2e3742' }}>
                      {JSON.stringify(entry.inputs)}
                    </code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
