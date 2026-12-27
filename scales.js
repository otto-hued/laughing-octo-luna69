// Scales that turn years, seconds and places into positions, and the text formats for figures.
// the query string is passed on, so "Reload world" fetches fresh data too
const { ROUTES } = await import('./routes.js' + new URL(import.meta.url).search);

export const NOW = 2026;
export const UNIT = 4.2; // scene units per degree
export const WEST = -180,
  EAST = 180,
  SOUTH = -40,
  NORTH = 60;

export const toX = lon => (lon - 15) * UNIT;
export const toZ = lat => -(lat - 30) * UNIT;

// History runs upward on a log scale of "years ago", so recent centuries get room.
const logAge = year => Math.log10(Math.max(4, NOW - year));
export const yearToHeight = year => (logAge(-1000) - logAge(year)) * 500;
export const heightToYear = height => Math.round(NOW - 10 ** (logAge(-1000) - height / 500));
export const TOP = yearToHeight(NOW);

// A message climbs while it travels. Two-thirds power, so a year-long journey still fits.
const YEAR_SECONDS = 3.156e7;
export const climb = seconds => (seconds / YEAR_SECONDS) ** (2 / 3) * 300;

// Colour by cost: cool grey where anyone could afford it, gold where only the rich could,
// red-orange where it was closed to ordinary people.
export const CLOSED = '#ff6a3d';
const COST_STOPS = [
  [-3, [111, 127, 158]],
  [0, [184, 179, 160]],
  [1.5, [232, 181, 74]],
  [3, [255, 214, 74]],
];
export function costColour(hours) {
  if (hours == null) return CLOSED;
  const x = Math.log10(hours);
  let i = COST_STOPS.findIndex(stop => x <= stop[0]);
  if (i < 0) i = COST_STOPS.length - 1;
  i = Math.max(1, i);
  const [x0, a] = COST_STOPS[i - 1],
    [x1, b] = COST_STOPS[i];
  const t = Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
  return (
    '#' +
    a
      .map((v, j) =>
        Math.round(v + (b[j] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

// ---------- geography ----------
const RAD = Math.PI / 180;
const EARTH_KM = 6371;

function distanceKm([lat1, lon1], [lat2, lon2]) {
  const h =
    Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

// The point a fraction f of the way along the great circle from a to b.
function greatCircle(a, b, f) {
  const toVector = ([lat, lon]) => [
    Math.cos(lat * RAD) * Math.cos(lon * RAD),
    Math.cos(lat * RAD) * Math.sin(lon * RAD),
    Math.sin(lat * RAD),
  ];
  const u = toVector(a),
    v = toVector(b);
  const angle = Math.acos(Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]));
  if (angle < 1e-9) return a.slice();
  const p = Math.sin((1 - f) * angle) / Math.sin(angle),
    q = Math.sin(f * angle) / Math.sin(angle);
  const [x, y, z] = u.map((c, i) => c * p + v[i] * q);
  return [Math.atan2(z, Math.hypot(x, y)) / RAD, Math.atan2(y, x) / RAD];
}

// Fill in points at most 250 km apart, with the running distance at each.
function trace(waypoints) {
  const points = [waypoints[0]];
  for (let i = 1; i < waypoints.length; i++) {
    const steps = Math.max(1, Math.ceil(distanceKm(waypoints[i - 1], waypoints[i]) / 250));
    for (let j = 1; j <= steps; j++) points.push(greatCircle(waypoints[i - 1], waypoints[i], j / steps));
  }
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + distanceKm(points[i - 1], points[i]));
  return { points, along, length: along[along.length - 1] };
}

// Routes with everything the scene needs worked out once.
export const routes = ROUTES.map(route => {
  const path = trace(route.waypoints);
  return {
    ...route,
    path,
    km: route.realKm || path.length,
    colour: costColour(route.wageHours),
    bandwidth: route.packetBits / route.interval,
  };
});

// ---------- text ----------
const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;

export const formatYear = year => (year < 0 ? `${-year} BCE` : `${year}`);

export function formatSpeed(kmh) {
  if (kmh >= 1e6) return `${Math.round(kmh / 1e6).toLocaleString('en')} million km/h`;
  if (kmh >= 100) return `${Math.round(kmh).toLocaleString('en')} km/h`;
  return `${kmh.toFixed(kmh < 1 ? 2 : 1)} km/h`;
}

export function formatTime(s) {
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${+(s / 60).toFixed(s < 600 ? 1 : 0)} min`;
  if (s < 86400) return count(Math.round(s / 3600), 'hour');
  if (s < 5.2e6) return count(Math.round(s / 86400), 'day');
  if (s < 3e7) return count(Math.round(s / 2.6e6), 'month');
  return count(Math.round(s / 3.15e7), 'year');
}

export function formatElapsed(s) {
  const steps = [
    [3.15e7, 3.156e7, 'years', 2],
    [2.6e6, 2.63e6, 'months', 1],
    [86400, 86400, 'days', 1],
    [3600, 3600, 'hours', 1],
    [60, 60, 'min', 1],
    [1, 1, 's', 1],
  ];
  for (const [from, size, unit, digits] of steps)
    if (s >= from) return `${(s / size).toFixed(digits)} ${unit}`;
  return `${(s * 1000).toFixed(s < 0.01 ? 1 : 0)} ms`;
}

function formatBits(bits) {
  for (const [size, unit] of [
    [1e12, 'Tbit'],
    [1e9, 'Gbit'],
    [1e6, 'Mbit'],
    [1e3, 'kbit'],
  ])
    if (bits >= size) return `${+(bits / size).toPrecision(2)} ${unit}`;
  return `${+bits.toPrecision(2)} bit`;
}
export const formatBandwidth = bitsPerSecond => `${formatBits(bitsPerSecond)}/s`;

export function formatPacket(bits) {
  if (bits < 8e3) return `${Math.round(bits).toLocaleString('en')} bits`;
  const letters = bits / 16000;
  if (bits < 1.6e4 || bits >= 5e9) return formatBits(bits);
  return `${formatBits(bits)} · about ${letters >= 10 ? Math.round(letters).toLocaleString('en') : letters.toFixed(1)} letters`;
}

export function formatInterval(s) {
  if (s < 1e-6) return `every ${(s * 1e9).toPrecision(2)} ns`;
  if (s < 1e-3) return `every ${(s * 1e6).toPrecision(2)} µs`;
  return `every ${formatTime(s).replace(/^1 (?=[a-z]{3})/, '')}`;
}

export function formatCost(hours) {
  if (hours == null) return 'Not open to ordinary people';
  if (hours >= 1) return `About ${hours} hours of wages`;
  if (hours >= 0.017) return `About ${Math.round(hours * 60)} minutes of wages`;
  return 'A few seconds of wages';
}

// Time scale: simulated seconds per real second.
export const TIME_SCALES = [
  [0.001, '1 ms per second'],
  [0.01, '10 ms per second'],
  [0.1, '100 ms per second'],
  [1, 'Real time'],
  [10, '10 seconds per second'],
  [60, '1 minute per second'],
  [600, '10 minutes per second'],
  [3600, '1 hour per second'],
  [21600, '6 hours per second'],
  [86400, '1 day per second'],
  [604800, '1 week per second'],
  [2.63e6, '1 month per second'],
  [7.89e6, '3 months per second'],
  [3.156e7, '1 year per second'],
];
