import type { RoadClosure, RouteEstimate } from '../types/domain';
import { estimateStraightLineRoute } from './geo';
import { isRouteAffectedByClosure } from './recommend';

export interface RouteOptions {
  closures: RoadClosure[];
  trafficFactor: number;
  weatherFactor: number;
  routingServiceDown?: boolean;
  provider?: 'auto' | 'osrm' | 'ors' | 'fallback';
  previousRoute?: RouteEstimate | null;
  /** Minimum ETA improvement (minutes) required to switch away from previous route (prevents flapping) */
  antiFlapMinGainMinutes?: number;
  priority?: 'high' | 'normal';
}

const routeCache = new Map<string, { value: RouteEstimate; savedAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000;
const STORAGE_KEY = 'lifeline_route_cache_v1';
let lastExternalCallMs = 0;

function makeCacheKey(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  closures: RoadClosure[],
  trafficFactor: number,
  weatherFactor: number
): string {
  const closureSig = closures
    .filter((c) => c.active)
    .map((c) => c.id)
    .sort()
    .join(',');
  return [
    fromLat.toFixed(4),
    fromLng.toFixed(4),
    toLat.toFixed(4),
    toLng.toFixed(4),
    trafficFactor.toFixed(2),
    weatherFactor.toFixed(2),
    closureSig
  ].join('|');
}

function hydrateCacheFromStorage(): void {
  if (typeof window === 'undefined' || routeCache.size > 0) return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { value: RouteEstimate; savedAt: number }>;
    for (const [k, v] of Object.entries(parsed)) {
      if (Date.now() - v.savedAt < CACHE_TTL_MS) {
        routeCache.set(k, v);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

function persistCache(): void {
  if (typeof window === 'undefined') return;
  try {
    const obj: Record<string, { value: RouteEstimate; savedAt: number }> = {};
    const entries = Array.from(routeCache.entries()).slice(-120);
    for (const [k, v] of entries) {
      obj[k] = v;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore quota errors
  }
}

export function clearRouteCache(): void {
  routeCache.clear();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

/**
 * Pure route anti-flap comparator.
 * Returns the previous route unless a road closure blocks it or the new route is meaningfully faster.
 */
export function selectStableRoute(
  candidate: RouteEstimate,
  previousRoute: RouteEstimate | null | undefined,
  previousBlockedByClosure: boolean,
  antiFlapMinGainMinutes = 1.2
): { route: RouteEstimate; switched: boolean; reason: string } {
  if (!previousRoute) {
    return { route: candidate, switched: true, reason: 'Initial route calculated.' };
  }
  if (previousBlockedByClosure) {
    return {
      route: candidate,
      switched: true,
      reason: 'Re-routed because previous path is blocked by an active road closure.'
    };
  }
  const gain = previousRoute.etaMinutes - candidate.etaMinutes;
  if (gain >= antiFlapMinGainMinutes) {
    return {
      route: candidate,
      switched: true,
      reason: `Re-routed: ${gain.toFixed(1)} min faster (exceeds ${antiFlapMinGainMinutes} min anti-flap threshold).`
    };
  }
  return {
    route: previousRoute,
    switched: false,
    reason: `Kept existing route to prevent flapping (difference ${gain.toFixed(1)} min < ${antiFlapMinGainMinutes} min threshold).`
  };
}

/**
 * Synchronous deterministic route estimate used by the optimizer, simulation tick, and fallback mode.
 * Applies closure detours, traffic/weather multipliers, and anti-flap stability.
 */
export function computeRouteSync(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  options: RouteOptions
): RouteEstimate {
  const base = estimateStraightLineRoute(
    fromLat,
    fromLng,
    toLat,
    toLng,
    options.trafficFactor,
    options.weatherFactor
  );
  const closure = isRouteAffectedByClosure(fromLat, fromLng, toLat, toLng, options.closures);
  const candidate: RouteEstimate = closure
    ? {
        ...base,
        distanceKm: Number((base.distanceKm * 1.45).toFixed(2)),
        etaMinutes: Number((base.etaMinutes * 1.55).toFixed(1)),
        note: `Straight-line fallback with detour around closure: ${closure.label}.`
      }
    : base;

  const { route } = selectStableRoute(
    candidate,
    options.previousRoute,
    Boolean(closure && options.previousRoute),
    options.antiFlapMinGainMinutes ?? 1.2
  );
  return route;
}

/**
 * Async road-routing fetcher honoring OSRM public demo rate limits (<= 1 req/s) and caching.
 * Falls back cleanly to clearly labelled straight-line estimates on errors, timeouts, or outages.
 */
export async function fetchRoadRoute(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  options: RouteOptions
): Promise<RouteEstimate> {
  if (options.routingServiceDown || options.provider === 'fallback') {
    const fb = computeRouteSync(fromLat, fromLng, toLat, toLng, options);
    return {
      ...fb,
      source: 'straight-line-fallback',
      note: 'Routing service unavailable — straight-line estimate (fallback).'
    };
  }

  hydrateCacheFromStorage();
  const key = makeCacheKey(
    fromLat,
    fromLng,
    toLat,
    toLng,
    options.closures,
    options.trafficFactor,
    options.weatherFactor
  );
  const cached = routeCache.get(key);
  if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
    return { ...cached.value, source: 'cached' };
  }

  const closure = isRouteAffectedByClosure(fromLat, fromLng, toLat, toLng, options.closures);
  const now = Date.now();
  // Enforce <= 1 req/s for public OSRM demo server compliance
  if (now - lastExternalCallMs < 1050) {
    return computeRouteSync(fromLat, fromLng, toLat, toLng, options);
  }
  lastExternalCallMs = now;

  const orsKey =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_ORS_API_KEY as string | undefined)
      : undefined;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);

    if (orsKey && (options.provider === 'ors' || options.provider === 'auto' || !options.provider)) {
      const resp = await fetch('https://api.openrouteservice.org/v2/directions/driving-car/geojson', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: orsKey
        },
        body: JSON.stringify({
          coordinates: [
            [fromLng, fromLat],
            [toLng, toLat]
          ]
        })
      });
      clearTimeout(timer);
      if (resp.ok) {
        const data = (await resp.json()) as {
          features?: Array<{
            properties: { summary: { distance: number; duration: number } };
            geometry: { coordinates: Array<[number, number]> };
          }>;
        };
        const feat = data.features?.[0];
        if (feat) {
          const detourMult = closure ? 1.35 : 1.0;
          const result: RouteEstimate = {
            distanceKm: Number(((feat.properties.summary.distance / 1000) * detourMult).toFixed(2)),
            etaMinutes: Number(
              ((feat.properties.summary.duration / 60) * options.trafficFactor * options.weatherFactor * detourMult).toFixed(1)
            ),
            source: 'ors',
            coordinates: feat.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
            note: closure ? `Road closure penalty applied: ${closure.label}.` : 'openrouteservice road route.'
          };
          routeCache.set(key, { value: result, savedAt: Date.now() });
          persistCache();
          return result;
        }
      }
    } else {
      const url = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const data = (await resp.json()) as {
          routes?: Array<{
            distance: number;
            duration: number;
            geometry: { coordinates: Array<[number, number]> };
          }>;
        };
        const r = data.routes?.[0];
        if (r) {
          const detourMult = closure ? 1.35 : 1.0;
          const result: RouteEstimate = {
            distanceKm: Number(((r.distance / 1000) * detourMult).toFixed(2)),
            etaMinutes: Number(
              ((r.duration / 60) * options.trafficFactor * options.weatherFactor * detourMult).toFixed(1)
            ),
            source: 'osrm',
            coordinates: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
            note: closure
              ? `OSRM demo route with simulated closure penalty: ${closure.label}.`
              : 'OSRM public demo route (cached; no SLA).'
          };
          routeCache.set(key, { value: result, savedAt: Date.now() });
          persistCache();
          return result;
        }
      }
    }
  } catch {
    // Clean fallback below
  }

  return computeRouteSync(fromLat, fromLng, toLat, toLng, options);
}

// Priority queue ensuring <= 1 external request per 1.08 s (strict OSRM public demo compliance)
// Active ambulance/police routes (`high`) jump ahead of background traffic corridor geometry (`normal`).
interface QueuedTask {
  priority: 'high' | 'normal';
  run: () => Promise<void>;
}
const pendingTasks: QueuedTask[] = [];
let drainingQueue = false;

async function drainQueue(): Promise<void> {
  if (drainingQueue) return;
  drainingQueue = true;
  try {
    while (pendingTasks.length > 0) {
      const highIdx = pendingTasks.findIndex((t) => t.priority === 'high');
      const task = pendingTasks.splice(highIdx >= 0 ? highIdx : 0, 1)[0];
      const waitMs = Math.max(0, 1080 - (Date.now() - lastExternalCallMs));
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      await task.run();
    }
  } finally {
    drainingQueue = false;
  }
}

export function fetchRoadRouteQueued(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  options: RouteOptions
): Promise<RouteEstimate> {
  if (options.routingServiceDown || options.provider === 'fallback') {
    return Promise.resolve({
      ...computeRouteSync(fromLat, fromLng, toLat, toLng, options),
      source: 'straight-line-fallback',
      note: 'Routing service unavailable — straight-line estimate (fallback).'
    });
  }

  hydrateCacheFromStorage();
  const key = makeCacheKey(
    fromLat,
    fromLng,
    toLat,
    toLng,
    options.closures,
    options.trafficFactor,
    options.weatherFactor
  );
  const cached = routeCache.get(key);
  if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
    return Promise.resolve({ ...cached.value, source: 'cached' });
  }

  return new Promise<RouteEstimate>((resolve, reject) => {
    pendingTasks.push({
      priority: options.priority ?? 'normal',
      run: async () => {
        try {
          const result = await fetchRoadRoute(fromLat, fromLng, toLat, toLng, options);
          resolve(result);
        } catch (err) {
          reject(err);
        }
      }
    });
    void drainQueue();
  });
}
