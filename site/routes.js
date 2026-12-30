"use strict";
// The way a train, bus or flight takes, from its first stop to its last, and how far along it is.
//   Trains   along the real tracks, traced ahead of time by collector/tracks.mjs
//   Buses    along the roads between their stops, traced here when someone taps a bus
//   Flights  the straight way over the globe between the two airports; the real way is not published

const FLIGHT_LISTS = "https://raw.githubusercontent.com/vradarserver/standing-data/main"; // public domain (CC0)
const TILES = "https://tiles.openfreemap.org/planet";
const MOST_TILES = 16;           // for one bus route; a longer route uses a coarser map
const ROAD_COST = { motorway: 1, trunk: 1, primary: 1, busway: 1, secondary: 1.1, tertiary: 1.25, minor: 1.7, service: 3 }; // buses keep to big roads
const AT_AIRPORT = 40;           // km; an airport this close serves the place

// ---------- one line from many pieces ----------

// legs: the line from each stop to the next. Returns the whole line, and how many km along it each stop is.
function joinLegs(legs) {
  const line = [];
  const stopKm = [0];
  let km = 0;
  for (const leg of legs) {
    if (line.length) km += stepLength(line.at(-1), leg[0]);
    km += lineLength(leg);
    line.push(...leg);
    stopKm.push(km);
  }
  return { line, stopKm };
}

// ---------- trains ----------

const stationAt = ([, lon, lat]) => [lon, lat];

// tracks: { "AAA BBB": line } with the two station codes in alphabetical order.
function trainLegs(calls, stations, tracks) {
  return calls.slice(1).map(([code], i) => {
    const before = calls[i][0];
    const line = decodeLine(tracks[before < code ? `${before} ${code}` : `${code} ${before}`] || "");
    if (line.length < 2) return [stationAt(stations[before]), stationAt(stations[code])];
    return before < code ? line : line.reverse();
  });
}

// ---------- flights ----------

const RAD = Math.PI / 180;
function globeKm(a, b) {
  const half = Math.sin((b.lat - a.lat) * RAD / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((b.lon - a.lon) * RAD / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(half));
}

// The shortest way over the globe, which looks bent on a flat map.
function globeLine(a, b, points = 48) {
  const angle = globeKm(a, b) / 6371;
  if (angle < 0.001) return [[a.lon, a.lat], [b.lon, b.lat]];
  const toSpace = ({ lat, lon }) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
  const [from, to] = [toSpace(a), toSpace(b)];
  let before = a.lon;
  return Array.from({ length: points + 1 }, (_, i) => {
    const [wa, wb] = [Math.sin((1 - i / points) * angle), Math.sin(i / points * angle)];
    const [x, y, z] = from.map((value, axis) => (wa * value + wb * to[axis]) / Math.sin(angle));
    let lon = Math.atan2(y, x) / RAD;
    lon += 360 * Math.round((before - lon) / 360); // do not jump from 180 to -180
    before = lon;
    return [lon, Math.atan2(z, Math.hypot(x, y)) / RAD];
  });
}

function headingTo(a, b) {
  const across = (b.lon - a.lon) * RAD;
  return (Math.atan2(Math.sin(across) * Math.cos(b.lat * RAD),
    Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos(across)) / RAD + 360) % 360;
}
const turnBetween = (a, b) => Math.abs((a - b + 540) % 360 - 180);

// A flight number may stop on the way (Delhi, Bagdogra, Imphal). Find the part this aircraft is on.
// Flight numbers get reused, so if the aircraft is nowhere near the listed route, we say nothing.
function findFlightLeg(airports, plane) {
  let best = null;
  for (let i = 1; i < airports.length; i += 1) {
    const [from, to] = [airports[i - 1], airports[i]];
    const [flown, left] = [globeKm(from, plane), globeKm(plane, to)];
    const extra = flown + left - globeKm(from, to);
    const isFlyingAway = plane.track !== null && flown > 80 && left > 80 && turnBetween(plane.track, headingTo(plane, to)) > 90;
    const isWrongEnd = (flown < 100 && plane.climb < -250) || (left < 100 && plane.climb > 250); // sinking at the start, or climbing at the end
    if (extra > 150 + 0.1 * globeKm(from, to) || isFlyingAway || isWrongEnd) continue;
    if (!best || extra < best.extra) best = { from, to, flown, left, extra };
  }
  return best;
}

const flightLists = {}; // files already asked for, by address
function readCsv(path) {
  flightLists[path] = flightLists[path] || fetch(`${FLIGHT_LISTS}/${path}`, { signal: AbortSignal.timeout(15000) }).then(async (response) => {
    if (response.status === 404) return {};
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const rows = (await response.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/).slice(1);
    // A quoted value may contain a comma.
    return Object.fromEntries(rows.map((row) => row.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((cell) => cell.replace(/,$/, "").replace(/^"|"$/g, ""))).map((cells) => [cells[0], cells]));
  }).catch((error) => {
    delete flightLists[path]; // so that the next try asks again
    throw error;
  });
  return flightLists[path];
}

async function findAirport(code) {
  const found = (await readCsv(`airports/schema-01/${code[0]}/${code.slice(0, 2)}.csv`))[code];
  return found ? { code, name: found[4] || found[1], lat: Number(found[6]), lon: Number(found[7]) } : null;
}

const callsignAirports = {}; // { callsign: [airports] }, empty when unknown
async function loadFlightRoutes(callsigns) {
  await Promise.allSettled(callsigns.filter((callsign) => !callsignAirports[callsign]).map(async (callsign) => {
    const airline = callsign.slice(0, 3);
    const found = (await readCsv(`routes/schema-01/${airline[0]}/${airline}-all.csv`))[callsign];
    const airports = found ? await Promise.all(found[4].split("-").map(findAirport)) : [];
    callsignAirports[callsign] = airports.every(Boolean) ? airports : [];
  }));
}

// ---------- buses ----------

// The closest zoom level at which the tiles along this line stay few enough. Returns { zoom, tiles }.
function tilesAlong(points) {
  for (let zoom = 13; ; zoom -= 1) {
    const tiles = new Set();
    const spots = points.map((point) => toUnits(point, zoom));
    spots.slice(1).forEach((to, i) => {
      const from = spots[i];
      const steps = Math.ceil(gap(from, to) / (TILE_UNITS / 8)) + 1;
      for (let step = 0; step <= steps; step += 1) {
        const [x, y] = [0, 1].map((axis) => from[axis] + (to[axis] - from[axis]) * step / steps);
        for (const dx of [-0.12, 0.12]) { // roads bend, so look a little to each side
          for (const dy of [-0.12, 0.12]) tiles.add(`${Math.floor(x / TILE_UNITS + dx)}/${Math.floor(y / TILE_UNITS + dy)}`);
        }
      }
    });
    if (tiles.size <= MOST_TILES || zoom === 7) return { zoom, tiles: [...tiles] };
  }
}

// lines: roads in tile units. Returns the legs between stops; one without a road stays straight.
function roadLegs(points, lines, zoom) {
  const metres = TILE_UNITS * 2 ** zoom / (40075000 * Math.cos(points[0][1] * RAD)); // units in a metre
  const spots = points.map((point) => toUnits(point, zoom));
  const network = buildNetwork(lines, spots, { join: 25 * metres, snap: 150 * metres + 8 });
  return points.slice(1).map((to, i) => {
    const way = shortestPath(network, i, i + 1, 2.5 * gap(spots[i], spots[i + 1]) + 800 * metres);
    return way ? [points[i], ...way.map((spot) => toLonLat(spot, zoom)), to] : [points[i], to];
  });
}

let tileAddress = null;
async function traceRoads(points) {
  const { PbfReader, VectorTile } = await import("./vendor/vector-tile/vector-tile.mjs");
  tileAddress = tileAddress || (await (await fetch(TILES)).json()).tiles[0];
  const { zoom, tiles } = tilesAlong(points);
  const lines = [];
  await Promise.allSettled(tiles.map(async (name) => {
    const response = await fetch(tileAddress.replace("{z}/{x}/{y}", `${zoom}/${name}`), { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return; // stops here are joined by straight lines
    const layer = new VectorTile(new PbfReader(new Uint8Array(await response.arrayBuffer()))).layers.transportation;
    for (let i = 0; i < (layer?.length || 0); i += 1) {
      const feature = layer.feature(i);
      const weight = ROAD_COST[feature.properties.class];
      if (!weight || feature.type !== 2) continue; // 2 is a line
      for (const line of feature.loadGeometry()) {
        for (const piece of clipLine(line.map(({ x, y }) => [x, y]), ...name.split("/").map(Number), layer.extent)) lines.push({ points: piece, weight });
      }
    }
  }));
  return roadLegs(points, lines, zoom);
}

// Now and then a published stop is in the wrong place, often at another stop of the same name across the city.
// Such a stop makes the bus go far away and straight back. Leave it out. stops: [{ at, ... }]
function withoutLostStops(stops) {
  const kept = [];
  stops.forEach((stop, i) => {
    const [before, after] = [kept.at(-1), stops[i + 1]];
    if (before && after) {
      const direct = stepLength(before.at, after.at);
      const extra = stepLength(before.at, stop.at) + stepLength(stop.at, after.at) - direct;
      if (extra > 6 && extra > 4 * direct) return;
    }
    kept.push(stop);
  });
  return kept;
}

// Which direction of its route a bus is on: the one whose line runs the way the bus is heading.
function findDirection(directions, bus) {
  const score = ({ stops }) => {
    const { away, heading } = nearestOnLine(stops.map(({ lon, lat }) => [lon, lat]), [bus.lon, bus.lat]);
    return away + (typeof bus.bearing === "number" && turnBetween(bus.bearing, heading) > 90 ? 100 : 0);
  };
  return directions.reduce((best, next) => (score(next) < score(best) ? next : best));
}
