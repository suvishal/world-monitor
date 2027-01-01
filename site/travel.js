"use strict";
// Trains, buses and flights in and out of a place. Nothing here runs until the visitor taps a button.
// The way each one takes is in routes.js.
//   Trains   our copy of the timetable (collector/trains.py), and where it puts a train right now
//   Buses    live positions and next departures from reclaim.city
//   Flights  live positions from volunteers' receivers: adsb.lol through our relay (relay/worker.js), else AvioADSB

const BUS_API = "https://api.reclaim.city/transit/v1";
const FLIGHT_RELAY = "https://world-monitor-relay.suvishalkumarsesetti.workers.dev"; // relay/worker.js on Cloudflare; empty means there is none
const FLIGHT_API = "https://avioadsb.org/v1/point"; // asked when the relay is missing, failing or empty
const FLIGHT_MILES = 100;                 // nautical miles; the most the free service allows
const REFRESH = { trains: 30000, buses: 20000, flights: 30000 }; // flights: both sources have a small daily limit
const FLIGHT_GAP = 11000;                 // the flight service allows one request every 10 seconds
const VIEW = { buses: 12, flights: 7.5 };  // how close the map looks when the first positions arrive
const LIVE_FOR = 10 * 60 * 1000;          // then pause, so a forgotten tab does not keep asking
const OLD_FIX = 600;                      // seconds; a bus silent for longer is probably parked
const MOST_BUS_NETWORKS = 3;
const SHOW_ROWS = 8;
const DAY_MINUTES = 1440;
const STATION_KM = 15;
const FAR_STATION_KM = 60;
const AIRLINES = {
  IGO: "IndiGo", AIC: "Air India", AXB: "Air India Express", AKJ: "Akasa Air", SEJ: "SpiceJet", LLR: "Alliance Air", SDG: "Star Air",
  UAE: "Emirates", QTR: "Qatar Airways", ETD: "Etihad", SIA: "Singapore Airlines", BAW: "British Airways", DLH: "Lufthansa",
  THA: "Thai Airways", ALK: "SriLankan", FDB: "flydubai", OMA: "Oman Air", SVA: "Saudia", ABY: "Air Arabia", BDA: "Blue Dart",
  MAS: "Malaysia Airlines", THY: "Turkish Airlines", KLM: "KLM", AFR: "Air France", AIQ: "Thai AirAsia", AXM: "AirAsia", CPA: "Cathay Pacific", GFA: "Gulf Air", KAC: "Kuwait Airways",
};

// ---------- working things out (no page needed, so tests can run it) ----------

// The clock in India: minutes since midnight, the day of the week (Monday 0) and the date as 20261230.
function indiaNow(time) {
  const there = new Date(time + 330 * 60000);
  return { minutes: there.getUTCHours() * 60 + there.getUTCMinutes() + there.getUTCSeconds() / 60,
    weekday: (there.getUTCDay() + 6) % 7, date: Number(there.toISOString().slice(0, 10).replaceAll("-", "")) };
}

const clock = (minutes) => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(Math.floor(minutes % 60)).padStart(2, "0")}`;
const runsOn = (days, weekday) => Boolean(days & (1 << weekday));

// Trains in the next 24 hours, soonest first. way: "in" (arriving here) or "out" (leaving here).
function nextTrains(board, way, time) {
  const now = indiaNow(time);
  return board.flatMap(([number, name, from, to, arrives, leaves, days, start, end, station]) => {
    const at = way === "in" ? arrives : leaves;
    if (at === null || now.date < start || now.date > end) return [];
    const wait = Math.floor((at - now.minutes + DAY_MINUTES) % DAY_MINUTES);
    const weekday = (now.weekday + (at < Math.floor(now.minutes) ? 1 : 0)) % 7;
    return runsOn(days, weekday) ? [{ number, name, place: way === "in" ? from : to, at, wait, station }] : [];
  }).sort((a, b) => a.wait - b.wait);
}

// The names of the one-degree squares that lie within this distance, such as "18_73".
function squaresAround({ lat, lon }, km) {
  const up = km / 111;
  const across = up / Math.cos(lat * Math.PI / 180);
  const names = [];
  for (let y = Math.floor(lat - up); y <= Math.floor(lat + up); y += 1) {
    for (let x = Math.floor(lon - across); x <= Math.floor(lon + across); x += 1) names.push(`${y}_${x}`);
  }
  return names;
}

// Days are bits: Monday 1, Tuesday 2 ... Sunday 64. A Sunday train reaches a later city on Monday.
const daysLater = (days, count) => (count % 7 ? daysLater(((days << 1) | (days >> 6)) & 127, (count % 7) - 1) : days);

// One row for each train that calls near this place. nearest: the closest station and how far it is.
function makeBoard(city, parts, km, distance) {
  const stations = parts.flatMap((part) => Object.entries(part.stations).map(([code, [name, lon, lat]]) => (
    { name, away: distance(city, { lat, lon }), calls: part.calls[code], trains: part.trains })))
    .filter((station) => station.away <= km).sort((a, b) => a.away - b.away);
  if (!stations.length) return { rows: [], nearest: null };
  const used = km > STATION_KM ? stations.slice(0, 1) : stations;
  const found = {}; // { train number: its calls here }
  for (const { name, calls, trains } of used) {
    for (const [number, arrives, leaves] of calls) {
      (found[number] = found[number] || { about: trains[number], calls: [] }).calls.push({ name, arrives, leaves });
    }
  }
  const rows = Object.entries(found).flatMap(([number, { about, calls }]) => {
    const [title, from, to, days, start, end, stops] = about;
    if (calls.length === stops) return []; // it never leaves this place
    // A train may stop several times in one city. Show its main stop: the first, the last or the longest.
    const main = calls.find(({ arrives, leaves }) => arrives === null || leaves === null)
      || calls.reduce((best, next) => (next.leaves - next.arrives > best.leaves - best.arrives ? next : best));
    const daysOn = Math.floor((main.arrives ?? main.leaves) / DAY_MINUTES);
    const time = (minutes) => (minutes === null ? null : minutes % DAY_MINUTES);
    return [[number, title, from, to, time(main.arrives), time(main.leaves), daysLater(days, daysOn), start, end, main.name]];
  });
  return { rows, nearest: used[0] };
}

// Where the timetable puts a train now. A long route can have several of the same train on the way at once,
// one for each day it started. calls: [station, arrives, leaves] in minutes since midnight of the first day.
// way: the train's whole line and how many km along it each station is, from joinLegs.
function trainsOnTheWay([days, start, end, calls], stations, time, way) {
  const now = indiaNow(time);
  const found = [];
  for (let daysAgo = 0; daysAgo * DAY_MINUTES <= calls.at(-1)[1]; daysAgo += 1) {
    const at = now.minutes + daysAgo * DAY_MINUTES;
    const startDate = indiaNow(time - daysAgo * 86400000).date;
    if (!runsOn(days, (now.weekday - daysAgo % 7 + 7) % 7) || startDate < start || startDate > end) continue;
    if (at < calls[0][2] || at > calls.at(-1)[1]) continue;
    const next = calls.findIndex(([, arrives, leaves], i) => at <= (i === calls.length - 1 ? arrives : leaves));
    const [name] = stations[calls[next][0]];
    if (at >= calls[next][1]) {
      found.push({ next, km: way.stopKm[next], words: `at ${name}` });
    } else {
      const [before] = stations[calls[next - 1][0]];
      const share = (at - calls[next - 1][2]) / (calls[next][1] - calls[next - 1][2]);
      found.push({ next, km: way.stopKm[next - 1] + share * (way.stopKm[next] - way.stopKm[next - 1]),
        words: `between ${before} and ${name}, due there at ${clock(calls[next][1])}` });
    }
  }
  return found;
}

// Only airline flights: a callsign of three letters and a number. Private aircraft are left out.
// Receivers hear height and speed, not the route, so "arriving" is our reading of a low, sinking aircraft.
function readFlights(answer, city, distance) {
  return (answer.ac || []).flatMap((plane) => {
    const callsign = (plane.flight || "").trim();
    if (!/^[A-Z]{3}\d/.test(callsign) || typeof plane.lat !== "number" || (plane.seen_pos ?? 0) > 60) return [];
    const km = distance(city, plane);
    const feet = plane.alt_baro === "ground" ? 0 : plane.alt_baro;
    const climb = plane.baro_rate ?? 0;
    let status = "Passing over";
    if (plane.alt_baro === "ground") status = "On the ground";
    else if (feet < 15000 && km < 90) status = climb < -250 ? "Arriving" : climb > 250 ? "Leaving" : "Flying low nearby";
    return [{ lon: plane.lon, lat: plane.lat, callsign, airline: AIRLINES[callsign.slice(0, 3)] || "", type: plane.desc || plane.t || "",
      status, km, climb, track: plane.track ?? null, seen: Date.now() - (plane.seen_pos ?? 0) * 1000, metres: Math.round((feet || 0) * 0.3048 / 100) * 100, speed: Math.round((plane.gs || 0) * 1.852) }];
  }).sort((a, b) => a.km - b.km);
}

const readBuses = (answers) => answers.flatMap(({ system, buses = [] }) => buses.map((bus) => ({ ...bus, system }))).filter((bus) => bus.fix_age_s <= OLD_FIX);

// ---------- loading ----------

const travel = { on: null, city: null, way: "out", points: [], updated: null, problem: null, timer: null, started: 0, round: 0, lastFlightAsk: 0, flightSource: "", choosingUntil: 0, chosen: null };
// chosen: the one train, bus or flight whose way is on the map. See "one journey" below.
const stopLists = {};  // what we learned about each city's buses, by city id
const boards = {};     // train timetables, by city id
const squares = {};    // the squares of the map those are made from
let squareNames = null;
const runs = {};       // train stops and tracks, by the first two digits of the number
const trails = {};     // where we have seen each flight on this visit

// Ask one of the live services. Their own words explain a refusal best.
async function askTravel(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const answer = await response.json().catch(() => ({}));
  if (response.status === 429) throw new Error("the free limit for this connection is used up for now");
  if (!response.ok) throw new Error(answer.error || `HTTP ${response.status}`);
  return answer;
}
const busUrl = (path, values) => `${BUS_API}/${path}?${new URLSearchParams(values)}`;
const here = (city) => ({ lat: city.lat.toFixed(4), lon: city.lon.toFixed(4) });

async function askFlights(city) {
  let answered = false;
  if (FLIGHT_RELAY) {
    try {
      const flights = readFlights(await askTravel(`${FLIGHT_RELAY}/flights?lat=${city.lat.toFixed(1)}&lon=${city.lon.toFixed(1)}`), city, kmBetween);
      travel.flightSource = "adsb.lol";
      if (flights.length) return flights;
      answered = true;
    } catch (error) {
      console.info("Flight relay:", error.message); // the other source is next
    }
  }
  try {
    const wait = travel.lastFlightAsk + FLIGHT_GAP - Date.now();
    if (wait > 0) await new Promise((done) => { setTimeout(done, wait); });
    travel.lastFlightAsk = Date.now();
    const flights = readFlights(await askTravel(`${FLIGHT_API}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/${FLIGHT_MILES}`), city, kmBetween);
    travel.flightSource = "AvioADSB";
    return flights;
  } catch (error) {
    if (answered) return []; // the relay did answer: it hears nothing here
    throw error;
  }
}

// Stations within 15 km serve the place. If there are none, use the nearest one within 60 km.
async function loadTrains(city) {
  if (boards[city.id]) return;
  squareNames = squareNames || await loadJson("data/trains/squares.json");
  for (const km of [STATION_KM, FAR_STATION_KM]) {
    const names = squaresAround(city, km).filter((name) => squareNames.includes(name));
    for (const name of names) squares[name] = squares[name] || await loadJson(`data/trains/squares/${name}.json`);
    const board = makeBoard(city, names.map((name) => squares[name]), km, kmBetween);
    if (board.rows.length || km === FAR_STATION_KM) {
      boards[city.id] = board;
      return;
    }
  }
}

// Which bus networks serve this place, and the stops near its middle.
async function findStops(city) {
  if (stopLists[city.id]) return stopLists[city.id];
  const [{ systems }, near] = await Promise.all([
    askTravel(busUrl("systems", here(city))),
    askTravel(busUrl("stops", { ...here(city), limit: 25 })).catch(() => ({ stops: [] }))]);
  const cityFirst = [...systems].sort((a, b) => (a.kind === "city" ? 0 : 1) - (b.kind === "city" ? 0 : 1));
  const info = { systems: cityFirst, live: cityFirst.filter((system) => system.live_buses).slice(0, MOST_BUS_NETWORKS), stops: [], stop: null, times: null };
  addStops(info, near);
  stopLists[city.id] = info;
  return info;
}

// Keep one stop for each name: the one with the most routes.
function addStops(info, { stops = [], system }, wanted = null) {
  const best = new Map();
  for (const stop of stops) {
    if (!best.has(stop.name) || stop.routes_count > best.get(stop.name).routes_count) best.set(stop.name, { ...stop, system: stop.system || system });
  }
  info.stops = [...best.values()].sort((a, b) => b.routes_count - a.routes_count).slice(0, 10);
  info.stop = info.stops.find((stop) => stop.name.toLowerCase() === wanted) || info.stops[0] || null;
  info.times = null;
}

async function loadTimes(info) {
  const { stop } = info;
  if (!stop) return;
  try {
    const times = await askTravel(busUrl("departures", { system: stop.system, stop: stop.byName ? stop.name : `${stop.lat},${stop.lon}`, limit: 20 }));
    if (info.stop === stop) info.times = times; // the visitor may have picked another stop meanwhile
  } catch (error) {
    if (info.stop === stop && !info.times) info.times = { error: error.message };
  }
}

const loadLive = {
  async trains(city) {
    await loadTrains(city);
    return [];
  },

  async buses(city) {
    const info = await findStops(city);
    if (travel.round % 3 === 0) loadTimes(info).then(() => fillTravel()); // slower, so it does not hold up the map
    const answers = await Promise.allSettled(info.live.map((system) => (
      askTravel(busUrl("buses", { system: system.id, ...here(city), radius_m: 5000, limit: 100 })))));
    const good = answers.filter((answer) => answer.status === "fulfilled").map((answer) => answer.value);
    if (info.live.length && !good.length) throw answers[0].reason;
    const buses = readBuses(good);
    const { chosen } = travel;
    if (chosen?.bus && !buses.some((bus) => busKey(bus) === chosen.key)) { // it has left our circle, so ask for it by name
      buses.push(...await moreBuses(chosen.system, { bus: chosen.bus }));
    }
    if (chosen?.isRoute) { // all buses of this route, not only those in our circle
      const known = new Set(buses.map(busKey));
      buses.push(...(await moreBuses(chosen.system, { route: chosen.route, limit: 60 })).filter((bus) => !known.has(busKey(bus))));
    }
    return buses.map((bus) => ({ ...bus, at: [bus.lon, bus.lat], name: bus.route || "", key: busKey(bus), picture: "bus" }));
  },

  async flights(city) {
    const flights = await askFlights(city);
    await loadFlightRoutes(flights.map(({ callsign }) => callsign));
    return flights.map((flight) => {
      const leg = findFlightLeg(callsignAirports[flight.callsign] || [], flight);
      if (leg && flight.status !== "On the ground") { // the listed route tells more than height and climb
        if (kmBetween(city, leg.to) < AT_AIRPORT) flight.status = "Arriving";
        else if (kmBetween(city, leg.from) < AT_AIRPORT) flight.status = "Leaving";
      }
      const trail = trails[flight.callsign] = trails[flight.callsign] || [];
      trail.push([flight.lon, flight.lat]);
      return { ...flight, leg, at: [flight.lon, flight.lat], name: flight.callsign, key: flight.callsign, picture: "plane", turn: (flight.track ?? 45) - 45 }; // the picture points north-east
    });
  },
};
const moreBuses = (system, wanted) => askTravel(busUrl("buses", { system, ...wanted }))
  .then((answer) => readBuses([{ ...answer, system }]), () => []);
const busKey = ({ system, bus }) => `${system}/${bus}`;

// ---------- starting and stopping ----------

async function refreshTravel() {
  clearTimeout(travel.timer);
  const { on, city } = travel;
  if (!on) return;
  if (Date.now() - travel.started > LIVE_FOR) {
    travel.paused = true;
    drawTravel();
    return;
  }
  if (!document.hidden) { // a page in the background asks for nothing
    try {
      const points = await loadLive[on](city);
      if (travel.on !== on || travel.city !== city) return; // the visitor moved on while we waited
      const isFirst = !travel.updated;
      Object.assign(travel, { points, updated: Date.now(), problem: null });
      if (isFirst && points.length && VIEW[on]) cityMap.lookAt([[city.lon, city.lat]], VIEW[on]);
    } catch (error) {
      if (travel.on !== on || travel.city !== city) return;
      travel.problem = error.name === "TimeoutError" ? "no answer in time" : error.message;
    }
    travel.round += 1;
    drawTravel();
  }
  clearTimeout(travel.timer);
  travel.timer = setTimeout(refreshTravel, REFRESH[on]);
}

let ticker = null; // moves the pictures between two answers

function startTravel(on, city) {
  Object.assign(travel, { on, city, points: [], updated: null, problem: null, paused: false, started: Date.now(), round: 0, chosen: null });
  clearInterval(ticker);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) ticker = setInterval(drawMoving, 1000);
  drawTravel();
  refreshTravel();
}

function stopTravel() {
  if (!travel.on) return;
  clearTimeout(travel.timer);
  clearInterval(ticker);
  Object.assign(travel, { on: null, city: null, points: [], chosen: null });
  drawTravel();
}

function drawTravel() {
  drawMoving();
  drawKey();
  fillTravel();
}

// ---------- one journey ----------
// travel.chosen = { key, title, from, to, line, stopKm, stops: [{ name, at, time }], ... }
// It fills in steps: first the title, then the way, then where it is.

// Between two answers a flight keeps its last speed and heading. We do this for a minute at most.
function movedFlight(flight) {
  if (flight.track === null || flight.status === "On the ground") return flight;
  const km = flight.speed * Math.min(60000, Date.now() - flight.seen) / HOUR;
  const lat = flight.lat + km / 111.32 * Math.cos(flight.track * RAD);
  const lon = flight.lon + km / (111.32 * Math.cos(flight.lat * RAD)) * Math.sin(flight.track * RAD);
  return { ...flight, lat, lon, at: [lon, lat] };
}

// Where the chosen one is now: { at, km, next, words }, or null if it is not on the way.
function whereNow(chosen) {
  if (!chosen.line) return null;
  if (chosen.kind === "trains") {
    // The same train may be on the way more than once. Follow the one nearest to this place.
    const places = trainsOnTheWay(chosen.run, chosen.stations, Date.now(), chosen).map((place) => ({ ...place, at: cutLine(chosen.line, place.km)[0].at(-1) }));
    return places.length ? nearestTo(travel.city, places, (city, { at: [lon, lat] }) => kmBetween(city, { lon, lat })) : null;
  }
  const bus = travel.points.find((point) => point.key === chosen.key);
  if (!bus) return null;
  const { km, away } = nearestOnLine(chosen.line, bus.at);
  const next = chosen.stopKm.findIndex((stop) => stop > km + 0.05);
  return { at: bus.at, km, next: next < 0 ? chosen.stops.length - 1 : next, isOff: away > 0.5, age: bus.fix_age_s };
}

const isOnRoute = (bus, chosen) => bus.system === chosen.system && isSameRoute(bus.route || "", chosen.route);

// Draw the pictures and lines on the map. Runs every second, so it must stay cheap.
function drawMoving() {
  if (document.hidden && travel.on) return;
  const { chosen } = travel;
  if (travel.on === "flights") {
    const flights = travel.points.map(movedFlight);
    const lines = flights.filter(({ leg, key }) => leg && key !== chosen?.key).map(({ leg }) => ({ style: "faint", points: leg.line = leg.line || globeLine(leg.from, leg.to) }));
    const flight = flights.find(({ key }) => key === chosen?.key);
    let stops = [];
    if (flight) {
      lines.push({ style: "done", points: [...trails[flight.key], flight.at] }); // only this part was really seen
      if (flight.leg) {
        const { from, to } = flight.leg;
        const [firstLon, firstLat] = trails[flight.key][0];
        lines.push({ style: "guess", points: globeLine(from, { lon: firstLon, lat: firstLat }) }, { style: "ahead", points: globeLine(flight, to) });
        stops = [from, to].map(({ name, lon, lat }) => ({ at: [lon, lat], name, count: 1 }));
      }
    }
    cityMap.showMoving(flights.map((point) => ({ ...point, faded: Boolean(flight) && point !== flight })));
    cityMap.showRoute(chosen ? lines.filter(({ style }) => style !== "faint") : lines, stops);
    return;
  }
  const where = chosen && whereNow(chosen);
  const points = travel.points.map((point) => ({ ...point, faded: Boolean(chosen) && point.key !== chosen.key && !(chosen.isRoute && isOnRoute(point, chosen)) }));
  if (where && chosen.kind === "trains") points.push({ at: where.at, name: chosen.number, key: chosen.key, picture: "train" });
  cityMap.showMoving(points);
  if (!chosen?.line) {
    cityMap.showRoute([], []);
    return;
  }
  const [done, ahead] = where ? cutLine(chosen.line, where.km) : [[], chosen.line];
  cityMap.showRoute([{ style: "done", points: done }, { style: "ahead", points: ahead }],
    chosen.stops.map(({ name, at }, i) => ({ at, name, count: i === 0 || i === chosen.stops.length - 1 ? 1 : 0 })));
}

// chosen: what we know at once. findWay: gets the rest.
async function choose(chosen, findWay) {
  travel.chosen = chosen;
  drawTravel();
  try {
    Object.assign(chosen, await findWay());
  } catch (error) {
    chosen.problem = error.message;
  }
  if (travel.chosen !== chosen) return; // the visitor tapped another one meanwhile
  drawTravel();
  const line = chosen.line || flightLine(chosen);
  if (!line) return;
  cityMap.foldCredit(); // on a phone it would cover the way
  cityMap.lookAt(line, 13);
  if (isPhone.matches) scrollTo({ top: 0, behavior: "smooth" }); // the map is above the panel
}

function flightLine({ key }) {
  const flight = travel.points.find((point) => point.key === key);
  return flight && (flight.leg ? [...globeLine(flight.leg.from, flight, 12), ...globeLine(flight, flight.leg.to, 12)] : null);
}

function chooseTrain(number) {
  const start = number.slice(0, 2);
  return choose({ kind: "trains", key: number, number, title: `Train ${number}` }, async () => {
    if (!runs[start]) {
      const [group, tracks] = await Promise.all([loadJson(`data/trains/runs/${start}.json`), loadJson(`data/trains/tracks/${start}.json`)]);
      runs[start] = { ...group, tracks: tracks || {} };
    }
    const { stations, tracks, trains } = runs[start];
    const run = trains[number];
    const calls = run[3];
    return { run, stations, ...joinLegs(trainLegs(calls, stations, tracks)),
      stops: calls.map(([code, arrives, leaves], i) => ({ name: stations[code][0], at: stationAt(stations[code]), time: clock(i ? arrives : leaves) })) };
  });
}

// Some buses say "341" where the timetable says "341 AS". But "34" and "341" are different routes.
const isSameRoute = (one, other) => one.toLowerCase().split(" ")[0] === other.toLowerCase().split(" ")[0];

// One bus, or a whole route if no bus is given.
function chooseBus({ system, bus, route, towards, lon, lat, bearing }) {
  const key = bus ? busKey({ system, bus }) : `${system}/${route}/${towards}`;
  return choose({ kind: "buses", key, system, bus, route, isRoute: !bus, title: route ? `Bus ${route}` : "Bus" }, async () => {
    if (!route) throw new Error("this bus does not say which route it is on");
    const answer = await askTravel(busUrl("route", { system, route, limit_stops: 300 }));
    const directions = (answer.directions || []).filter(({ stops }) => stops.length > 1);
    if (!directions.length || !isSameRoute(route, answer.route)) throw new Error("the stops of this route are not published");
    const direction = bus ? findDirection(directions, { lon, lat, bearing }) : directions.find((one) => one.towards === towards) || directions[0];
    const stops = withoutLostStops(direction.stops.map((stop) => ({ name: stop.name, at: [stop.lon, stop.lat], minutes: stop.min_from_start })));
    return { stops, lost: direction.stops.length - stops.length, ...joinLegs(await traceRoads(stops.map(({ at }) => at))) };
  }).then(() => { if (!bus && travel.chosen?.key === key) refreshTravel(); });
}

const chooseFlight = (callsign) => choose({ kind: "flights", key: callsign, title: callsign }, async () => ({}));

// A picture on the map was tapped.
function pickMoving(key) {
  const point = travel.points.find((one) => one.key === key);
  if (travel.on === "flights") chooseFlight(key);
  if (travel.on === "buses" && point) chooseBus(point);
}

// The card above the list: from where to where, how far along, and every stop.
function journeyCard() {
  const { chosen } = travel;
  if (!chosen) return "";
  const close = button({ className: "round", ariaLabel: "Close", onclick: () => { travel.chosen = null; drawTravel(); } }, icon("x"));
  const card = (...content) => el("div", { className: "journey" }, close, el("strong", { textContent: chosen.title }), ...content);
  if (chosen.problem) return card(el("p", { textContent: `Its way could not be drawn: ${chosen.problem}.` }));
  if (chosen.kind === "flights") return card(...flightCard(chosen));
  if (!chosen.line) return card(el("p", { textContent: "Finding its way…" }));
  const { stops, stopKm } = chosen;
  const where = whereNow(chosen);
  const total = stopKm.at(-1);
  const next = where && stops[where.next];
  let words = "It is not on the way right now.";
  if (chosen.isRoute) {
    const count = travel.points.filter((bus) => isOnRoute(bus, chosen)).length;
    words = count ? `${count} ${count === 1 ? "bus" : "buses"} of this route on the map now, both ways.` : "No live bus of this route right now.";
  }
  if (chosen.kind === "trains") words = where ? `By the timetable, ${where.words}.` : "By the timetable, it is not on the way right now.";
  else if (where) words = `${where.isOff ? "It is away from its usual route." : `Next stop: ${next.name}.`} Seen ${where.age < 90 ? `${where.age} s` : `${Math.round(where.age / 60)} min`} ago.`;
  const list = el("details", { open: Boolean(travel.showStops), ontoggle: () => { travel.showStops = list.open; } }, el("summary", { textContent: `All ${stops.length} stops` }),
    el("ol", {}, ...stops.map((stop, i) => el("li", { className: where && i < where.next ? "passed" : where && i === where.next ? "next" : "" },
      el("span", { textContent: stop.name }), el("small", { textContent: stop.time || (stop.minutes === undefined ? "" : `${stop.minutes} min`) })))));
  return card(ends(stops[0].name, stops.at(-1).name), where ? progress(where.km, total) : el("p", { textContent: `${Math.round(total)} km` }), el("p", { textContent: words }), list,
    chosen.kind === "trains" ? outsideLink("https://enquiry.indianrail.gov.in/mntes/", "Check its real position (official site)")
      : el("small", { textContent: `The roads between stops are our best guess from the map.${chosen.lost ? ` Left out ${chosen.lost} ${chosen.lost === 1 ? "stop" : "stops"} with a published position far off the route.` : ""}` }));
}

const ends = (from, to) => el("p", { className: "ends" }, from, icon("chevron-right"), to);

function progress(done, total) {
  const share = Math.round(Math.min(1, done / total) * 100);
  const bar = el("div", { className: "progress", role: "img", ariaLabel: `${share}% of the way` }, el("i"));
  bar.firstChild.style.width = `${share}%`;
  return el("div", {}, bar, el("p", { className: "km" }, el("span", { textContent: `${Math.round(done).toLocaleString("en-IN")} km done` }),
    el("span", { textContent: `${Math.max(0, Math.round(total - done)).toLocaleString("en-IN")} km left` })));
}

function flightCard(chosen) {
  const flight = travel.points.find(({ key }) => key === chosen.key);
  if (!flight) return [el("p", { textContent: "No receiver hears it any more. It may have landed or flown out of reach." })];
  const facts = el("p", { textContent: [flight.airline, flight.type, `${flight.metres.toLocaleString("en-IN")} m up`, `${flight.speed} km/h`].filter(Boolean).join(" · ") });
  if (!flight.leg) return [facts, el("p", { textContent: "We do not know where it is going: its number is not in the open list of routes, or it is far from the listed route." })];
  const { from, to } = flight.leg;
  const [flown, left] = [globeKm(from, flight), globeKm(flight, to)];
  const minutes = Math.round(left / flight.speed * 60);
  const isFlying = flight.speed > 200 && flight.status !== "On the ground";
  return [ends(from.name, to.name), progress(flown, flown + left), facts,
    isFlying ? el("p", { textContent: `About ${minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`} to go at this speed, without the approach.` }) : "",
    el("small", { textContent: "Solid line: where we have seen it. Dots: the direct way for this flight number, not its exact path." })];
}

// ---------- the panel ----------

let travelBox = null; // the part of the page we fill; a new one each time the city's page is drawn
let travelLimit = SHOW_ROWS;

const TRAVEL = { trains: ["Trains", "train"], buses: ["Buses", "bus"], flights: ["Flights", "plane"] };

function travelSection(city) {
  if (travel.city && travel.city.id !== city.id) stopTravel();
  if (travel.city) travel.city = city;
  travelBox = el("section", { className: "travel" });
  travelBox.city = city;
  fillTravel();
  return travelBox;
}

function fillTravel() {
  if (!travelBox) return;
  const { city } = travelBox;
  const typing = travelBox.querySelector("input");
  if (typing && typing === document.activeElement) return; // do not wipe what someone is typing
  if (Date.now() < travel.choosingUntil && document.activeElement?.matches(".travel select")) return; // nor close an open list
  const buttons = el("div", { className: "travel-kinds", role: "group" }, ...Object.entries(TRAVEL).map(([kind, [name, picture]]) => {
    const node = button({ onclick: () => {
      travelLimit = SHOW_ROWS;
      if (travel.on === kind) stopTravel(); else startTravel(kind, city);
    } }, icon(picture), name);
    node.setAttribute("aria-pressed", String(travel.on === kind));
    return node;
  }));
  const content = travel.on ? { trains: trainRows, buses: busRows, flights: flightRows }[travel.on](city)
    : [el("p", { className: "muted", textContent: "In and out of this place. Tap one to start." })];
  travelBox.replaceChildren(el("h3", { textContent: "Getting in and out" }), buttons,
    travel.on ? travelStatus() : "", ...content);
}

function travelStatus() {
  if (travel.paused) {
    return el("p", { className: "travel-status" }, "Paused after 10 minutes. ", button({ className: "link", onclick: () => {
      Object.assign(travel, { paused: false, started: Date.now() });
      refreshTravel();
    } }, "Go on"));
  }
  if (travel.problem) return el("p", { className: "travel-status", textContent: `Could not refresh: ${travel.problem}.` });
  if (!travel.updated) return el("p", { className: "travel-status", textContent: "Loading…" });
  const noLiveBuses = travel.on === "buses" && !stopLists[travel.city.id]?.live.length;
  if (noLiveBuses) return el("p", { className: "travel-status", textContent: "Timetable only, not live" });
  const words = { trains: "Times from the timetable, not live", buses: `Live, checked ${secondClock()}`, flights: `Live, checked ${secondClock()}` }[travel.on];
  return el("p", { className: "travel-status", textContent: words });
}
const secondClock = () => new Date(travel.updated).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit" });

const row = (time, title, detail, action) => {
  const inside = [el("b", { textContent: time, className: time.length > 5 ? "wide" : "" }), el("span", {}, title, el("small", { textContent: detail }))];
  return el("li", {}, action ? button({ onclick: action }, ...inside) : el("div", {}, ...inside));
};

// A list that starts short and grows on request.
function rowsOf(items, draw, nothing) {
  if (!items.length) return [el("p", { textContent: nothing })];
  const list = el("ul", { className: "travel-rows" }, ...items.slice(0, travelLimit).map(draw));
  const more = items.length > travelLimit
    ? button({ className: "link", onclick: () => { travelLimit += 20; fillTravel(); } }, `Show more (${items.length - travelLimit} left)`) : "";
  return [list, more];
}

function trainRows(city) {
  const board = boards[city.id];
  if (!board) return [];
  const ways = el("div", { className: "travel-ways", role: "group" }, ...[["out", "Leaving"], ["in", "Arriving"]].map(([way, name]) => {
    const node = button({ onclick: () => { travel.way = way; travelLimit = SHOW_ROWS; fillTravel(); } }, name);
    node.setAttribute("aria-pressed", String(travel.way === way));
    return node;
  }));
  const wait = (minutes) => (minutes < 60 ? `in ${minutes} min` : `in ${Math.floor(minutes / 60)} h ${minutes % 60} min`);
  const far = board.nearest?.away > STATION_KM
    ? el("p", { textContent: `The nearest station is ${board.nearest.name}, about ${Math.round(board.nearest.away)} km away.` }) : "";
  return [journeyCard(), ways, far, ...rowsOf(nextTrains(board.rows, travel.way, Date.now()), (train) => row(clock(train.at),
    `${travel.way === "in" ? "From" : "To"} ${train.place}`, `${train.number} ${train.name} · ${train.station} · ${wait(train.wait)}`, () => chooseTrain(train.number)),
  board.nearest ? "No trains in the next 24 hours in our timetable." : `No railway station within ${FAR_STATION_KM} km.`),
  board.rows.length ? el("p", { className: "muted" }, "Tap a train to see its way along the tracks, and where the timetable puts it now. India's railways publish no open live positions, so for delays, platforms and cancellations use the official ",
    outsideLink("https://enquiry.indianrail.gov.in/mntes/", "National Train Enquiry System"), ". Local trains in Mumbai and Chennai are missing. Timetable: community copy by P. Radha Krishna, through ",
    outsideLink("https://github.com/reclaimchennai/India_GTFS", "India_GTFS"), ".") : ""];
}

function busRows(city) {
  const info = stopLists[city.id];
  if (!info) return [];
  const live = !info.live.length ? "No live buses are published for this place."
    : travel.updated ? `${travel.points.length} ${travel.points.length === 1 ? "bus" : "buses"} on the map now, within 5 km. Tap one to see its way.` : "";
  const picker = el("select", { ariaLabel: "Bus stop", onfocus: () => { travel.choosingUntil = Date.now() + 15000; }, onchange: () => { travel.choosingUntil = 0; info.stop = info.stops[picker.selectedIndex]; info.times = null; fillTravel(); loadTimes(info).then(fillTravel); } },
    ...info.stops.map((stop) => el("option", { textContent: stop.name, selected: stop === info.stop })));
  return [journeyCard(), el("p", { textContent: live }), stopSearch(city, info), info.stops.length ? picker : "", ...busTimes(info), busCredit(info)];
}

function stopSearch(city, info) {
  const input = el("input", { type: "search", placeholder: "Find a bus stop", ariaLabel: "Find a bus stop" });
  const search = async (event) => {
    event.preventDefault();
    const words = input.value.trim();
    if (!words) return;
    input.blur();
    const answers = await Promise.allSettled(info.systems.slice(0, MOST_BUS_NETWORKS).map((system) => (
      askTravel(busUrl("stops", { system: system.id, q: words, limit: 10 })))));
    // State-wide networks also find stops far away with the same name.
    const stops = answers.flatMap(({ value }) => (value?.places || []).map((place) => (
      { ...place, routes_count: place.trips_a_day || 0, byName: true, system: value.system })))
      .filter((stop) => kmBetween(city, stop) < 40);
    if (stops.length) addStops(info, { stops }, words.toLowerCase());
    info.notFound = stops.length ? null : words;
    fillTravel();
    loadTimes(info).then(fillTravel);
  };
  return el("form", { className: "travel-search", onsubmit: search }, input, button({ type: "submit" }, "Find"));
}

function busTimes(info) {
  const missing = info.notFound ? [el("p", { textContent: `No stop called “${info.notFound}” found here.` })] : [];
  if (!info.stop) return [...missing, el("p", { textContent: "No stops right at the centre. Type a stop's name to see its buses." })];
  if (!info.times) return [...missing, el("p", { textContent: "Loading departures…" })];
  if (info.times.error) return [...missing, el("p", { textContent: `No departures: ${info.times.error}.` })];
  const live = (info.times.live?.buses || []).map((bus) => row(bus.at, `${bus.route} to ${bus.towards}`,
    `Live, ${bus.in_min > 0 ? `in ${bus.in_min} min` : "now"}${bus.delay_min > 1 ? `, ${bus.delay_min} min late` : ""}`, () => chooseBus({ system: info.stop.system, route: bus.route, towards: bus.towards })));
  const planned = (info.times.timetable?.routes || []).map((route) => row(route.first, `${route.route} to ${route.towards}`,
    route.every_min ? `Timetable, about every ${route.every_min} min until ${route.last}` : "Timetable", () => chooseBus({ system: info.stop.system, route: route.route, towards: route.towards })));
  return [...missing, ...rowsOf([...live, ...planned], (item) => item, "No buses from this stop in the next hour.")];
}

function busCredit(info) {
  const names = info.live.map((system) => system.name).join(", ");
  return el("p", { className: "muted" }, names ? `Live bus data: ${names}, via ` : "Bus times via ", outsideLink("https://maps.reclaim.city/", "reclaim.city"),
    ". The map shows buses going both ways. The list shows buses leaving the stop.");
}

const fullerMap = (city) => outsideLink(`https://globe.adsb.fi/?lat=${city.lat}&lon=${city.lon}&zoom=9`, `See more flights near ${city.name} at adsb.fi`);

const flightCredit = () => (travel.flightSource === "adsb.lol"
  ? [outsideLink("https://www.adsb.lol", "adsb.lol"), " (", outsideLink("https://opendatacommons.org/licenses/odbl/", "ODbL"), ")"]
  : [outsideLink("https://avioadsb.org", "AvioADSB"), " (", outsideLink("https://creativecommons.org/licenses/by-nc/4.0/", "CC BY-NC 4.0"), ")"]);

function flightRows(city) {
  if (!travel.updated) return [];
  const order = ["Arriving", "Leaving", "On the ground", "Flying low nearby", "Passing over"];
  const flights = [...travel.points].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.km - b.km);
  return [journeyCard(), ...rowsOf(flights, (flight) => row(flight.callsign, flight.leg ? `${flight.leg.from.name} to ${flight.leg.to.name}` : `${flight.airline || "Flight"}, route unknown`,
    [flight.status, flight.leg ? flight.airline : "", flight.type, `${Math.round(flight.km)} km away`, `${flight.metres.toLocaleString("en-IN")} m up`, `${flight.speed} km/h`].filter(Boolean).join(" · "),
    () => chooseFlight(flight.callsign)), "Our free flight source has nothing here right now. That does not mean the sky is empty: it misses many flights that other maps show."),
  flights.length ? "" : el("p", {}, fullerMap(city)),
  el("p", { className: "muted" }, "Within 185 km. Tap a flight to see its way. Aircraft do not send their route, so we look up the flight number in an open list. If it is not there, “arriving” and “leaving” are judged from height. Many flights are missing from our source. ",
    ...(flights.length ? [fullerMap(city), ". "] : []), "Data: ", ...flightCredit(), ". Routes: ", outsideLink("https://github.com/vradarserver/standing-data", "Virtual Radar Server"), ". Not for safety use.")];
}
