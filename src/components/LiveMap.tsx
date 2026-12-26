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

type MapStyleKey = 'clean' | 'dark' | 'osm';

const BENGALURU_CENTER: [number, number] = [12.954, 77.625];

const TILE_PROVIDERS: Record<
  MapStyleKey,
  { url: string; refUrl?: string; fallbackUrl: string; attribution: string; subdomains?: string }
> = {
  clean: {
    url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
    fallbackUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    subdomains: 'abc',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, Tiles style by <a href="https://www.hotosm.org/">HOT</a>'
  },
  dark: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    refUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    fallbackUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution:
      'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ'
  },
  osm: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    fallbackUrl: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
    subdomains: 'abc',
    attribution:
      'Tiles &copy; Esri &mdash; Source: Esri, TomTom, Garmin, FAO, USGS, OpenStreetMap contributors'
  }
};

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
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
    ? '#b45309'
    : isAmb
      ? unit.status === 'transporting'
        ? '#059669'
        : '#2563eb'
      : isPol
        ? '#1e293b'
        : isFire
          ? '#dc2626'
          : '#0d9488';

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
        : unit.status === 'on_scene'
          ? 'll-veh-ring-scene'
          : '';

  return `
    <div class="ll-veh-wrap">
      <div class="ll-veh-rot ${ringClass}" style="transform: rotate(${headingDeg.toFixed(1)}deg);">
        <svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="15" cy="15" r="12" fill="${bodyColor}" stroke="#ffffff" stroke-width="2.2" />
          <path d="M15 6.8 L20.4 19.6 L15 16.6 L9.6 19.6 Z" fill="#ffffff"/>
        </svg>
      </div>
      <div class="ll-veh-label">${unit.unitId}</div>
    </div>
  `;
}

function activeRouteMatchesUnit(
  unit: DispatchUnit,
  active: ActiveUnitRouteState | undefined
): active is ActiveUnitRouteState {
  if (!active || !unit.activeIncidentId) return false;
  if (unit.status === 'transporting') {
    return active.targetKey.startsWith(`${unit.unitId}|transporting|${unit.activeIncidentId}|`);
  }
  if (unit.status === 'assigned' || unit.status === 'en_route') {
    return (
      active.targetKey.startsWith(`${unit.unitId}|`) &&
      active.targetKey.includes(`|${unit.activeIncidentId}|`) &&
      !active.targetKey.startsWith(`${unit.unitId}|transporting|`)
    );
  }
  return false;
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
  const [baseStyle, setBaseStyle] = useState<MapStyleKey>('clean');
  const [tileFallbackUsed, setTileFallbackUsed] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const tileRefLayerRef = useRef<L.TileLayer | null>(null);

  const staticCorridorGroupRef = useRef<L.LayerGroup | null>(null);
  const previewRouteGroupRef = useRef<L.LayerGroup | null>(null);
  const activeRouteGroupRef = useRef<L.LayerGroup | null>(null);
  const staticPinGroupRef = useRef<L.LayerGroup | null>(null);
  const unitLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const initialSelectedRef = useRef(true);
  const onSelectIncidentRef = useRef(onSelectIncident);
  onSelectIncidentRef.current = onSelectIncident;

  const activePolylinesRef = useRef<
    Map<
      string,
      {
        casing: L.Polyline;
        line: L.Polyline;
        lastSig: string;
        tooltip: string;
      }
    >
  >(new Map());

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
        lastTooltip: string;
      }
    >
  >(new Map());

  // 1. Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: BENGALURU_CENTER,
      zoom: 13,
      minZoom: 10,
      maxZoom: 19,
      zoomControl: false,
      preferCanvas: true
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    staticCorridorGroupRef.current = L.layerGroup().addTo(map);
    previewRouteGroupRef.current = L.layerGroup().addTo(map);
    activeRouteGroupRef.current = L.layerGroup().addTo(map);
    staticPinGroupRef.current = L.layerGroup().addTo(map);
    unitLayerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    ro.observe(el);

    const raf1 = window.requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    const t1 = window.setTimeout(() => map.invalidateSize({ animate: false }), 250);

    return () => {
      window.cancelAnimationFrame(raf1);
      window.clearTimeout(t1);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      tileRefLayerRef.current = null;
      activePolylinesRef.current.clear();
      unitMarkersRef.current.clear();
    };
  }, []);

  // 1b. Swap basemap layer cleanly with automatic fallback on tile errors
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    setTileFallbackUsed(false);
    const provider = TILE_PROVIDERS[baseStyle];
    let errorCount = 0;
    let switchedToFallback = false;

    const attachLayer = (url: string, isFallback: boolean, refUrl?: string) => {
      if (tileLayerRef.current) {
        map.removeLayer(tileLayerRef.current);
        tileLayerRef.current = null;
      }
      if (tileRefLayerRef.current) {
        map.removeLayer(tileRefLayerRef.current);
        tileRefLayerRef.current = null;
      }
      const layer = L.tileLayer(url, {
        maxZoom: 19,
        maxNativeZoom: url.includes('arcgisonline') ? 16 : 19,
        subdomains: url.includes('{s}') ? (provider.subdomains ?? 'abc') : 'abc',
        attribution: provider.attribution
      });
      layer.on('tileerror', () => {
        errorCount += 1;
        if (!isFallback && !switchedToFallback && errorCount >= 4) {
          switchedToFallback = true;
          setTileFallbackUsed(true);
          attachLayer(provider.fallbackUrl, true);
        }
      });
      layer.addTo(map);
      layer.bringToBack();
      tileLayerRef.current = layer;

      if (refUrl && !isFallback) {
        const refLayer = L.tileLayer(refUrl, {
          maxZoom: 19,
          maxNativeZoom: 16,
          pane: 'tilePane',
          opacity: 0.9
        });
        refLayer.addTo(map);
        tileRefLayerRef.current = refLayer;
      }
    };

    attachLayer(provider.url, false, provider.refUrl);
  }, [baseStyle]);

  // 2. Road traffic corridor layer (shows subtle dashed geometry while OSRM is loading, solid once fetched)
  useEffect(() => {
    const group = staticCorridorGroupRef.current;
    if (!group) return;
    group.clearLayers();
    if (!showTrafficLayer) return;

    for (const corr of trafficCorridors) {
      if (corr.coordinates.length < 2) continue;
      const isApprox = corr.source === 'straight-line-fallback';
      const status = resolveCorridorTraffic(corr.def.baseCongestion, trafficFactor, weatherFactor);
      const estSpeed = Math.max(6, Math.round(corr.def.freeSpeedKmh * status.speedFactor));

      if (!isApprox) {
        L.polyline(corr.coordinates, {
          color: baseStyle === 'dark' ? '#0f172a' : '#ffffff',
          weight: 6,
          opacity: baseStyle === 'dark' ? 0.55 : 0.72,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(group);
      }

      L.polyline(corr.coordinates, {
        color: status.color,
        weight: isApprox ? 2.2 : 3.6,
        opacity: isApprox ? 0.42 : 0.78,
        dashArray: isApprox ? '5, 6' : undefined,
        lineCap: 'round',
        lineJoin: 'round'
      })
        .bindTooltip(
          `<strong>${corr.def.name}</strong><br/>${status.label} · ~${estSpeed} km/h sim${isApprox ? ' (awaiting road path)' : ''}`
        )
        .addTo(group);
    }
  }, [trafficCorridors, showTrafficLayer, trafficFactor, weatherFactor, baseStyle]);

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

  // 4. Sync vehicle markers cleanly (only update tooltip text when changed)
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
      const matchedActive = activeRouteMatchesUnit(u, activeUnitRoutes[u.unitId])
        ? activeUnitRoutes[u.unitId]
        : undefined;
      const heading = matchedActive?.headingDeg ?? 0;
      const isUnitMoving =
        u.status === 'assigned' || u.status === 'en_route' || u.status === 'on_scene' || u.status === 'transporting';
      const size = isUnitMoving ? 30 : 22;
      const iconKey = `${u.type}|${u.status}|${stale}`;
      const existing = unitMarkersRef.current.get(u.unitId);

      const tooltipText = `<strong>${u.callSign}</strong> · ${u.status.replace('_', ' ')}${
        matchedActive
          ? `<br/>${Math.round(matchedActive.speedKmh)} km/h · ETA ${matchedActive.route.etaMinutes.toFixed(1)}m (${matchedActive.route.source})`
          : u.activeIncidentId
            ? `<br/>${u.activeIncidentId}`
            : `<br/>${u.homeZone}`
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
          lastIconKey: iconKey,
          lastTooltip: tooltipText
        });
      } else {
        existing.targetLat = u.latitude;
        existing.targetLng = u.longitude;
        if (matchedActive && matchedActive.route.coordinates.length >= 2) {
          existing.targetHeading = heading;
        } else if (u.activeIncidentId && (Math.abs(u.latitude - existing.curLat) > 1e-6 || Math.abs(u.longitude - existing.curLng) > 1e-6)) {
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
        if (existing.lastTooltip !== tooltipText) {
          existing.marker.setTooltipContent(tooltipText);
          existing.lastTooltip = tooltipText;
        }
      }
    }
  }, [units, activeUnitRoutes, nowMs]);

  // 5a. Active unit route polylines updated IN PLACE (zero flicker, preserves hover tooltips!)
  useEffect(() => {
    const group = activeRouteGroupRef.current;
    if (!group) return;

    const keepIds = new Set<string>();

    for (const u of units) {
      const active = activeUnitRoutes[u.unitId];
      if (!activeRouteMatchesUnit(u, active) || active.route.coordinates.length < 2) continue;

      keepIds.add(u.unitId);
      const isForSelected = u.activeIncidentId === selectedIncidentId;
      const remaining: Array<[number, number]> = [
        [u.latitude, u.longitude],
        ...active.route.coordinates.slice(active.segmentIndex + 1)
      ];
      const isFallback = active.route.source === 'straight-line-fallback';
      const routeColor = u.status === 'transporting' ? '#059669' : '#2563eb';
      const sig = `${isForSelected}|${routeColor}|${isFallback}`;
      const tooltip = `<strong>${u.callSign}</strong> → ${u.status === 'transporting' ? (active.route.toLabel ?? 'Hospital') : u.activeIncidentId}<br/>ETA ${active.route.etaMinutes.toFixed(1)} min · ${active.route.distanceKm.toFixed(1)} km (${active.route.source})`;

      const existing = activePolylinesRef.current.get(u.unitId);
      if (!existing) {
        const casing = L.polyline(remaining, {
          color: baseStyle === 'dark' ? '#0f172a' : '#ffffff',
          weight: isForSelected ? 8 : 5.5,
          opacity: isForSelected ? 0.92 : 0.65,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(group);

        const line = L.polyline(remaining, {
          color: routeColor,
          weight: isForSelected ? 4.8 : 3,
          opacity: isForSelected ? 0.96 : 0.62,
          dashArray: isFallback ? '6, 6' : undefined,
          lineCap: 'round',
          lineJoin: 'round'
        })
          .bindTooltip(tooltip)
          .addTo(group);

        activePolylinesRef.current.set(u.unitId, { casing, line, lastSig: sig, tooltip });
      } else {
        existing.casing.setLatLngs(remaining);
        existing.line.setLatLngs(remaining);
        existing.casing.setStyle({
          color: baseStyle === 'dark' ? '#0f172a' : '#ffffff',
          weight: isForSelected ? 8 : 5.5,
          opacity: isForSelected ? 0.92 : 0.65
        });
        if (existing.lastSig !== sig) {
          existing.line.setStyle({
            color: routeColor,
            weight: isForSelected ? 4.8 : 3,
            opacity: isForSelected ? 0.96 : 0.62,
            dashArray: isFallback ? '6, 6' : undefined
          });
          existing.lastSig = sig;
        }
        if (existing.tooltip !== tooltip) {
          existing.line.setTooltipContent(tooltip);
          existing.tooltip = tooltip;
        }
      }
    }

    for (const [uid, rec] of activePolylinesRef.current.entries()) {
      if (!keepIds.has(uid)) {
        group.removeLayer(rec.casing);
        group.removeLayer(rec.line);
        activePolylinesRef.current.delete(uid);
      }
    }
  }, [units, unitOrigins, activeUnitRoutes, selectedIncidentId, baseStyle]);

  // 5b. Selected un-dispatched recommended path preview & rejected detour alternatives (memoized key)
  const previewKey = useMemoKeyPreview(
    selectedIncidentId,
    incidents,
    selectedRecommendation,
    selectedRecRoutes,
    activeUnitRoutes,
    units,
    baseStyle
  );

  useEffect(() => {
    const group = previewRouteGroupRef.current;
    if (!group) return;
    group.clearLayers();

    const selectedInc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (!selectedInc || selectedInc.latitude === null || selectedInc.longitude === null || !selectedRecommendation) {
      return;
    }

    for (const uRec of selectedRecommendation.units) {
      if (activeRouteMatchesUnit(uRec.unit, activeUnitRoutes[uRec.unit.unitId])) continue;
      const route = selectedRecRoutes.units[uRec.unit.unitId] ?? uRec.route;
      if (route.coordinates.length < 2) continue;

      if (route.rejectedAlternatives?.length) {
        for (const alt of route.rejectedAlternatives.slice(0, 2)) {
          if (alt.coordinates.length < 2) continue;
          L.polyline(alt.coordinates, {
            color: baseStyle === 'dark' ? '#64748b' : '#94a3b8',
            weight: 2,
            opacity: 0.45,
            dashArray: '4, 6',
            lineCap: 'round'
          })
            .bindTooltip(`Rejected route: ${alt.reason}`)
            .addTo(group);
        }
      }

      L.polyline(route.coordinates, {
        color: '#2563eb',
        weight: 3.5,
        opacity: 0.82,
        dashArray: route.source === 'straight-line-fallback' ? '4, 7' : '8, 6',
        lineCap: 'round'
      })
        .bindTooltip(
          `Preview <strong>${uRec.unit.callSign}</strong>: ${route.etaMinutes.toFixed(1)} min · ${route.distanceKm.toFixed(1)} km (${route.source})`
        )
        .addTo(group);
    }

    if (selectedRecommendation.hospital) {
      const route = selectedRecRoutes.hospital ?? selectedRecommendation.hospital.route;
      if (route.coordinates.length >= 2) {
        L.polyline(route.coordinates, {
          color: '#059669',
          weight: 3.5,
          opacity: 0.82,
          dashArray: route.source === 'straight-line-fallback' ? '4, 7' : '8, 6',
          lineCap: 'round'
        })
          .bindTooltip(
            `To <strong>${selectedRecommendation.hospital.hospital.shortName}</strong>: ${route.etaMinutes.toFixed(1)} min · ${route.distanceKm.toFixed(1)} km`
          )
          .addTo(group);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  // 6. Closures, compact Hospital pins, and Incident pins (throttled to 1-min readiness bucket)
  const readinessBucketMin = Math.floor(nowMs / 60000);
  const pinsSignature = `${selectedIncidentId}|${readinessBucketMin}|${closures
    .map((c) => `${c.id}:${c.active}`)
    .join(',')}|${hospitals
    .map((h) => `${h.hospitalId}:${h.accepting}:${h.emergencyBeds - h.reservedEmergencyBeds}:${Math.round(h.readinessUpdatedAt / 60000)}`)
    .join(',')}|${incidents
    .map((i) => `${i.incidentId}:${i.state}:${levelsById[i.incidentId] ?? 'D3'}:${i.latitude?.toFixed(4)}:${i.longitude?.toFixed(4)}`)
    .join(',')}`;

  useEffect(() => {
    const group = staticPinGroupRef.current;
    if (!group) return;
    group.clearLayers();

    for (const closure of closures) {
      if (!closure.active) continue;
      L.circle([closure.latitude, closure.longitude], {
        radius: closure.radiusMeters,
        color: '#dc2626',
        weight: 2,
        dashArray: '6, 5',
        fillColor: '#fca5a5',
        fillOpacity: 0.24
      })
        .bindTooltip(`<strong>Road closure</strong><br/>${closure.label}`)
        .addTo(group);
    }

    for (const h of hospitals) {
      const readinessAgeMin = Math.round((nowMs - h.readinessUpdatedAt) / 60000);
      const isWarn = !h.accepting || readinessAgeMin > 30;
      const freeBeds = Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds);
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-hosp-pin ${isWarn ? 'is-warn' : ''}">H<span>${freeBeds}</span></div>`,
        iconSize: [42, 24],
        iconAnchor: [21, 12]
      });
      L.marker([h.latitude, h.longitude], { icon, zIndexOffset: 250 })
        .bindTooltip(
          `<strong>${h.name}</strong><br/>Level ${h.traumaLevel} · ED free: ${freeBeds}/${h.emergencyBeds}${
            !h.accepting ? ' (Paused)' : readinessAgeMin > 30 ? ' (Readiness stale)' : ''
          }`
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
          color: trust.status === 'fresh' ? '#2563eb' : '#d97706',
          weight: 1.5,
          dashArray: trust.status === 'fresh' ? undefined : '5, 5',
          fillColor: trust.status === 'fresh' ? '#3b82f6' : '#f59e0b',
          fillOpacity: 0.14,
          interactive: false
        }).addTo(group);
      }

      const pinCls = level === 'D1' ? 'is-d1' : level === 'D2' ? 'is-d2' : 'is-d3';
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-inc-pin ${pinCls} ${isSelected ? 'is-selected' : ''}">${
          inc.state === 'PENDING' ? 'P' : level
        }</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });

      const marker = L.marker([inc.latitude, inc.longitude], {
        icon,
        zIndexOffset: isSelected ? 1100 : 400
      });
      marker.bindTooltip(
        `<strong>${inc.incidentId} (${level})</strong><br/>${inc.displayName} · ${trust.label}`
      );
      marker.on('click', () => onSelectIncidentRef.current(inc.incidentId));
      marker.addTo(group);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinsSignature]);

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

  const handleRecenter = () => {
    mapRef.current?.setView(BENGALURU_CENTER, 13, { animate: true });
  };

  const handleFitAll = () => {
    const map = mapRef.current;
    if (!map) return;
    const pts: L.LatLngExpression[] = [];
    for (const inc of incidents) {
      if (inc.latitude !== null && inc.longitude !== null) pts.push([inc.latitude, inc.longitude]);
    }
    for (const u of units) {
      pts.push([u.latitude, u.longitude]);
    }
    if (pts.length >= 2) {
      map.fitBounds(L.latLngBounds(pts), { padding: [48, 48], maxZoom: 15, animate: true });
    } else if (pts.length === 1) {
      map.setView(pts[0], 14, { animate: true });
    }
  };

  return (
    <div className={`map-stage ${baseStyle === 'dark' ? 'is-dark-map' : ''}`}>
      <div
        ref={containerRef}
        className={`map-canvas ${baseStyle === 'clean' ? 'map-clean-tiles' : ''}`}
        aria-label="Bengaluru live dispatch and traffic simulation map"
      />
      <div className="map-floating-controls" role="group" aria-label="Map style and view controls">
        <div className="map-style-switch">
          {([
            ['clean', 'Light'],
            ['dark', 'Dark'],
            ['osm', 'Street']
          ] as Array<[MapStyleKey, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`map-ctrl-btn ${baseStyle === key ? 'is-active' : ''}`}
              onClick={() => setBaseStyle(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="map-style-switch">
          <button
            type="button"
            className="map-ctrl-btn"
            onClick={handleRecenter}
            title="Recenter on Bengaluru"
          >
            Center
          </button>
          <button
            type="button"
            className="map-ctrl-btn"
            onClick={handleFitAll}
            title="Fit all incidents and units"
          >
            Fit all
          </button>
        </div>
      </div>

      {tileFallbackUsed && (
        <div className="map-fallback-pill" role="status">
          Primary map tiles unreachable — switched to fallback tiles
        </div>
      )}
    </div>
  );
}

function useMemoKeyPreview(
  selectedIncidentId: string | null,
  incidents: AppIncident[],
  selectedRecommendation: DispatchRecommendation | null,
  selectedRecRoutes: { units: Record<string, RouteEstimate>; hospital: RouteEstimate | null },
  activeUnitRoutes: Record<string, ActiveUnitRouteState>,
  _units: DispatchUnit[],
  baseStyle: MapStyleKey
): string {
  const inc = incidents.find((i) => i.incidentId === selectedIncidentId);
  const unitKeys = (selectedRecommendation?.units ?? [])
    .map((uRec) => {
      const r = selectedRecRoutes.units[uRec.unit.unitId] ?? uRec.route;
      const isActive = activeRouteMatchesUnit(uRec.unit, activeUnitRoutes[uRec.unit.unitId]);
      return `${uRec.unit.unitId}:${isActive}:${r.source}:${r.coordinates.length}:${r.etaMinutes}`;
    })
    .join(',');
  const hosp = selectedRecommendation?.hospital;
  const hRoute = hosp ? (selectedRecRoutes.hospital ?? hosp.route) : null;
  const hospKey = hosp && hRoute ? `${hosp.hospital.hospitalId}:${hRoute.source}:${hRoute.coordinates.length}:${hRoute.etaMinutes}` : '';
  return `${selectedIncidentId ?? ''}|${inc?.latitude ?? ''}|${inc?.longitude ?? ''}|${baseStyle}|${unitKeys}|${hospKey}`;
}
