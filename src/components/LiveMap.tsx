import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  resolveCorridorTraffic,
  segmentTrafficAtIndex,
  type TrafficCorridorDef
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

export interface ActiveUnitRouteState {
  targetKey: string;
  route: RouteEstimate;
  progressKm: number;
  segmentIndex: number;
  headingDeg: number;
  slowedForTurn: boolean;
  trafficStatus: 'free' | 'moderate' | 'heavy';
}

export interface LoadedCorridor {
  def: TrafficCorridorDef;
  coordinates: Array<[number, number]>;
  source: RouteEstimate['source'];
}

interface LiveMapProps {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  levelsById: Record<string, DispatchLevel>;
  selectedIncidentId: string | null;
  onSelectIncident: (id: string) => void;
  units: DispatchUnit[];
  activeUnitRoutes: Record<string, ActiveUnitRouteState>;
  selectedRecRoutes: {
    units: Record<string, RouteEstimate>;
    hospital: RouteEstimate | null;
  };
  trafficCorridors: LoadedCorridor[];
  showTrafficLayer: boolean;
  trafficFactor: number;
  weatherFactor: number;
  hospitals: Hospital[];
  closures: RoadClosure[];
  selectedRecommendation: DispatchRecommendation | null;
  nowMs: number;
}

const BENGALURU_CENTER: [number, number] = [12.952, 77.628];

export function LiveMap({
  incidents,
  dispatchStates,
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
  hospitals,
  closures,
  selectedRecommendation,
  nowMs
}: LiveMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  const initialSelectedRef = useRef(true);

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
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    overlayRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      overlayRef.current = null;
    };
  }, []);

  useEffect(() => {
    const layerGroup = overlayRef.current;
    const map = mapRef.current;
    if (!layerGroup || !map) return;

    layerGroup.clearLayers();

    // 1. Live Simulated Arterial Traffic Layer (Google-Maps-style Green/Amber/Red corridors on real streets)
    if (showTrafficLayer) {
      for (const corr of trafficCorridors) {
        if (corr.coordinates.length < 2) continue;
        const status = resolveCorridorTraffic(corr.def.baseCongestion, trafficFactor, weatherFactor);
        const estSpeed = Math.max(6, Math.round(corr.def.freeSpeedKmh * status.speedFactor));

        // Subtle dark casing so traffic colors pop clearly over OSM roads
        L.polyline(corr.coordinates, {
          color: '#1b1b1b',
          weight: 8,
          opacity: 0.28
        }).addTo(layerGroup);

        L.polyline(corr.coordinates, {
          color: status.color,
          weight: 5,
          opacity: 0.85,
          dashArray: corr.source === 'straight-line-fallback' ? '6, 5' : undefined
        })
          .bindTooltip(`${corr.def.name} · ${status.label} (~${estSpeed} km/h simulated)`)
          .addTo(layerGroup);

        // Compact pill label at midpoint of each major corridor
        const midIdx = Math.floor(corr.coordinates.length / 2);
        const midPt = corr.coordinates[midIdx];
        const tagCls =
          status.level === 'heavy'
            ? 'll-traffic-heavy'
            : status.level === 'moderate'
              ? 'll-traffic-mod'
              : 'll-traffic-free';
        L.marker(midPt, {
          icon: L.divIcon({
            className: '',
            html: `<div class="ll-traffic-pill ${tagCls}">${estSpeed} km/h · ${
              status.level === 'heavy' ? 'JAM' : status.level === 'moderate' ? 'SLOW' : 'FREE'
            }</div>`,
            iconSize: [86, 18],
            iconAnchor: [43, 9]
          }),
          interactive: false,
          zIndexOffset: 50
        }).addTo(layerGroup);
      }
    }

    // 2. Simulated road closures
    for (const closure of closures) {
      if (!closure.active) continue;
      L.circle([closure.latitude, closure.longitude], {
        radius: closure.radiusMeters,
        color: '#b50909',
        weight: 2,
        dashArray: '6, 4',
        fillColor: '#f7dfd7',
        fillOpacity: 0.45
      })
        .bindTooltip(`Blocked road (simulated): ${closure.label}`, { sticky: true })
        .addTo(layerGroup);
    }

    // 3. Real road routes for all active moving units (segment-by-segment traffic color + completed trail)
    for (const u of units) {
      if (
        (u.status !== 'en_route' && u.status !== 'assigned' && u.status !== 'transporting') ||
        !u.activeIncidentId
      ) {
        continue;
      }

      const active = activeUnitRoutes[u.unitId];
      const isTransport = u.status === 'transporting';
      const fallbackColor = isTransport ? '#2b7a3d' : '#1a4480';

      if (active && active.route.coordinates.length >= 2) {
        const coords = active.route.coordinates;
        const isFallback = active.route.source === 'straight-line-fallback';

        // Completed trail behind unit (muted thin line)
        if (active.segmentIndex > 0) {
          const passed = [
            ...coords.slice(0, active.segmentIndex + 1),
            [u.latitude, u.longitude] as [number, number]
          ];
          L.polyline(passed, {
            color: '#4a535e',
            weight: 3,
            opacity: 0.4
          }).addTo(layerGroup);
        }

        // Remaining route ahead — dark casing + traffic-colored segments (or solid transport green)
        if (showTrafficLayer && !isFallback) {
          const totalSegs = Math.max(1, coords.length - 1);
          for (let i = active.segmentIndex; i < coords.length - 1; i++) {
            const pA: [number, number] =
              i === active.segmentIndex ? [u.latitude, u.longitude] : coords[i];
            const pB = coords[i + 1];
            const segT = segmentTrafficAtIndex(
              active.targetKey,
              i,
              totalSegs,
              trafficFactor,
              weatherFactor
            );
            L.polyline([pA, pB], {
              color: '#162e51',
              weight: 7,
              opacity: 0.65
            }).addTo(layerGroup);
            L.polyline([pA, pB], {
              color: segT.color,
              weight: 4.5,
              opacity: 0.96
            })
              .bindTooltip(
                `${u.callSign} (${u.status}) · ${segT.label} (sim) · ${active.route.distanceKm.toFixed(1)} km · ${active.route.source} road route`
              )
              .addTo(layerGroup);
          }
        } else {
          const ahead = [
            [u.latitude, u.longitude] as [number, number],
            ...coords.slice(active.segmentIndex + 1)
          ];
          L.polyline(ahead, {
            color: fallbackColor,
            weight: isFallback ? 2.5 : 4.5,
            dashArray: isFallback ? '6, 6' : undefined,
            opacity: 0.92
          })
            .bindTooltip(
              `${u.callSign} (${u.status}) · ${active.route.distanceKm.toFixed(1)} km · ${
                isFallback ? 'straight-line fallback' : `${active.route.source} road route`
              }`
            )
            .addTo(layerGroup);
        }
      }
    }

    // 4. Recommended road routes for selected incident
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
        L.polyline(route.coordinates, {
          color: '#005ea2',
          weight: isFallback ? 2.5 : 4,
          dashArray: isFallback ? '6, 6' : undefined,
          opacity: 0.85
        })
          .bindTooltip(
            `Recommended: ${uRec.unit.callSign} → ${selectedInc.incidentId}: ${route.etaMinutes.toFixed(1)} min (${route.distanceKm.toFixed(1)} km, ${isFallback ? 'straight-line fallback' : `${route.source} road route`})`
          )
          .addTo(layerGroup);
      }
      if (selectedRecommendation.hospital) {
        const route = selectedRecRoutes.hospital ?? selectedRecommendation.hospital.route;
        const isFallback = route.source === 'straight-line-fallback';
        L.polyline(route.coordinates, {
          color: '#1e602e',
          weight: isFallback ? 2.5 : 4,
          dashArray: isFallback ? '4, 6' : undefined,
          opacity: 0.85
        })
          .bindTooltip(
            `Hospital route: ${selectedInc.incidentId} → ${selectedRecommendation.hospital.hospital.shortName}: ${route.etaMinutes.toFixed(1)} min (${route.distanceKm.toFixed(1)} km, ${isFallback ? 'straight-line fallback' : `${route.source} road route`})`
          )
          .addTo(layerGroup);
      }
    }

    // 5. Fictional hospitals
    for (const h of hospitals) {
      const readinessAgeMin = Math.round((nowMs - h.readinessUpdatedAt) / 60000);
      const isWarn = !h.accepting || readinessAgeMin > 30;
      const availableBeds = Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds);
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-marker ${isWarn ? 'll-marker-hospital-warn' : 'll-marker-hospital'}">H ${h.traumaLevel} (${availableBeds})</div>`,
        iconSize: [74, 22],
        iconAnchor: [37, 11]
      });
      L.marker([h.latitude, h.longitude], { icon })
        .bindTooltip(
          `${h.name} · Level ${h.traumaLevel} · ED beds: ${availableBeds}/${h.emergencyBeds} · ${
            !h.accepting
              ? 'NOT ACCEPTING'
              : readinessAgeMin > 30
                ? `Unconfirmed (${readinessAgeMin}m ago)`
                : `Updated ${readinessAgeMin}m ago`
          }`
        )
        .addTo(layerGroup);
    }

    // 6. Fictional units (live movement + traffic status tag)
    for (const u of units) {
      const ageSec = Math.max(0, Math.round((nowMs - u.locationUpdatedAt) / 1000));
      const stale = ageSec > FRESH_LOCATION_MAX_SECONDS;
      const active = activeUnitRoutes[u.unitId];
      const cls = stale
        ? 'll-marker-unit-stale'
        : u.status === 'available'
          ? 'll-marker-unit'
          : u.status === 'transporting'
            ? 'll-marker-unit-transport'
            : 'll-marker-unit-busy';
      const statusTag =
        u.status === 'en_route'
          ? active?.trafficStatus === 'heavy'
            ? ' JAM'
            : active?.slowedForTurn
              ? ' TURN'
              : ' EN'
          : u.status === 'transporting'
            ? ' →H'
            : u.status === 'on_scene'
              ? ' OS'
              : u.status === 'assigned'
                ? ' *'
                : '';
      const shortTag = `${u.unitId}${statusTag}`;
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-marker ${cls}">${shortTag}</div>`,
        iconSize: [84, 22],
        iconAnchor: [42, 11]
      });
      L.marker([u.latitude, u.longitude], {
        icon,
        zIndexOffset: u.status === 'available' ? 300 : 900
      })
        .bindTooltip(
          `${u.callSign} — ${u.label} · Status: ${u.status}${
            active
              ? ` · ${active.route.source} route (${active.progressKm.toFixed(2)}/${active.route.distanceKm.toFixed(2)} km) · Traffic: ${active.trafficStatus}`
              : ''
          } · GPS age: ${ageSec} s${stale ? ' (STALE)' : ''}`
        )
        .addTo(layerGroup);
    }

    // 7. Incidents with GPS accuracy circle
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
          fillColor: trust.status === 'fresh' ? '#1a4480' : '#e5a000',
          fillOpacity: isSelected ? 0.16 : 0.08
        }).addTo(layerGroup);
      }

      const levelClass =
        level === 'D1' ? 'll-marker-d1' : level === 'D2' ? 'll-marker-d2' : 'll-marker-d3';
      const label = inc.state === 'PENDING' ? 'PEND' : level;
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-marker ${levelClass} ${isSelected ? 'll-marker-selected' : ''}">${label} · ${inc.incidentId.slice(-3)}</div>`,
        iconSize: [70, 22],
        iconAnchor: [35, 11]
      });

      const marker = L.marker([inc.latitude, inc.longitude], {
        icon,
        zIndexOffset: isSelected ? 1000 : 200
      });
      marker.bindTooltip(`${inc.incidentId} (${label}) · Score ${inc.score}/100 · ${trust.label}`);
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
  ]);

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

  return <div ref={containerRef} className="map-canvas" aria-label="Bengaluru live dispatch simulation map" />;
}
