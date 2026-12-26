/**
 * Generates fictional LIFELINE Android app `incidents` documents around Bengaluru
 * so dispatch developers can test without the live Android app.
 *
 * Usage: node scripts/seed-incidents.mjs [count]
 */
const count = Number(process.argv[2] ?? 5);
const now = Date.now();

const spots = [
  { name: 'Indiranagar 100ft Rd', lat: 12.9718, lng: 77.6412 },
  { name: 'Koramangala Sony Signal', lat: 12.9352, lng: 77.6245 },
  { name: 'Hebbal Flyover South', lat: 13.0315, lng: 77.5912 },
  { name: 'MG Road Metro', lat: 12.9756, lng: 77.6066 },
  { name: 'Jayanagar 4th Block', lat: 12.9279, lng: 77.5831 }
];

const responses = ['HELP', 'NO_RESPONSE', 'PENDING', 'SAFE'];

const incidents = Array.from({ length: count }, (_, i) => {
  const spot = spots[i % spots.length];
  const jitterLat = (Math.random() - 0.5) * 0.015;
  const jitterLng = (Math.random() - 0.5) * 0.015;
  const score = Math.floor(35 + Math.random() * 63);
  const userResponse = responses[i % responses.length];
  const state = userResponse === 'SAFE' ? 'CANCELLED' : userResponse === 'PENDING' ? 'PENDING' : 'ESCALATED';
  return {
    incidentId: `INC-SEED-${String(i + 1).padStart(3, '0')}`,
    userId: `usr-seed-${i + 1}`,
    displayName: `Demo Reporter ${i + 1}`,
    eventTimestamp: now - (i + 1) * 35_000,
    escalationTimestamp: state === 'ESCALATED' ? now - (i + 1) * 20_000 : null,
    latitude: Number((spot.lat + jitterLat).toFixed(5)),
    longitude: Number((spot.lng + jitterLng).toFixed(5)),
    locationAccuracyMeters: Math.round(10 + Math.random() * 90),
    locationTimestamp: now - (i + 1) * 25_000,
    priority: score >= 80 ? 'CRITICAL' : score >= 55 ? 'HIGH' : 'LOW',
    score,
    userResponse,
    deliveryStatus: 'DELIVERED',
    state
  };
});

console.log(JSON.stringify({ simulated: true, generatedAt: now, incidents }, null, 2));
