/**
 * Cloudflare Workers free-tier dispatch logic endpoint (100k req/day pooled, 10 ms CPU).
 * Reuses pure triage and Hungarian assignment helpers with zero paid APIs.
 */
import { evaluateTriage } from '../src/lib/triage';
import { assignSimultaneousIncidents } from '../src/lib/hungarian';
import type { AppIncident, DispatchUnit, HazardFlags, RoadClosure, TriageAnswers } from '../src/types/domain';

export interface Env {
  ALLOWED_ORIGIN?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = env.ALLOWED_ORIGIN ?? '*';
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return Response.json(
        { ok: true, simulation: true, service: 'lifeline-dispatch-worker' },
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
