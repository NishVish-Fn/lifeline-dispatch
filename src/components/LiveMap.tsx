import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type {
  AppIncident,
  DispatchLevel,
  DispatchUnit,
  Hospital,
  IncidentDispatchState,
  RoadClosure
} from '../types/domain';
import type { DispatchRecommendation } from '../lib/recommend';
import { evaluateLocationTrust, FRESH_LOCATION_MAX_SECONDS } from '../lib/geo';

interface LiveMapProps {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  levelsById: Record<string, DispatchLevel>;
  selectedIncidentId: string | null;
  onSelectIncident: (id: string) => void;
  units: DispatchUnit[];
  hospitals: Hospital[];
  closures: RoadClosure[];
  selectedRecommendation: DispatchRecommendation | null;
  nowMs: number;
}

const BENGALURU_CENTER: [number, number] = [12.955, 77.625];

export function LiveMap({
  incidents,
  dispatchStates,
  levelsById,
  selectedIncidentId,
  onSelectIncident,
  units,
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
      zoom: 12,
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

    // 1. Simulated road closures
    for (const closure of closures) {
      if (!closure.active) continue;
      L.circle([closure.latitude, closure.longitude], {
        radius: closure.radiusMeters,
        color: '#b50909',
        weight: 2,
        dashArray: '6, 4',
        fillColor: '#f4e3db',
        fillOpacity: 0.45
      })
        .bindTooltip(`Blocked road (simulated): ${closure.label}`, { sticky: true })
        .addTo(layerGroup);
    }

    // 2. Active moving unit route lines (visible even when another incident is selected)
    for (const u of units) {
      if ((u.status === 'en_route' || u.status === 'assigned') && u.activeIncidentId) {
        const tgt = incidents.find((i) => i.incidentId === u.activeIncidentId);
        if (tgt && tgt.latitude !== null && tgt.longitude !== null) {
          L.polyline(
            [
              [u.latitude, u.longitude],
              [tgt.latitude, tgt.longitude]
            ],
            {
              color: '#005ea2',
              weight: 2.5,
              dashArray: '5, 5',
              opacity: 0.75
            }
          )
            .bindTooltip(`${u.callSign} en route → ${tgt.incidentId}`)
            .addTo(layerGroup);
        }
      } else if (u.status === 'transporting' && u.activeIncidentId) {
        const recHospId = dispatchStates[u.activeIncidentId]?.recommendedHospitalId;
        const targetHosp =
          hospitals.find((h) => h.hospitalId === recHospId) ?? hospitals[0];
        if (targetHosp) {
          L.polyline(
            [
              [u.latitude, u.longitude],
              [targetHosp.latitude, targetHosp.longitude]
            ],
            {
              color: '#2b7a3d',
              weight: 2.5,
              dashArray: '4, 5',
              opacity: 0.85
            }
          )
            .bindTooltip(`${u.callSign} transporting → ${targetHosp.shortName}`)
            .addTo(layerGroup);
        }
      }
    }

    // 2b. Recommended route lines for selected incident (straight-line fallback clearly dashed)
    const selectedInc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (
      selectedInc &&
      selectedInc.latitude !== null &&
      selectedInc.longitude !== null &&
      selectedRecommendation
    ) {
      for (const uRec of selectedRecommendation.units) {
        L.polyline(uRec.route.coordinates, {
          color: '#1a4480',
          weight: 3,
          dashArray: uRec.route.source === 'straight-line-fallback' ? '6, 6' : undefined,
          opacity: 0.9
        })
          .bindTooltip(
            `${uRec.unit.callSign} → ${selectedInc.incidentId}: ${uRec.route.etaMinutes} min (${uRec.route.source === 'straight-line-fallback' ? 'straight-line fallback' : uRec.route.source})`
          )
          .addTo(layerGroup);
      }
      if (selectedRecommendation.hospital) {
        L.polyline(selectedRecommendation.hospital.route.coordinates, {
          color: '#2e8540',
          weight: 3,
          dashArray:
            selectedRecommendation.hospital.route.source === 'straight-line-fallback'
              ? '4, 6'
              : undefined,
          opacity: 0.9
        })
          .bindTooltip(
            `${selectedInc.incidentId} → ${selectedRecommendation.hospital.hospital.shortName}: ${selectedRecommendation.hospital.route.etaMinutes} min`
          )
          .addTo(layerGroup);
      }
    }

    // 3. Fictional hospitals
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
            !h.accepting ? 'NOT ACCEPTING' : readinessAgeMin > 30 ? `Unconfirmed (${readinessAgeMin}m ago)` : `Updated ${readinessAgeMin}m ago`
          }`
        )
        .addTo(layerGroup);
    }

    // 4. Fictional units
    for (const u of units) {
      const ageSec = Math.max(0, Math.round((nowMs - u.locationUpdatedAt) / 1000));
      const stale = ageSec > FRESH_LOCATION_MAX_SECONDS;
      const cls = stale
        ? 'll-marker-unit-stale'
        : u.status === 'available'
          ? 'll-marker-unit'
          : 'll-marker-unit-busy';
      const statusTag =
        u.status === 'en_route'
          ? ' ▸'
          : u.status === 'transporting'
            ? ' →H'
            : u.status === 'on_scene'
              ? ' ●'
              : u.status === 'assigned'
                ? ' *'
                : '';
      const shortTag = `${u.unitId}${statusTag}`;
      const icon = L.divIcon({
        className: '',
        html: `<div class="ll-marker ${cls}">${shortTag}</div>`,
        iconSize: [74, 22],
        iconAnchor: [37, 11]
      });
      L.marker([u.latitude, u.longitude], { icon })
        .bindTooltip(`${u.callSign} — ${u.label} · Status: ${u.status} · GPS age: ${ageSec} s${stale ? ' (STALE)' : ''}`)
        .addTo(layerGroup);
    }

    // 5. Incidents with GPS accuracy circle (never show old/inaccurate as exact!)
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
          color: trust.status === 'fresh' ? '#1a4480' : '#b58900',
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

      const marker = L.marker([inc.latitude, inc.longitude], { icon, zIndexOffset: isSelected ? 1000 : 200 });
      marker.bindTooltip(
        `${inc.incidentId} (${label}) · Score ${inc.score}/100 · ${trust.label}`
      );
      marker.on('click', () => onSelectIncident(inc.incidentId));
      marker.addTo(layerGroup);
    }
  }, [incidents, dispatchStates, levelsById, selectedIncidentId, onSelectIncident, units, hospitals, closures, selectedRecommendation, nowMs]);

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
    // Only re-pan when the user selects a different incident
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIncidentId]);

  return <div ref={containerRef} className="map-canvas" aria-label="Bengaluru live dispatch simulation map" />;
}
