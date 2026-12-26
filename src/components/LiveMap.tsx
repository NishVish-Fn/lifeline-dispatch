import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  resolveCorridorTraffic,
  spatialTrafficAtCoord,
  type TrafficCorridorDef,
  type TrafficLevel
} from '../data/trafficCorridors';
import type {
  AppIncident,
  DispatchLevel,
  DispatchUnit,
  Hospital,
  IncidentDispatchState,
  RoadClosure,
  RouteEstimate
} from '../types/domain';
import type { DispatchRecommendation } from '../lib/recommend';
import { evaluateLocationTrust, FRESH_LOCATION_MAX_SECONDS } from '../lib/geo';
import { computePolylineDistancesKm, bearingDegrees } from '../lib/simulation';

export interface ActiveUnitRouteState {
  targetKey: string;
  route: RouteEstimate;
  progressKm: number;
  segmentIndex: number;
  headingDeg: number;
  speedKmh: number;
  slowedForTurn: boolean;
  trafficStatus: TrafficLevel;
}

export interface LoadedCorridor {
  def: TrafficCorridorDef;
  coordinates: Array<[number, number]>;
  source: RouteEstimate['source'];
}

export interface UnitOriginPoint {
  lat: number;
  lng: number;
  label: string;
}

interface LiveMapProps {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  levelsById: Record<string, DispatchLevel>;
  selectedIncidentId: string | null;
  onSelectIncident: (id: string) => void;
  units: DispatchUnit[];
  unitOrigins: Record<string, UnitOriginPoint>;
  activeUnitRoutes: Record<string, ActiveUnitRouteState>;
  selectedRecRoutes: {
    units: Record<string, RouteEstimate>;
    hospital: RouteEstimate | null;
  };
  trafficCorridors: LoadedCorridor[];
  showTrafficLayer: boolean;
  trafficFactor: number;
  weatherFactor: number;
  simSpeed: number;
  hospitals: Hospital[];
  closures: RoadClosure[];
  selectedRecommendation: DispatchRecommendation | null;
  nowMs: number;
}

const BENGALURU_CENTER: [number, number] = [12.954, 77.629];

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

/**
 * Crisp top-down directional vehicle SVG rotated smoothly to face road heading.
 */
function buildVehicleIconHtml(
  unit: DispatchUnit,
  headingDeg: number,
  stale: boolean,
  trafficStatus?: TrafficLevel,
  speedKmh?: number
): string {
  const isAmb = unit.type === 'AMBULANCE_ALS' || unit.type === 'AMBULANCE_BLS';
  const isPol = unit.type === 'POLICE';
  const isFire = unit.type === 'FIRE_RESCUE';
  const bodyColor = stale
    ? '#a37800'
    : isAmb
      ? unit.status === 'transporting'
        ? '#188038'
        : '#ffffff'
      : isPol
        ? '#162e51'
        : isFire
          ? '#b50909'
          : '#00796b';
  const strokeColor = isAmb && unit.status !== 'transporting' ? '#162e51' : '#ffffff';
  const accentColor =
    unit.status === 'transporting'
      ? '#ffffff'
      : isAmb
        ? '#c62828'
        : isPol
          ? '#73b3e7'
          : '#ffd54f';

  const glyph = isAmb
    ? `<rect x="13" y="13" width="6" height="2.4" fill="${accentColor}" rx="0.5"/><rect x="14.8" y="11.2" width="2.4" height="6" fill="${accentColor}" rx="0.5"/>`
    : isPol
      ? `<circle cx="16" cy="14" r="2.6" fill="${accentColor}"/>`
      : `<polygon points="16,9 20,17 12,17" fill="${accentColor}"/>`;

  const spd = speedKmh !== undefined && speedKmh > 0 ? ` ${Math.round(speedKmh)}km/h` : '';
  const stateTag =
    unit.status === 'transporting'
      ? `TX${spd}`
      : unit.status === 'en_route'
        ? `${trafficStatus === 'severe' || trafficStatus === 'heavy' ? 'JAM' : 'EN'}${spd}`
        : unit.status === 'on_scene'
          ? 'OS'
          : '';

  const ringClass =
    unit.status === 'en_route'
      ? 'll-veh-ring-enroute'
      : unit.status === 'transporting'
        ? 'll-veh-ring-transport'
        : '';

  return `
    <div class="ll-veh-wrap">
      <div class="ll-veh-rot ${ringClass}" style="transform: rotate(${headingDeg.toFixed(1)}deg);">
        <svg width="32" height="32" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M16 3 L23 23 L16 19.5 L9 23 Z" fill="${bodyColor}" stroke="${strokeColor}" stroke-width="2" stroke-linejoin="round"/>
          ${glyph}
        </svg>
      </div>
      <div class="ll-veh-label">${unit.unitId}${stateTag ? ` · ${stateTag}` : ''}</div>
    </div>
  `;
}

function samplePolylineAtDist(
  coords: Array<[number, number]>,
  cumDist: number[],
  distKm: number
): { lat: number; lng: number; heading: number } {
  const total = cumDist[cumDist.length - 1];
  const d = total > 0 ? ((distKm % total) + total) % total : 0;
  let idx = 0;
  for (let i = 0; i < cumDist.length - 1; i++) {
    if (d <= cumDist[i + 1]) {
      idx = i;
      break;
    }
  }
  const segLen = Math.max(1e-9, cumDist[idx + 1] - cumDist[idx]);
  const t = Math.max(0, Math.min(1, (d - cumDist[idx]) / segLen));
  const a = coords[idx];
  const b = coords[idx + 1];
  return {
    lat: a[0] + (b[0] - a[0]) * t,
    lng: a[1] + (b[1] - a[1]) * t,
    heading: bearingDegrees(a[0], a[1], b[0], b[1])
  };
}

export function LiveMap({
  incidents,
  dispatchStates,
  levelsById,
  selectedIncidentId,
  onSelectIncident,
  units,
  unitOrigins,
  activeUnitRoutes,
  selectedRecRoutes,
  trafficCorridors,
  showTrafficLayer,
  trafficFactor,
  weatherFactor,
  simSpeed,
  hospitals,
  closures,
  selectedRecommendation,
  nowMs
}: LiveMapProps) {
  const [baseStyle, setBaseStyle] = useState<'muted' | 'osm'>('muted');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  const staticCorridorGroupRef = useRef<L.LayerGroup | null>(null);
  const overlayGroupRef = useRef<L.LayerGroup | null>(null);
  const trafficDotGroupRef = useRef<L.LayerGroup | null>(null);
  const unitLayerGroupRef = useRef<L.LayerGroup | null>(null);

  const initialSelectedRef = useRef(true);

  // Persistent unit markers & smooth animation targets (NEVER destroyed per frame!)
  const unitMarkersRef = useRef<
    Map<
      string,
      {
        marker: L.Marker;
        curLat: number;
        curLng: number;
        targetLat: number;
        targetLng: number;
        curHeading: number;
        targetHeading: number;
        lastIconKey: string;
      }
    >
  >(new Map());

  // Persistent ambient traffic particles gliding smoothly along real corridors
  const ambientDotsRef = useRef<
    Array<{
      marker: L.CircleMarker;
      corridorIdx: number;
      distKm: number;
      direction: 1 | -1;
      speedVariation: number;
    }>
  >([]);
  const corridorGeomRef = useRef<
    Array<{
      def: TrafficCorridorDef;
      coords: Array<[number, number]>;
      cum: number[];
      totalKm: number;
    }>
  >([]);
  const showTrafficRef = useRef(showTrafficLayer);
  const trafficFactorRef = useRef(trafficFactor);
  const weatherFactorRef = useRef(weatherFactor);
  const simSpeedRef = useRef(simSpeed);

  useEffect(() => { showTrafficRef.current = showTrafficLayer; }, [showTrafficLayer]);
  useEffect(() => { trafficFactorRef.current = trafficFactor; }, [trafficFactor]);
  useEffect(() => { weatherFactorRef.current = weatherFactor; }, [weatherFactor]);
  useEffect(() => { simSpeedRef.current = simSpeed; }, [simSpeed]);

  // 1. Initialize Leaflet map once with genuine OpenStreetMap tiles (zero API key / zero watermark)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: BENGALURU_CENTER,
      zoom: 14,
      zoomControl: true,
      preferCanvas: true
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    staticCorridorGroupRef.current = L.layerGroup().addTo(map);
    overlayGroupRef.current = L.layerGroup().addTo(map);
    trafficDotGroupRef.current = L.layerGroup().addTo(map);
    unitLayerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      unitMarkersRef.current.clear();
      ambientDotsRef.current = [];
    };
  }, []);

  // 3. Draw Google-Maps-style Traffic Ribbons + setup ambient traffic dots
  useEffect(() => {
    const group = staticCorridorGroupRef.current;
    const dotGroup = trafficDotGroupRef.current;
    if (!group || !dotGroup) return;

    group.clearLayers();
    dotGroup.clearLayers();
    ambientDotsRef.current = [];
    corridorGeomRef.current = [];

    if (!showTrafficLayer) return;

    trafficCorridors.forEach((corr) => {
      if (corr.coordinates.length < 2) return;
      const status = resolveCorridorTraffic(corr.def.baseCongestion, trafficFactor, weatherFactor);
      const estSpeed = Math.max(6, Math.round(corr.def.freeSpeedKmh * status.speedFactor));

      // Crisp Google-Maps-style rounded ribbon with subtle white casing
      L.polyline(corr.coordinates, {
        color: '#ffffff',
        weight: 8,
        opacity: 0.9,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(group);

      L.polyline(corr.coordinates, {
        color: status.color,
        weight: 4.5,
        opacity: 0.92,
        lineCap: 'round',
        lineJoin: 'round',
        dashArray: corr.source === 'straight-line-fallback' ? '6, 6' : undefined
      })
        .bindTooltip(
          `<strong>${corr.def.name}</strong><br/>${status.label} · ~${estSpeed} km/h (simulated)`
        )
        .addTo(group);

      // Build geometry for ambient moving traffic dots along this corridor
      const cum = computePolylineDistancesKm(corr.coordinates);
      const totalKm = cum[cum.length - 1];
      if (totalKm < 0.1) return;

      corridorGeomRef.current.push({
        def: corr.def,
        coords: corr.coordinates,
        cum,
        totalKm
      });

      const dotCount = status.level === 'severe' ? 5 : status.level === 'heavy' ? 4 : 3;
      const geomIdx = corridorGeomRef.current.length - 1;
      for (let d = 0; d < dotCount; d++) {
        const startDist = (totalKm / dotCount) * d;
        const p = samplePolylineAtDist(corr.coordinates, cum, startDist);
        const marker = L.circleMarker([p.lat, p.lng], {
          radius: 3.1,
          color: '#1b1b1b',
          weight: 1,
          fillColor: '#ffffff',
          fillOpacity: 0.95,
          interactive: false
        }).addTo(dotGroup);
        ambientDotsRef.current.push({
          marker,
          corridorIdx: geomIdx,
          distKm: startDist,
          direction: d % 2 === 0 ? 1 : -1,
          speedVariation: 0.85 + ((d * 7) % 5) * 0.06
        });
      }
    });
  }, [trafficCorridors, showTrafficLayer, trafficFactor, weatherFactor]);

  // 4. Persistent smooth 60 fps requestAnimationFrame loop for BOTH vehicles AND ambient traffic flow!
  useEffect(() => {
    let rafId = 0;
    let lastFrameMs = performance.now();

    const frame = (nowPerf: number) => {
      const dtSec = Math.min(0.1, (nowPerf - lastFrameMs) / 1000);
      lastFrameMs = nowPerf;

      // Smoothly glide every unit marker toward its latest road coordinate & heading
      const lerpAlpha = Math.min(1, dtSec * 6.5);
      for (const rec of unitMarkersRef.current.values()) {
        const dLat = rec.targetLat - rec.curLat;
        const dLng = rec.targetLng - rec.curLng;
        if (Math.abs(dLat) > 1e-7 || Math.abs(dLng) > 1e-7) {
          rec.curLat += dLat * lerpAlpha;
          rec.curLng += dLng * lerpAlpha;
          rec.marker.setLatLng([rec.curLat, rec.curLng]);
        }
        const dAngle = shortestAngleDelta(rec.curHeading, rec.targetHeading);
        if (Math.abs(dAngle) > 0.4) {
          rec.curHeading = (rec.curHeading + dAngle * lerpAlpha + 360) % 360;
          const el = rec.marker.getElement()?.querySelector('.ll-veh-rot') as HTMLElement | null;
          if (el) {
            el.style.transform = `rotate(${rec.curHeading.toFixed(1)}deg)`;
          }
        }
      }

      // Smoothly animate ambient traffic dots along real OSRM road corridors at realistic 1x real-world speeds
      if (showTrafficRef.current && ambientDotsRef.current.length > 0) {
        for (const dot of ambientDotsRef.current) {
          const geom = corridorGeomRef.current[dot.corridorIdx];
          if (!geom) continue;
          const st = resolveCorridorTraffic(
            geom.def.baseCongestion,
            trafficFactorRef.current,
            weatherFactorRef.current
          );
          // True 1x real-world km/sec (42 km/h clear -> 11.7 m/s; heavy jam -> 3–5 m/s), scaled only by user simSpeed
          const kmPerSec =
            ((geom.def.freeSpeedKmh * st.speedFactor * dot.speedVariation) / 3600) *
            simSpeedRef.current;
          dot.distKm += dot.direction * kmPerSec * dtSec;
          const p = samplePolylineAtDist(geom.coords, geom.cum, dot.distKm);
          dot.marker.setLatLng([p.lat, p.lng]);
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  // 5. Update persistent unit markers cleanly (no flicker, smooth icon rotation!)
  useEffect(() => {
    const unitGroup = unitLayerGroupRef.current;
    if (!unitGroup) return;

    const liveIds = new Set(units.map((u) => u.unitId));
    for (const [uid, rec] of unitMarkersRef.current.entries()) {
      if (!liveIds.has(uid)) {
        unitGroup.removeLayer(rec.marker);
        unitMarkersRef.current.delete(uid);
      }
    }

    for (const u of units) {
      const ageSec = Math.max(0, Math.round((nowMs - u.locationUpdatedAt) / 1000));
      const stale = ageSec > FRESH_LOCATION_MAX_SECONDS;
      const active = activeUnitRoutes[u.unitId];
      const heading = active?.headingDeg ?? 0;
      const speedBucket = active ? Math.round(active.speedKmh / 3) * 3 : 0;
      const iconKey = `${u.type}|${u.status}|${stale}|${active?.trafficStatus ?? 'none'}|${speedBucket}`;
      const existing = unitMarkersRef.current.get(u.unitId);

      if (!existing) {
        const icon = L.divIcon({
          className: '',
          html: buildVehicleIconHtml(u, heading, stale, active?.trafficStatus, active?.speedKmh),
          iconSize: [32, 32],
          iconAnchor: [16, 16]
        });
        const marker = L.marker([u.latitude, u.longitude], {
          icon,
          zIndexOffset: u.status === 'available' ? 500 : 1200
        }).addTo(unitGroup);
        marker.bindTooltip(
          `${u.callSign} — ${u.label} · ${u.status}${active ? ` · ${active.route.source} route` : ''}`
        );
        unitMarkersRef.current.set(u.unitId, {
          marker,
          curLat: u.latitude,
          curLng: u.longitude,
          targetLat: u.latitude,
          targetLng: u.longitude,
          curHeading: heading,
          targetHeading: heading,
          lastIconKey: iconKey
        });
      } else {
        existing.targetLat = u.latitude;
        existing.targetLng = u.longitude;
        if (active && active.route.coordinates.length >= 2) {
          existing.targetHeading = heading;
        }
        if (existing.lastIconKey !== iconKey) {
          existing.marker.setIcon(
            L.divIcon({
              className: '',
              html: buildVehicleIconHtml(
                u,
                existing.curHeading,
                stale,
                active?.trafficStatus,
                active?.speedKmh
              ),
              iconSize: [32, 32],
              iconAnchor: [16, 16]
            })
          );
          existing.lastIconKey = iconKey;
        }
        existing.marker.setTooltipContent(
          `${u.callSign} · ${u.status}${
            active
              ? ` · ${active.speedKmh.toFixed(0)} km/h · ${active.progressKm.toFixed(2)}/${active.route.distanceKm.toFixed(2)} km · Traffic: ${active.trafficStatus}`
              : ''
          } · GPS ${ageSec} s`
        );
      }
    }
  }, [units, activeUnitRoutes, nowMs]);

  // 6. Overlay routes, closures, hospitals, and incident pins
  useEffect(() => {
    const layerGroup = overlayGroupRef.current;
    if (!layerGroup) return;

    layerGroup.clearLayers();

    // Closures
    for (const closure of closures) {
      if (!closure.active) continue;
      L.circle([closure.latitude, closure.longitude], {
        radius: closure.radiusMeters,
        color: '#b50909',
        weight: 2,
        dashArray: '6, 4',
        fillColor: '#f7dfd7',
        fillOpacity: 0.42
      })
        .bindTooltip(`Road closure (simulated): ${closure.label}`, { sticky: true })
        .addTo(layerGroup);
    }

    // Active unit route ahead (navigation style) + rejected alternatives + origin markers
    for (const u of units) {
      if (
        (u.status !== 'en_route' && u.status !== 'assigned' && u.status !== 'transporting' && u.status !== 'on_scene') ||
        !u.activeIncidentId
      ) {
        continue;
      }
      const origin = unitOrigins[u.unitId];
      if (origin) {
        L.marker([origin.lat, origin.lng], {
          icon: L.divIcon({
            className: '',
            html: `<div class="ll-origin-dot" title="Origin: ${origin.label}"></div>`,
            iconSize: [12, 12],
            iconAnchor: [6, 6]
          }),
          zIndexOffset: 220
        })
          .bindTooltip(`From (Origin): ${origin.label} · ${u.callSign}`)
          .addTo(layerGroup);
      }

      const active = activeUnitRoutes[u.unitId];
      if (!active || active.route.coordinates.length < 2) continue;

      // Rejected alternative paths (dotted slate line so user sees why the optimal route won)
      for (const alt of active.route.rejectedAlternatives ?? []) {
        if (alt.coordinates.length < 2) continue;
        L.polyline(alt.coordinates, {
          color: '#5f6368',
          weight: 2.5,
          dashArray: '4, 6',
          opacity: 0.55
        })
          .bindTooltip(`Rejected alternative (${alt.distanceKm} km, ${alt.etaMinutes} min): ${alt.reason}`)
          .addTo(layerGroup);
      }

      const coords = active.route.coordinates;
      const isFallback = active.route.source === 'straight-line-fallback';

      // Completed faded trail
      if (active.segmentIndex > 0) {
        L.polyline(
          [...coords.slice(0, active.segmentIndex + 1), [u.latitude, u.longitude]],
          { color: '#5f6368', weight: 3.5, opacity: 0.35, lineCap: 'round' }
        ).addTo(layerGroup);
      }

      // Upcoming navigation path (Google-Maps-style navy/blue casing + spatially consistent traffic segments)
      if (showTrafficLayer && !isFallback) {
        for (let i = active.segmentIndex; i < coords.length - 1; i++) {
          const pA: [number, number] =
            i === active.segmentIndex ? [u.latitude, u.longitude] : coords[i];
          const pB = coords[i + 1];
          const segT = spatialTrafficAtCoord(
            (pA[0] + pB[0]) / 2,
            (pA[1] + pB[1]) / 2,
            trafficFactor,
            weatherFactor
          );
          L.polyline([pA, pB], {
            color: '#162e51',
            weight: 8,
            opacity: 0.8,
            lineCap: 'round',
            lineJoin: 'round'
          }).addTo(layerGroup);
          L.polyline([pA, pB], {
            color: segT.color,
            weight: 5,
            opacity: 0.98,
            lineCap: 'round',
            lineJoin: 'round'
          })
            .bindTooltip(
              `${u.callSign} (${u.status}) · ${segT.label} (sim) · ${active.route.distanceKm.toFixed(1)} km · ${active.route.optimizationReason ?? ''}`
            )
            .addTo(layerGroup);
        }
      } else {
        L.polyline(
          [[u.latitude, u.longitude], ...coords.slice(active.segmentIndex + 1)],
          {
            color: u.status === 'transporting' ? '#188038' : '#1a73e8',
            weight: isFallback ? 3 : 5,
            dashArray: isFallback ? '6, 6' : undefined,
            lineCap: 'round'
          }
        ).addTo(layerGroup);
      }
    }

    // Selected incident recommended path
    const selectedInc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (
      selectedInc &&
      selectedInc.latitude !== null &&
      selectedInc.longitude !== null &&
      selectedRecommendation
    ) {
      for (const uRec of selectedRecommendation.units) {
        const fetched = selectedRecRoutes.units[uRec.unit.unitId];
        const route = fetched ?? uRec.route;
        const isFallback = route.source === 'straight-line-fallback';
        for (const alt of route.rejectedAlternatives ?? []) {
          if (alt.coordinates.length < 2) continue;
          L.polyline(alt.coordinates, {
            color: '#5f6368',
            weight: 2,
            dashArray: '3, 6',
            opacity: 0.5
          })
            .bindTooltip(`Alternative (${alt.distanceKm} km, ${alt.etaMinutes} min): ${alt.reason}`)
            .addTo(layerGroup);
        }
        L.polyline(route.coordinates, {
          color: '#1a73e8',
          weight: isFallback ? 2.5 : 4.5,
          dashArray: isFallback ? '6, 6' : undefined,
          opacity: 0.85,
          lineCap: 'round'
        })
          .bindTooltip(
            `Recommended ${uRec.unit.callSign}: ${route.etaMinutes.toFixed(1)} min (${route.distanceKm.toFixed(1)} km) · ${route.optimizationReason ?? ''}`
          )
          .addTo(layerGroup);
      }
      if (selectedRecommendation.hospital) {
        const route = selectedRecRoutes.hospital ?? selectedRecommendation.hospital.route;
        const isFallback = route.source === 'straight-line-fallback';
        for (const alt of route.rejectedAlternatives ?? []) {
          if (alt.coordinates.length < 2) continue;
          L.polyline(alt.coordinates, {
            color: '#5f6368',
            weight: 2,
            dashArray: '3, 6',
            opacity: 0.5
          })
            .bindTooltip(`Hospital alt (${alt.distanceKm} km, ${alt.etaMinutes} min): ${alt.reason}`)
            .addTo(layerGroup);
        }
        L.polyline(route.coordinates, {
          color: '#188038',
          weight: isFallback ? 2.5 : 4.5,
          dashArray: isFallback ? '5, 6' : undefined,
          opacity: 0.85,
          lineCap: 'round'
        })
          .bindTooltip(
            `To ${selectedRecommendation.hospital.hospital.shortName}: ${route.etaMinutes.toFixed(1)} min (${route.optimizationReason ?? ''})`
          )
          .addTo(layerGroup);
      }
    }

    // Hospitals (highlight active transport/recommended destinations clearly with short name)
    const activeHospitalIds = new Set(
      units
        .filter((u) => u.activeIncidentId)
        .map((u) => dispatchStates[u.activeIncidentId!]?.recommendedHospitalId)
        .filter(Boolean)
    );
    if (selectedRecommendation?.hospital) {
      activeHospitalIds.add(selectedRecommendation.hospital.hospital.hospitalId);
    }

    for (const h of hospitals) {
      const readinessAgeMin = Math.round((nowMs - h.readinessUpdatedAt) / 60000);
      const isWarn = !h.accepting || readinessAgeMin > 30;
      const freeBeds = Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds);
      const isDest = activeHospitalIds.has(h.hospitalId);
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-hosp-pin ${isWarn ? 'is-warn' : ''}">${isDest ? `TO ${h.shortName.replace(' (Demo)', '')} · ` : ''}H<span>${freeBeds}</span></div>`,
        iconSize: [isDest ? 148 : 38, 22],
        iconAnchor: [isDest ? 74 : 19, 11]
      });
      L.marker([h.latitude, h.longitude], { icon, zIndexOffset: 250 })
        .bindTooltip(
          `<strong>${h.name}</strong><br/>Level ${h.traumaLevel} · ED free: ${freeBeds}/${h.emergencyBeds} · ${
            !h.accepting ? 'NOT ACCEPTING' : readinessAgeMin > 30 ? `Unconfirmed (${readinessAgeMin}m)` : `Updated ${readinessAgeMin}m ago`
          }`
        )
        .addTo(layerGroup);
    }

    // Incident pins with GPS accuracy circle
    for (const inc of incidents) {
      if (inc.latitude === null || inc.longitude === null) continue;
      const level = levelsById[inc.incidentId] ?? 'D3';
      const trust = evaluateLocationTrust(
        inc.latitude,
        inc.longitude,
        inc.locationAccuracyMeters,
        inc.locationTimestamp,
        nowMs
      );
      const isSelected = inc.incidentId === selectedIncidentId;

      if (inc.locationAccuracyMeters && inc.locationAccuracyMeters > 0) {
        L.circle([inc.latitude, inc.longitude], {
          radius: inc.locationAccuracyMeters,
          color: trust.status === 'fresh' ? '#1a4480' : '#a37800',
          weight: isSelected ? 2 : 1,
          dashArray: trust.status === 'fresh' ? undefined : '5, 5',
          fillColor: trust.status === 'fresh' ? '#1a73e8' : '#f29900',
          fillOpacity: isSelected ? 0.14 : 0.06
        }).addTo(layerGroup);
      }

      const pinCls =
        level === 'D1' ? 'is-d1' : level === 'D2' ? 'is-d2' : 'is-d3';
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-inc-pin ${pinCls} ${isSelected ? 'is-selected' : ''}">${
          inc.state === 'PENDING' ? 'P' : level
        }</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      const marker = L.marker([inc.latitude, inc.longitude], {
        icon,
        zIndexOffset: isSelected ? 1100 : 400
      });
      marker.bindTooltip(`${inc.incidentId} (${level}) · Score ${inc.score}/100 · ${trust.label}`);
      marker.on('click', () => onSelectIncident(inc.incidentId));
      marker.addTo(layerGroup);
    }
  }, [
    incidents,
    dispatchStates,
    levelsById,
    selectedIncidentId,
    onSelectIncident,
    units,
    unitOrigins,
    activeUnitRoutes,
    selectedRecRoutes,
    showTrafficLayer,
    trafficFactor,
    weatherFactor,
    hospitals,
    closures,
    selectedRecommendation,
    nowMs
  ]);

  // Pan only when user clicks a different incident
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedIncidentId) return;
    if (initialSelectedRef.current) {
      initialSelectedRef.current = false;
      return;
    }
    const inc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (inc && inc.latitude !== null && inc.longitude !== null) {
      map.panTo([inc.latitude, inc.longitude], { animate: true, duration: 0.4 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIncidentId]);

  const activeTrips = units.filter(
    (u) =>
      u.activeIncidentId &&
      (u.status === 'assigned' || u.status === 'en_route' || u.status === 'on_scene' || u.status === 'transporting')
  );

  return (
    <div style={{ position: 'relative', flex: 1, display: 'flex', minHeight: 0 }}>
      <div
        ref={containerRef}
        className={`map-canvas ${baseStyle === 'muted' ? 'map-clean-tiles' : ''}`}
        aria-label="Bengaluru live dispatch and traffic simulation map"
      />
      <div className="map-style-switch">
        <button
          type="button"
          className={`btn btn-sm ${baseStyle === 'muted' ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setBaseStyle('muted')}
        >
          Clean muted
        </button>
        <button
          type="button"
          className={`btn btn-sm ${baseStyle === 'osm' ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setBaseStyle('osm')}
        >
          OSM raw
        </button>
      </div>

      {activeTrips.length > 0 && (
        <div className="map-trips-overlay" aria-label="Active vehicle origin and hospital destinations">
          <div className="map-trips-overlay-title">Active routes (From → Scene → Hospital)</div>
          {activeTrips.map((u) => {
            const origin = unitOrigins[u.unitId];
            const ds = dispatchStates[u.activeIncidentId!];
            const destHosp = hospitals.find((h) => h.hospitalId === ds?.recommendedHospitalId);
            const activeR = activeUnitRoutes[u.unitId];
            return (
              <div key={u.unitId} className="map-trip-row">
                <div>
                  <strong>{u.callSign}</strong> ({u.status.replace('_', ' ')})
                  {activeR ? ` · ${activeR.speedKmh.toFixed(0)} km/h · ${activeR.route.etaMinutes} min` : ''}
                </div>
                <div style={{ color: '#4a535e' }}>
                  <strong>From:</strong> {origin?.label ?? u.label} → <strong>{u.activeIncidentId}</strong> →{' '}
                  <strong>To:</strong> {destHosp?.shortName ?? 'TBD'}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
