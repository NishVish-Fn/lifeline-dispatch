/**
 * Cloudflare Workers free-tier dispatch & Android APK ingestion endpoint
 * (100k req/day pooled, 10 ms CPU). Zero paid APIs.
 *
 * Supports:
 * - GET  /health
 * - POST /notify            (exact endpoint called by FcmWorkerAlertSender.kt in com.lifeline.poc APK)
 * - POST /api/incidents     (ingests normalized or raw APK incidents)
 * - GET  /api/incidents     (returns recent buffered incidents for web control room)
 * - POST /api/triage        (pure triage calculation)
 * - POST /api/optimize      (Hungarian multi-incident assignment)
 */
import { normalizeAppIncident, type RawApkIncidentPayload } from '../src/lib/appContract';
import { assignSimultaneousIncidents } from '../src/lib/hungarian';
import { EMPTY_TRIAGE_ANSWERS, evaluateTriage } from '../src/lib/triage';
import type { AppIncident, DispatchUnit, HazardFlags, RoadClosure, TriageAnswers } from '../src/types/domain';

export interface Env {
  ALLOWED_ORIGIN?: string;
  WORKER_SHARED_SECRET?: string;
}

// Ephemeral in-isolate buffer (persists across warm Worker invocations; pair with Firestore for durable storage)
const recentIncidents: AppIncident[] = [];
const rateLimitBuckets = new Map<string, number[]>();

function isRateLimited(key: string, now: number): boolean {
  const hits = (rateLimitBuckets.get(key) ?? []).filter((t) => now - t < 60_000);
  hits.push(now);
  rateLimitBuckets.set(key, hits);
  return hits.length > 15;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = env.ALLOWED_ORIGIN ?? '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Lifeline-Key'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return Response.json(
        { ok: true, simulation: true, service: 'lifeline-dispatch-worker', bufferedIncidents: recentIncidents.length },
        { headers: cors }
      );
    }

    // Exact endpoint expected by com.lifeline.poc FcmWorkerAlertSender.kt
    if (request.method === 'POST' && (url.pathname === '/notify' || url.pathname === '/api/incidents')) {
      try {
        const body = (await request.json()) as RawApkIncidentPayload & { recipientUserIds?: string[] };
        if (!body?.incidentId) {
          return Response.json({ ok: false, error: 'incidentId is required' }, { status: 400, headers: cors });
        }

        const now = Date.now();
        const actorKey = body.userId ?? request.headers.get('CF-Connecting-IP') ?? 'anonymous';
        const rateFlagged = isRateLimited(actorKey, now);

        const normalized = normalizeAppIncident(body, now);
        const triage = evaluateTriage(normalized, EMPTY_TRIAGE_ANSWERS, {
          fire: false,
          entrapment: false,
          hazard: false
        });

        const existingIdx = recentIncidents.findIndex((i) => i.incidentId === normalized.incidentId);
        if (existingIdx >= 0) recentIncidents[existingIdx] = normalized;
        else recentIncidents.unshift(normalized);
        if (recentIncidents.length > 50) recentIncidents.length = 50;

        return Response.json(
          {
            ok: true,
            simulation: true,
            status: 'PROVIDER_ACCEPTED',
            messageId: `wk-${normalized.incidentId}-${now}`,
            rateFlagged,
            normalizedIncident: normalized,
            recommendedLevel: triage.level,
            recipientCount: body.recipientUserIds?.length ?? 0
          },
          { status: 200, headers: cors }
        );
      } catch (err) {
        return Response.json(
          { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON payload' },
          { status: 400, headers: cors }
        );
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/incidents') {
      return Response.json(
        { ok: true, simulation: true, incidents: recentIncidents },
        { headers: cors }
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/triage') {
      const body = (await request.json()) as {
        incident: AppIncident;
        answers: TriageAnswers;
        hazards: HazardFlags;
      };
      return Response.json(evaluateTriage(body.incident, body.answers, body.hazards), { headers: cors });
    }

    if (request.method === 'POST' && url.pathname === '/api/optimize') {
      const body = (await request.json()) as {
        jobs: Array<{ incident: AppIncident; level: 'D1' | 'D2' | 'D3'; waitMinutes: number }>;
        units: DispatchUnit[];
        closures?: RoadClosure[];
        nowMs?: number;
      };
      const assignments = assignSimultaneousIncidents(
        body.jobs,
        body.units,
        body.closures ?? [],
        body.nowMs ?? Date.now()
      );
      return Response.json({ simulation: true, assignments }, { headers: cors });
    }

    return Response.json({ error: 'Not found' }, { status: 404, headers: cors });
  }
};
