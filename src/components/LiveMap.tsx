import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import '@maplibre/maplibre-gl-leaflet';
import {
  resolveCorridorTraffic,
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
import { bearingDegrees, computePolylineDistancesKm } from '../lib/simulation';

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

const BENGALURU_CENTER: [number, number] = [12.952, 77.624];
const OPENFREEMAP_STYLES = {
  positron: 'https://tiles.openfreemap.org/styles/positron',
  liberty: 'https://tiles.openfreemap.org/styles/liberty'
} as const;

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

/**
 * Evaluates exact lat/lng/heading strictly ON a road polyline at a given cumulative km.
 */
function sampleRouteAtDistance(
  coords: Array<[number, number]>,
  cumDist: number[],
  distKm: number
): { lat: number; lng: number; headingDeg: number } {
  const total = cumDist[cumDist.length - 1] ?? 0;
  const clamped = Math.max(0, Math.min(total, distKm));
  let idx = coords.length - 2;
  for (let i = 0; i < cumDist.length - 1; i++) {
    if (clamped <= cumDist[i + 1]) {
      idx = i;
      break;
    }
  }
  const segLen = Math.max(1e-9, cumDist[idx + 1] - cumDist[idx]);
  const t = Math.max(0, Math.min(1, (clamped - cumDist[idx]) / segLen));
  const a = coords[idx];
  const b = coords[idx + 1];
  return {
    lat: a[0] + (b[0] - a[0]) * t,
    lng: a[1] + (b[1] - a[1]) * t,
    headingDeg: bearingDegrees(a[0], a[1], b[0], b[1])
  };
}

function buildVehicleIconHtml(unit: DispatchUnit, headingDeg: number, stale: boolean): string {
  const isAmb = unit.type === 'AMBULANCE_ALS' || unit.type === 'AMBULANCE_BLS';
  const isPol = unit.type === 'POLICE';
  const isFire = unit.type === 'FIRE_RESCUE';
  const isActive =
    unit.status === 'assigned' ||
    unit.status === 'en_route' ||
    unit.status === 'on_scene' ||
    unit.status === 'transporting';

  const bodyColor = stale
    ? '#a37800'
    : isAmb
      ? unit.status === 'transporting'
        ? '#188038'
        : '#1a73e8'
      : isPol
        ? '#162e51'
        : isFire
          ? '#b50909'
          : '#00796b';

  if (!isActive) {
    return `
      <div class="ll-veh-idle" style="background:${bodyColor}" title="${unit.callSign}">
        <span>${unit.type.startsWith('AMB') ? 'A' : isPol ? 'P' : isFire ? 'F' : 'V'}</span>
      </div>
    `;
  }

  const ringClass =
    unit.status === 'en_route'
      ? 'll-veh-ring-enroute'
      : unit.status === 'transporting'
        ? 'll-veh-ring-transport'
        : '';

  return `
    <div class="ll-veh-wrap">
      <div class="ll-veh-rot ${ringClass}" style="transform: rotate(${headingDeg.toFixed(1)}deg);">
        <svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="15" cy="15" r="11.5" fill="${bodyColor}" stroke="#ffffff" stroke-width="2.2" />
          <path d="M15 7 L20.2 19.5 L15 16.5 L9.8 19.5 Z" fill="#ffffff"/>
        </svg>
      </div>
      <div class="ll-veh-label">${unit.unitId}</div>
    </div>
  `;
}

export function LiveMap({
  incidents,
  levelsById,
  selectedIncidentId,
  onSelectIncident,
  units,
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
  const [baseStyle, setBaseStyle] = useState<'positron' | 'liberty' | 'raster'>('positron');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.Layer | null>(null);

  const staticCorridorGroupRef = useRef<L.LayerGroup | null>(null);
  const routeGroupRef = useRef<L.LayerGroup | null>(null);
  const staticPinGroupRef = useRef<L.LayerGroup | null>(null);
  const unitLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const initialSelectedRef = useRef(true);
  const simSpeedRef = useRef(simSpeed);

  useEffect(() => {
    simSpeedRef.current = simSpeed;
  }, [simSpeed]);

  // Smooth 60 FPS polyline-locked animation state for every unit
  const unitMarkersRef = useRef<
    Map<
      string,
      {
        marker: L.Marker;
        routeKey: string;
        routeCoords: Array<[number, number]>;
        cumDist: number[];
        animDistKm: number;
        targetDistKm: number;
        speedKmh: number;
        isMoving: boolean;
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

  // 1. Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: BENGALURU_CENTER,
      zoom: 13.5,
      zoomControl: true,
      preferCanvas: true
    });

    staticCorridorGroupRef.current = L.layerGroup().addTo(map);
    routeGroupRef.current = L.layerGroup().addTo(map);
    staticPinGroupRef.current = L.layerGroup().addTo(map);
    unitLayerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      baseLayerRef.current = null;
      unitMarkersRef.current.clear();
    };
  }, []);

  // 2. Manage vector OpenFreeMap basemap layer (clean Apple/Google-Maps street aesthetic) with raster OSM fallback
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
      baseLayerRef.current = null;
    }

    if (baseStyle !== 'raster') {
      try {
        const gl = L.maplibreGL({
          style: OPENFREEMAP_STYLES[baseStyle],
          interactive: false
        });
        gl.addTo(map);
        baseLayerRef.current = gl;
        return;
      } catch {
        // Fall through cleanly if WebGL is disabled
      }
    }

    const raster = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    });
    raster.addTo(map);
    baseLayerRef.current = raster;
  }, [baseStyle]);

  // 3. Crisp thin road traffic ribbons (strictly real road geometry, never straight-line diagonal slashes)
  useEffect(() => {
    const group = staticCorridorGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!showTrafficLayer) return;

    for (const corr of trafficCorridors) {
      if (corr.coordinates.length < 2 || corr.source === 'straight-line-fallback') continue;
      const status = resolveCorridorTraffic(corr.def.baseCongestion, trafficFactor, weatherFactor);
      const estSpeed = Math.max(6, Math.round(corr.def.freeSpeedKmh * status.speedFactor));
      L.polyline(corr.coordinates, {
        color: status.color,
        weight: 4,
        opacity: 0.72,
        lineCap: 'round',
        lineJoin: 'round'
      })
        .bindTooltip(`${corr.def.name} · ${status.label} (~${estSpeed} km/h sim)`)
        .addTo(group);
    }
  }, [trafficCorridors, showTrafficLayer, trafficFactor, weatherFactor]);

  // 4. True 60 FPS polyline-locked animation loop (vehicles glide smoothly along real street curves)
  useEffect(() => {
    let rafId = 0;
    let lastFrameMs = performance.now();

    const frame = (nowPerf: number) => {
      const dtSec = Math.min(0.08, (nowPerf - lastFrameMs) / 1000);
      lastFrameMs = nowPerf;

      for (const rec of unitMarkersRef.current.values()) {
        if (rec.isMoving && rec.routeCoords.length >= 2 && rec.cumDist.length >= 2) {
          // Advance continuously at unit speed & gently phase-lock to authoritative simulation progressKm
          const simAdvanceKm = (rec.speedKmh / 3600) * simSpeedRef.current * dtSec;
          const projectedDist = rec.animDistKm + simAdvanceKm;
          const totalKm = rec.cumDist[rec.cumDist.length - 1] ?? 0;
          const drift = rec.targetDistKm - projectedDist;
          // Soft lock within 0.08 km so vehicles stay strictly on road curves without teleporting
          rec.animDistKm = Math.max(
            0,
            Math.min(totalKm, projectedDist + drift * Math.min(1, dtSec * 4.5))
          );

          const pt = sampleRouteAtDistance(rec.routeCoords, rec.cumDist, rec.animDistKm);
          rec.curLat = pt.lat;
          rec.curLng = pt.lng;
          rec.targetHeading = pt.headingDeg;
          rec.marker.setLatLng([rec.curLat, rec.curLng]);
        } else {
          const lerpAlpha = Math.min(1, dtSec * 6.5);
          const dLat = rec.targetLat - rec.curLat;
          const dLng = rec.targetLng - rec.curLng;
          if (Math.abs(dLat) > 1e-7 || Math.abs(dLng) > 1e-7) {
            rec.curLat += dLat * lerpAlpha;
            rec.curLng += dLng * lerpAlpha;
            rec.marker.setLatLng([rec.curLat, rec.curLng]);
          }
        }

        const dAngle = shortestAngleDelta(rec.curHeading, rec.targetHeading);
        if (Math.abs(dAngle) > 0.35) {
          rec.curHeading = (rec.curHeading + dAngle * Math.min(1, dtSec * 8) + 360) % 360;
          const el = rec.marker.getElement()?.querySelector('.ll-veh-rot') as HTMLElement | null;
          if (el) {
            el.style.transform = `rotate(${rec.curHeading.toFixed(1)}deg)`;
          }
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  // 5. Sync unit markers & route polylines without resetting active polyline glide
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
      const isUnitMoving =
        (u.status === 'en_route' || u.status === 'transporting') &&
        Boolean(active && active.route.coordinates.length >= 2);
      const isDispatched =
        isUnitMoving || u.status === 'assigned' || u.status === 'on_scene';
      const size = isDispatched ? 30 : 20;
      const iconKey = `${u.type}|${u.status}|${stale}`;
      const existing = unitMarkersRef.current.get(u.unitId);

      const tooltipText = `${u.callSign} (${u.status.replace('_', ' ')})${
        active ? ` · ${Math.round(active.speedKmh)} km/h · ETA ${active.route.etaMinutes.toFixed(1)}m` : ''
      }`;

      if (!existing) {
        const coords = active?.route.coordinates ?? [];
        const cum = coords.length >= 2 ? computePolylineDistancesKm(coords) : [];
        const heading = active?.headingDeg ?? 0;
        const marker = L.marker([u.latitude, u.longitude], {
          icon: L.divIcon({
            className: '',
            html: buildVehicleIconHtml(u, heading, stale),
            iconSize: [size, size],
            iconAnchor: [size / 2, size / 2]
          }),
          zIndexOffset: isDispatched ? 1200 : 350
        }).addTo(unitGroup);
        marker.bindTooltip(tooltipText);
        unitMarkersRef.current.set(u.unitId, {
          marker,
          routeKey: active?.targetKey ?? '',
          routeCoords: coords,
          cumDist: cum,
          animDistKm: active?.progressKm ?? 0,
          targetDistKm: active?.progressKm ?? 0,
          speedKmh: active?.speedKmh ?? 0,
          isMoving: isUnitMoving,
          curLat: u.latitude,
          curLng: u.longitude,
          targetLat: u.latitude,
          targetLng: u.longitude,
          curHeading: heading,
          targetHeading: heading,
          lastIconKey: iconKey
        });
      } else {
        existing.isMoving = isUnitMoving;
        existing.speedKmh = active?.speedKmh ?? 0;
        existing.targetLat = u.latitude;
        existing.targetLng = u.longitude;

        if (active && active.targetKey !== existing.routeKey && active.route.coordinates.length >= 2) {
          existing.routeKey = active.targetKey;
          existing.routeCoords = active.route.coordinates;
          existing.cumDist = computePolylineDistancesKm(active.route.coordinates);
          existing.animDistKm = active.progressKm;
        }
        existing.targetDistKm = active?.progressKm ?? existing.targetDistKm;

        if (!isUnitMoving && active && active.route.coordinates.length >= 2) {
          existing.targetHeading = active.headingDeg;
        }

        if (existing.lastIconKey !== iconKey) {
          existing.marker.setIcon(
            L.divIcon({
              className: '',
              html: buildVehicleIconHtml(u, existing.curHeading, stale),
              iconSize: [size, size],
              iconAnchor: [size / 2, size / 2]
            })
          );
          existing.marker.setZIndexOffset(isDispatched ? 1200 : 350);
          existing.lastIconKey = iconKey;
        }
        existing.marker.setTooltipContent(tooltipText);
      }
    }
  }, [units, activeUnitRoutes, nowMs]);

  // 6. Active & Preview Navigation Routes — keyed ONLY on route topology so polylines NEVER flicker on motion ticks!
  const routeTopologySig = Object.entries(activeUnitRoutes)
    .map(([uid, st]) => `${uid}:${st.targetKey}:${st.route.source}`)
    .sort()
    .join('|');

  useEffect(() => {
    const group = routeGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const [uid, active] of Object.entries(activeUnitRoutes)) {
      const u = units.find((unit) => unit.unitId === uid);
      if (!u || (u.status !== 'en_route' && u.status !== 'assigned' && u.status !== 'transporting')) {
        continue;
      }
      if (active.route.coordinates.length < 2) continue;

      const isForSelected = u.activeIncidentId === selectedIncidentId;
      const isFallback = active.route.source === 'straight-line-fallback';
      const routeColor = u.status === 'transporting' ? '#188038' : '#1a73e8';

      L.polyline(active.route.coordinates, {
        color: '#ffffff',
        weight: isForSelected ? 8 : 5.5,
        opacity: isForSelected ? 0.92 : 0.7,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(group);

      L.polyline(active.route.coordinates, {
        color: routeColor,
        weight: isForSelected ? 4.5 : 3,
        opacity: isForSelected ? 0.96 : 0.65,
        dashArray: isFallback ? '6, 6' : undefined,
        lineCap: 'round',
        lineJoin: 'round'
      })
        .bindTooltip(
          `${u.callSign} → ${u.status === 'transporting' ? 'Hospital' : u.activeIncidentId} (${active.route.etaMinutes.toFixed(1)} min)`
        )
        .addTo(group);
    }

    const selectedInc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (selectedInc && selectedInc.latitude !== null && selectedInc.longitude !== null && selectedRecommendation) {
      for (const uRec of selectedRecommendation.units) {
        if (activeUnitRoutes[uRec.unit.unitId]) continue;
        const route = selectedRecRoutes.units[uRec.unit.unitId] ?? uRec.route;
        if (route.coordinates.length < 2) continue;
        L.polyline(route.coordinates, {
          color: '#1a73e8',
          weight: 3.5,
          opacity: 0.78,
          dashArray: '6, 5',
          lineCap: 'round'
        })
          .bindTooltip(`Preview ${uRec.unit.callSign}: ${route.etaMinutes.toFixed(1)} min`)
          .addTo(group);
      }
      if (selectedRecommendation.hospital) {
        const route = selectedRecRoutes.hospital ?? selectedRecommendation.hospital.route;
        if (route.coordinates.length >= 2) {
          L.polyline(route.coordinates, {
            color: '#188038',
            weight: 3.5,
            opacity: 0.78,
            dashArray: '6, 5',
            lineCap: 'round'
          })
            .bindTooltip(`To ${selectedRecommendation.hospital.hospital.shortName}: ${route.etaMinutes.toFixed(1)} min`)
            .addTo(group);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeTopologySig, selectedIncidentId, selectedRecommendation, selectedRecRoutes]);

  // 7. Static Hospital, Closure, and Incident pins
  const readinessBucketMin = Math.floor(nowMs / 60000);
  useEffect(() => {
    const group = staticPinGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const closure of closures) {
      if (!closure.active) continue;
      L.circle([closure.latitude, closure.longitude], {
        radius: closure.radiusMeters,
        color: '#b50909',
        weight: 2,
        dashArray: '6, 4',
        fillColor: '#f7dfd7',
        fillOpacity: 0.35
      })
        .bindTooltip(`Road closure: ${closure.label}`)
        .addTo(group);
    }

    for (const h of hospitals) {
      const readinessAgeMin = Math.round((nowMs - h.readinessUpdatedAt) / 60000);
      const isWarn = !h.accepting || readinessAgeMin > 30;
      const freeBeds = Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds);
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-hosp-pin ${isWarn ? 'is-warn' : ''}">H<span>${freeBeds}</span></div>`,
        iconSize: [38, 22],
        iconAnchor: [19, 11]
      });
      L.marker([h.latitude, h.longitude], { icon, zIndexOffset: 250 })
        .bindTooltip(
          `<strong>${h.name}</strong><br/>Level ${h.traumaLevel} · ED free: ${freeBeds}/${h.emergencyBeds}`
        )
        .addTo(group);
    }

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

      if (isSelected && inc.locationAccuracyMeters && inc.locationAccuracyMeters > 0) {
        L.circle([inc.latitude, inc.longitude], {
          radius: inc.locationAccuracyMeters,
          color: trust.status === 'fresh' ? '#1a4480' : '#a37800',
          weight: 1.5,
          dashArray: trust.status === 'fresh' ? undefined : '5, 5',
          fillColor: trust.status === 'fresh' ? '#1a73e8' : '#f29900',
          fillOpacity: 0.12
        }).addTo(group);
      }

      const pinCls = level === 'D1' ? 'is-d1' : level === 'D2' ? 'is-d2' : 'is-d3';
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
      marker.bindTooltip(`${inc.incidentId} (${level}) · ${inc.displayName} · ${trust.label}`);
      marker.on('click', () => onSelectIncident(inc.incidentId));
      marker.addTo(group);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incidents, levelsById, selectedIncidentId, onSelectIncident, hospitals, closures, readinessBucketMin]);

  // 8. Smooth pan when selecting another incident
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedIncidentId) return;
    if (initialSelectedRef.current) {
      initialSelectedRef.current = false;
      return;
    }
    const inc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (inc && inc.latitude !== null && inc.longitude !== null) {
      map.panTo([inc.latitude, inc.longitude], { animate: true, duration: 0.35 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIncidentId]);

  return (
    <div style={{ position: 'relative', flex: 1, display: 'flex', minHeight: 0 }}>
      <div
        ref={containerRef}
        className="map-canvas"
        aria-label="Bengaluru live dispatch and traffic simulation map"
      />
      <div className="map-style-switch">
        <button
          type="button"
          className={`btn btn-sm ${baseStyle === 'positron' ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setBaseStyle('positron')}
        >
          Vector Clean
        </button>
        <button
          type="button"
          className={`btn btn-sm ${baseStyle === 'liberty' ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setBaseStyle('liberty')}
        >
          Streets
        </button>
        <button
          type="button"
          className={`btn btn-sm ${baseStyle === 'raster' ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setBaseStyle('raster')}
        >
          OSM Classic
        </button>
      </div>
    </div>
  );
}
