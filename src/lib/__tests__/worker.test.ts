import { describe, expect, it } from 'vitest';
import worker from '../../../cloudflare/worker';

describe('Cloudflare Worker APK & Dispatch endpoints', () => {
  it('accepts com.lifeline.poc FcmWorkerAlertSender POST /notify and lists it via /api/incidents', async () => {
    const req = new Request('https://worker.example/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        incidentId: 'INC-APK-LIVE-01',
        userId: 'uid-rider-99',
        recipientUserIds: ['contact-1', 'contact-2'],
        score: 91,
        priority: 'CRITICAL',
        userResponse: 'NO_RESPONSE_AFTER_COUNTDOWN',
        deliveryStatus: 'ALERT_QUEUED',
        eventTimestampIso: '2026-12-26T12:30:00.000Z',
        escalationTimestampIso: '2026-12-26T12:30:20.000Z',
        latitude: 12.9716,
        longitude: 77.5946,
        locationAccuracyMeters: 8.0,
        locationTimestampEpochMs: Date.parse('2026-12-26T12:30:19.000Z'),
        reasonCodes: ['HIGH_G_IMPACT', 'GPS_SPEED_DROP_TO_STOP']
      })
    });

    const res = await worker.fetch(req, { ALLOWED_ORIGIN: '*' });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      status: string;
      recommendedLevel: string;
      recipientCount: number;
      normalizedIncident: { incidentId: string; userResponse: string; state: string };
    };
    expect(data.ok).toBe(true);
    expect(data.status).toBe('PROVIDER_ACCEPTED');
    expect(data.recommendedLevel).toBe('D1');
    expect(data.recipientCount).toBe(2);
    expect(data.normalizedIncident.userResponse).toBe('NO_RESPONSE');
    expect(data.normalizedIncident.state).toBe('ESCALATED');

    const listRes = await worker.fetch(new Request('https://worker.example/api/incidents'), {
      ALLOWED_ORIGIN: '*'
    });
    const listData = (await listRes.json()) as { incidents: Array<{ incidentId: string }> };
    expect(listData.incidents.some((i) => i.incidentId === 'INC-APK-LIVE-01')).toBe(true);
  });
});
