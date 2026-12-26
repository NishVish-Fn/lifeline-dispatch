import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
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
import { bearingDegrees } from '../lib/simulation';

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
 * Clean compact vehicle directional icon with a minimal callsign tag.
 */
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
        <svg width="28" height="28" viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="14" cy="14" r="11" fill="${bodyColor}" stroke="#ffffff" stroke-width="2" />
          <path d="M14 6.5 L19 18.5 L14 15.8 L9 18.5 Z" fill="#ffffff"/>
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
  unitOrigins,
  activeUnitRoutes,
  selectedRecRoutes,
  trafficCorridors,
  showTrafficLayer,
  trafficFactor,
  weatherFactor,
  hospitals,
  closures,
  selectedRecommendation,
  nowMs
}: LiveMapProps) {
  const [baseStyle, setBaseStyle] = useState<'clean' | 'osm'>('clean');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  const staticCorridorGroupRef = useRef<L.LayerGroup | null>(null);
  const routeGroupRef = useRef<L.LayerGroup | null>(null);
  const staticPinGroupRef = useRef<L.LayerGroup | null>(null);
  const unitLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const initialSelectedRef = useRef(true);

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

  // 1. Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: BENGALURU_CENTER,
      zoom: 13,
      zoomControl: true,
      preferCanvas: true
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);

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
      unitMarkersRef.current.clear();
    };
  }, []);

  // 2. Subtle road traffic layer (clean thin ribbons, no noisy dots)
  useEffect(() => {
    const group = staticCorridorGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!showTrafficLayer) return;

    for (const corr of trafficCorridors) {
      // Never draw straight-line diagonal dashes across buildings while OSRM is still queued
      if (corr.coordinates.length < 2 || corr.source === 'straight-line-fallback') continue;
      const status = resolveCorridorTraffic(corr.def.baseCongestion, trafficFactor, weatherFactor);
      const estSpeed = Math.max(6, Math.round(corr.def.freeSpeedKmh * status.speedFactor));
      L.polyline(corr.coordinates, {
        color: status.color,
        weight: 3.5,
        opacity: 0.62,
        lineCap: 'round',
        lineJoin: 'round'
      })
        .bindTooltip(`${corr.def.name} · ${status.label} (~${estSpeed} km/h sim)`)
        .addTo(group);
    }
  }, [trafficCorridors, showTrafficLayer, trafficFactor, weatherFactor]);

  // 3. Smooth 60 fps interpolation loop for vehicle positions & rotation
  useEffect(() => {
    let rafId = 0;
    let lastFrameMs = performance.now();

    const frame = (nowPerf: number) => {
      const dtSec = Math.min(0.1, (nowPerf - lastFrameMs) / 1000);
      lastFrameMs = nowPerf;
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
      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  // 4. Sync vehicle markers cleanly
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
      const isUnitMoving =
        u.status === 'assigned' || u.status === 'en_route' || u.status === 'on_scene' || u.status === 'transporting';
      const size = isUnitMoving ? 28 : 20;
      const iconKey = `${u.type}|${u.status}|${stale}`;
      const existing = unitMarkersRef.current.get(u.unitId);

      const tooltipText = `${u.callSign} (${u.status.replace('_', ' ')})${
        active ? ` · ${Math.round(active.speedKmh)} km/h · ETA ${active.route.etaMinutes.toFixed(1)}m` : ''
      }`;

      if (!existing) {
        const marker = L.marker([u.latitude, u.longitude], {
          icon: L.divIcon({
            className: '',
            html: buildVehicleIconHtml(u, heading, stale),
            iconSize: [size, size],
            iconAnchor: [size / 2, size / 2]
          }),
          zIndexOffset: isUnitMoving ? 1200 : 350
        }).addTo(unitGroup);
        marker.bindTooltip(tooltipText);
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
        } else if (u.activeIncidentId) {
          existing.targetHeading = bearingDegrees(existing.curLat, existing.curLng, u.latitude, u.longitude);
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
          existing.marker.setZIndexOffset(isUnitMoving ? 1200 : 350);
          existing.lastIconKey = iconKey;
        }
        existing.marker.setTooltipContent(tooltipText);
      }
    }
  }, [units, activeUnitRoutes, nowMs]);

  // 5. Crisp navigation route polylines (active & selected recommendation only — zero visual noise)
  useEffect(() => {
    const group = routeGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const u of units) {
      if ((u.status !== 'en_route' && u.status !== 'assigned' && u.status !== 'transporting') || !u.activeIncidentId) {
        continue;
      }
      const active = activeUnitRoutes[u.unitId];
      if (!active || active.route.coordinates.length < 2) continue;

      const isForSelected = u.activeIncidentId === selectedIncidentId;
      const remaining: Array<[number, number]> = [
        [u.latitude, u.longitude],
        ...active.route.coordinates.slice(active.segmentIndex + 1)
      ];
      const isFallback = active.route.source === 'straight-line-fallback';
      const routeColor = u.status === 'transporting' ? '#188038' : '#1a73e8';

      L.polyline(remaining, {
        color: '#ffffff',
        weight: isForSelected ? 7.5 : 5,
        opacity: isForSelected ? 0.9 : 0.65,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(group);

      L.polyline(remaining, {
        color: routeColor,
        weight: isForSelected ? 4.5 : 2.8,
        opacity: isForSelected ? 0.95 : 0.55,
        dashArray: isFallback ? '6, 6' : undefined,
        lineCap: 'round',
        lineJoin: 'round'
      })
        .bindTooltip(
          `${u.callSign} → ${u.status === 'transporting' ? 'Hospital' : u.activeIncidentId} (${active.route.etaMinutes.toFixed(1)}m)`
        )
        .addTo(group);
    }

    // Selected un-dispatched recommended path preview
    const selectedInc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (selectedInc && selectedInc.latitude !== null && selectedInc.longitude !== null && selectedRecommendation) {
      for (const uRec of selectedRecommendation.units) {
        if (activeUnitRoutes[uRec.unit.unitId]) continue;
        const route = selectedRecRoutes.units[uRec.unit.unitId] ?? uRec.route;
        if (route.coordinates.length < 2) continue;
        L.polyline(route.coordinates, {
          color: '#1a73e8',
          weight: 3.5,
          opacity: 0.75,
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
            opacity: 0.75,
            dashArray: '6, 5',
            lineCap: 'round'
          })
            .bindTooltip(`To ${selectedRecommendation.hospital.hospital.shortName}: ${route.etaMinutes.toFixed(1)} min`)
            .addTo(group);
        }
      }
    }
  }, [units, unitOrigins, activeUnitRoutes, selectedIncidentId, incidents, selectedRecommendation, selectedRecRoutes]);

  // 6. Closures, compact Hospital pins, and Incident pins (throttled to 1-min readiness bucket)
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

  // 7. Pan smoothly when selecting an incident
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
        className={`map-canvas ${baseStyle === 'clean' ? 'map-clean-tiles' : ''}`}
        aria-label="Bengaluru live dispatch and traffic simulation map"
      />
      <div className="map-style-switch">
        <button
          type="button"
          className={`btn btn-sm ${baseStyle === 'clean' ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setBaseStyle('clean')}
        >
          Clean Map
        </button>
        <button
          type="button"
          className={`btn btn-sm ${baseStyle === 'osm' ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setBaseStyle('osm')}
        >
          Standard
        </button>
      </div>
    </div>
  );
}
