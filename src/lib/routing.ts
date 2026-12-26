import { spatialTrafficAtCoord } from '../data/trafficCorridors';
import type { RoadClosure, RouteEstimate } from '../types/domain';
import { estimateStraightLineRoute, haversineKm } from './geo';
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
  fromLabel?: string;
  toLabel?: string;
}

export interface RouteCandidate {
  distanceKm: number;
  baseDurationMin: number;
  source: RouteEstimate['source'];
  coordinates: Array<[number, number]>;
  label?: string;
}

const routeCache = new Map<string, { value: RouteEstimate; savedAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000;
const STORAGE_KEY = 'lifeline_route_cache_v3';
const FETCH_TIMEOUT_MS = 5000;
const OSRM_MIN_INTERVAL_MS = 1080;
let lastExternalCallMs = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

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
 * Checks every polyline segment against active road closure circles.
 */
export function polylineHitsClosure(
  coords: Array<[number, number]>,
  closures: RoadClosure[]
): RoadClosure | null {
  if (coords.length < 2) return null;
  for (let i = 0; i < coords.length - 1; i++) {
    const hit = isRouteAffectedByClosure(
      coords[i][0],
      coords[i][1],
      coords[i + 1][0],
      coords[i + 1][1],
      closures
    );
    if (hit) return hit;
  }
  return null;
}

/**
 * Evaluates a candidate road polyline by integrating travel time segment-by-segment
 * using exact segment distance, spatial simulated traffic, weather multiplier, and road closures.
 */
export function scoreRouteUnderConditions(
  candidate: RouteCandidate,
  _routeKey: string,
  closures: RoadClosure[],
  trafficFactor: number,
  weatherFactor: number
): {
  etaMinutes: number;
  hitClosure: RoadClosure | null;
  heavySegments: number;
  penaltyCost: number;
} {
  const hitClosure = polylineHitsClosure(candidate.coordinates, closures);
  const coords = candidate.coordinates;
  let totalMinutes = 0;
  let heavySegments = 0;

  // Infer free-flow road speed from OSRM's duration or default 38 km/h
  const baseSpeedKmh =
    candidate.baseDurationMin > 0.1
      ? Math.max(22, Math.min(55, (candidate.distanceKm / candidate.baseDurationMin) * 60))
      : 38;

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const segKm = haversineKm(a[0], a[1], b[0], b[1]);
    const midLat = (a[0] + b[0]) / 2;
    const midLng = (a[1] + b[1]) / 2;
    const segT = spatialTrafficAtCoord(midLat, midLng, trafficFactor, weatherFactor);
    if (segT.level === 'heavy' || segT.level === 'severe') {
      heavySegments++;
    }
    const segSpeedKmh = Math.max(5, (baseSpeedKmh * segT.speedFactor) / (trafficFactor * weatherFactor));
    totalMinutes += (segKm / segSpeedKmh) * 60;
  }

  const conditionEta = Number(Math.max(0.5, totalMinutes).toFixed(1));
  const closurePenalty = hitClosure ? 999 : 0;

  return {
    etaMinutes: hitClosure ? Number((conditionEta * 1.6).toFixed(1)) : conditionEta,
    hitClosure,
    heavySegments,
    penaltyCost: conditionEta + closurePenalty
  };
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
 * Scores all candidate road routes under current traffic, weather, and closures,
 * picks the shortest condition-weighted path, and applies anti-flap hysteresis.
 */
export function selectOptimalConditionRoute(
  candidates: RouteCandidate[],
  options: RouteOptions
): RouteEstimate {
  const evaluated = candidates.map((cand, idx) => {
    const key = `${cand.distanceKm.toFixed(2)}-${cand.coordinates.length}-${idx}`;
    const scored = scoreRouteUnderConditions(
      cand,
      key,
      options.closures,
      options.trafficFactor,
      options.weatherFactor
    );
    return { cand, scored };
  });

  evaluated.sort((a, b) => a.scored.penaltyCost - b.scored.penaltyCost);
  const best = evaluated[0];
  const avoidedClosure = evaluated.some((e, idx) => idx > 0 && e.scored.hitClosure !== null) && !best.scored.hitClosure;

  const rejectedAlternatives = evaluated.slice(1).map((e) => ({
    distanceKm: Number(e.cand.distanceKm.toFixed(2)),
    etaMinutes: e.scored.etaMinutes,
    reason: e.scored.hitClosure
      ? `Blocked by closure (${e.scored.hitClosure.label})`
      : `Slower under current traffic/weather (${e.scored.etaMinutes.toFixed(1)} min, ${e.scored.heavySegments} congested segs)`,
    coordinates: e.cand.coordinates
  }));

  const condNote = `Fastest of ${evaluated.length} route option(s): ${best.scored.etaMinutes.toFixed(
    1
  )} min (${best.cand.distanceKm.toFixed(1)} km) under traffic ${options.trafficFactor}x, weather ${options.weatherFactor}x${
    avoidedClosure ? ' — avoided active road closure' : ''
  }.`;

  const bestEstimate: RouteEstimate = {
    distanceKm: Number(best.cand.distanceKm.toFixed(2)),
    etaMinutes: best.scored.etaMinutes,
    source: best.cand.source,
    coordinates: best.cand.coordinates,
    alternativesChecked: evaluated.length,
    avoidedClosure,
    optimizationReason: condNote,
    fromLabel: options.fromLabel,
    toLabel: options.toLabel,
    rejectedAlternatives,
    note: condNote
  };

  if (options.previousRoute) {
    const prevBlocked = Boolean(polylineHitsClosure(options.previousRoute.coordinates, options.closures));
    const stable = selectStableRoute(
      bestEstimate,
      options.previousRoute,
      prevBlocked,
      options.antiFlapMinGainMinutes ?? 1.2
    );
    return {
      ...stable.route,
      optimizationReason: stable.switched ? condNote : stable.reason,
      fromLabel: options.fromLabel ?? stable.route.fromLabel,
      toLabel: options.toLabel ?? stable.route.toLabel
    };
  }

  return bestEstimate;
}

/**
 * Synchronous deterministic route estimate used by optimizer/fallback mode.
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
  const hit = isRouteAffectedByClosure(fromLat, fromLng, toLat, toLng, options.closures);

  // Build straight vs perpendicular closure-avoiding detour candidate so even offline fallback picks a detour
  const candidates: RouteCandidate[] = [
    {
      distanceKm: base.distanceKm,
      baseDurationMin: base.etaMinutes / Math.max(0.5, options.trafficFactor * options.weatherFactor),
      source: 'straight-line-fallback',
      coordinates: base.coordinates
    }
  ];

  if (hit) {
    const dLat = toLat - fromLat;
    const dLng = toLng - fromLng;
    const len = Math.max(1e-6, Math.hypot(dLat, dLng));
    const offsetDeg = (hit.radiusMeters + 320) / 111320;
    const viaLat = hit.latitude + (-dLng / len) * offsetDeg;
    const viaLng = hit.longitude + (dLat / len) * offsetDeg;
    candidates.push({
      distanceKm: Number((base.distanceKm * 1.18).toFixed(2)),
      baseDurationMin: (base.etaMinutes * 1.18) / Math.max(0.5, options.trafficFactor * options.weatherFactor),
      source: 'straight-line-fallback',
      coordinates: [
        [fromLat, fromLng],
        [Number(viaLat.toFixed(5)), Number(viaLng.toFixed(5))],
        [toLat, toLng]
      ]
    });
  }

  return selectOptimalConditionRoute(candidates, options);
}

/**
 * Async road-routing fetcher requesting multiple alternative real routes from OSRM (`alternatives=3`),
 * adding closure-avoidance detour waypoints when needed, scoring every route against live conditions
 * (traffic, weather, closures), and honoring OSRM's <= 1 req/s usage policy + localStorage cache.
 */
export async function fetchRoadRoute(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  options: RouteOptions,
  skipInnerThrottle = false
): Promise<RouteEstimate> {
  if (options.routingServiceDown || options.provider === 'fallback') {
    const fb = computeRouteSync(fromLat, fromLng, toLat, toLng, options);
    return {
      ...fb,
      source: 'straight-line-fallback',
      note: `Routing service unavailable — straight-line estimate (fallback). ${fb.optimizationReason ?? ''}`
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
    return {
      ...cached.value,
      source: 'cached',
      fromLabel: options.fromLabel ?? cached.value.fromLabel,
      toLabel: options.toLabel ?? cached.value.toLabel
    };
  }

  if (!skipInnerThrottle) {
    const now = Date.now();
    if (now - lastExternalCallMs < 1050) {
      return computeRouteSync(fromLat, fromLng, toLat, toLng, options);
    }
  }
  lastExternalCallMs = Date.now();

  const orsKey =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_ORS_API_KEY as string | undefined)
      : undefined;

  try {
    if (orsKey && (options.provider === 'ors' || options.provider === 'auto' || !options.provider)) {
      const resp = await fetchJsonWithTimeout('https://api.openrouteservice.org/v2/directions/driving-car/geojson', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: orsKey
        },
        body: JSON.stringify({
          coordinates: [
            [fromLng, fromLat],
            [toLng, toLat]
          ],
          alternative_routes: { target_count: 2 }
        })
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          features?: Array<{
            properties: { summary: { distance: number; duration: number } };
            geometry: { coordinates: Array<[number, number]> };
          }>;
        };
        const candidates: RouteCandidate[] = (data.features ?? []).map((feat) => ({
          distanceKm: feat.properties.summary.distance / 1000,
          baseDurationMin: feat.properties.summary.duration / 60,
          source: 'ors',
          coordinates: feat.geometry.coordinates.map(([lng, lat]) => [lat, lng])
        }));
        if (candidates.length > 0) {
          const best = selectOptimalConditionRoute(candidates, options);
          routeCache.set(key, { value: best, savedAt: Date.now() });
          persistCache();
          return best;
        }
      }
    } else {
      const url = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson&alternatives=3`;
      const resp = await fetchJsonWithTimeout(url);
      if (resp.ok) {
        const data = (await resp.json()) as {
          routes?: Array<{
            distance: number;
            duration: number;
            geometry: { coordinates: Array<[number, number]> };
          }>;
        };
        const candidates: RouteCandidate[] = (data.routes ?? []).map((r) => ({
          distanceKm: r.distance / 1000,
          baseDurationMin: r.duration / 60,
          source: 'osrm',
          coordinates: r.geometry.coordinates.map(([lng, lat]) => [lat, lng])
        }));

        // If every candidate hits a closure (or we only got 1 long route), probe BOTH perpendicular bypasses via OSRM
        const bestInitial =
          candidates.length > 0
            ? selectOptimalConditionRoute(candidates, { ...options, previousRoute: null })
            : null;
        const allBlocked =
          candidates.length > 0 &&
          candidates.every((c) => polylineHitsClosure(c.coordinates, options.closures) !== null);
        const needBypassSearch =
          candidates.length > 0 &&
          (allBlocked || (candidates.length === 1 && (bestInitial?.etaMinutes ?? 0) > 4.0));

        if (needBypassSearch) {
          const hitClosure = polylineHitsClosure(candidates[0].coordinates, options.closures);
          const pivotLat = hitClosure ? hitClosure.latitude : (fromLat + toLat) / 2;
          const pivotLng = hitClosure ? hitClosure.longitude : (fromLng + toLng) / 2;
          const dLat = toLat - fromLat;
          const dLng = toLng - fromLng;
          const len = Math.max(1e-6, Math.hypot(dLat, dLng));
          const offsetDeg = hitClosure ? (hitClosure.radiusMeters + 480) / 111320 : 0.0055;
          const sideSigns: Array<1 | -1> = [1, -1];

          for (const sign of sideSigns) {
            const viaLat = pivotLat + sign * (-dLng / len) * offsetDeg;
            const viaLng = pivotLng + sign * (dLat / len) * offsetDeg;
            const detourUrl = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${viaLng.toFixed(5)},${viaLat.toFixed(5)};${toLng},${toLat}?overview=full&geometries=geojson`;
            try {
              // Respect OSRM public demo 1 req/s rate policy between bypass probes
              const waitMs = Math.max(0, OSRM_MIN_INTERVAL_MS - (Date.now() - lastExternalCallMs));
              if (waitMs > 0) await sleep(waitMs);
              lastExternalCallMs = Date.now();
              const dResp = await fetchJsonWithTimeout(detourUrl, {}, 4200);
              if (dResp.ok) {
                const dData = (await dResp.json()) as {
                  routes?: Array<{
                    distance: number;
                    duration: number;
                    geometry: { coordinates: Array<[number, number]> };
                  }>;
                };
                const dRoute = dData.routes?.[0];
                if (dRoute) {
                  const candidate: RouteCandidate = {
                    distanceKm: dRoute.distance / 1000,
                    baseDurationMin: dRoute.duration / 60,
                    source: 'osrm',
                    coordinates: dRoute.geometry.coordinates.map(([lng, lat]) => [lat, lng])
                  };
                  candidates.push(candidate);
                  // If we already cleared a blocking closure, stop early to save requests
                  if (allBlocked && polylineHitsClosure(candidate.coordinates, options.closures) === null) {
                    break;
                  }
                }
              }
            } catch {
              // Keep existing candidates if bypass query fails or times out
            }
          }
        }

        if (candidates.length > 0) {
          const best = selectOptimalConditionRoute(candidates, options);
          routeCache.set(key, { value: best, savedAt: Date.now() });
          persistCache();
          return best;
        }
      }
    }
  } catch {
    // Clean fallback below
  }

  return computeRouteSync(fromLat, fromLng, toLat, toLng, options);
}

// Priority queue ensuring <= 1 external request per 1.08 s (strict OSRM public demo compliance)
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
      const waitMs = Math.max(0, OSRM_MIN_INTERVAL_MS - (Date.now() - lastExternalCallMs));
      if (waitMs > 0) {
        await sleep(waitMs);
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
    return Promise.resolve({
      ...cached.value,
      source: 'cached',
      fromLabel: options.fromLabel ?? cached.value.fromLabel,
      toLabel: options.toLabel ?? cached.value.toLabel
    });
  }

  return new Promise<RouteEstimate>((resolve, reject) => {
    pendingTasks.push({
      priority: options.priority ?? 'normal',
      run: async () => {
        try {
          const result = await fetchRoadRoute(fromLat, fromLng, toLat, toLng, options, true);
          resolve(result);
        } catch (err) {
          reject(err);
        }
      }
    });
    void drainQueue();
  });
}