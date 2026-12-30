"use strict";
// Trains, buses and flights in and out of a place. Nothing here runs until the visitor taps a button.
//   Trains   our copy of the timetable (collector/trains.py), and where it puts a train right now
//   Buses    live positions and next departures from reclaim.city
//   Flights  live positions from AvioADSB, a network of volunteers' receivers

const BUS_API = "https://api.reclaim.city/transit/v1";
const FLIGHT_API = "https://avioadsb.org/v1/point";
const FLIGHT_MILES = 100;                 // nautical miles; the most the free service allows
const REFRESH = { trains: 30000, buses: 20000, flights: 20000 }; // flights: 100 free requests a day for each network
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
function trainsOnTheWay([days, start, end, calls], stations, time) {
  const now = indiaNow(time);
  const found = [];
  for (let daysAgo = 0; daysAgo * DAY_MINUTES <= calls.at(-1)[1]; daysAgo += 1) {
    const at = now.minutes + daysAgo * DAY_MINUTES;
    const startDate = indiaNow(time - daysAgo * 86400000).date;
    if (!runsOn(days, (now.weekday - daysAgo % 7 + 7) % 7) || startDate < start || startDate > end) continue;
    if (at < calls[0][2] || at > calls.at(-1)[1]) continue;
    const next = calls.findIndex(([, arrives, leaves], i) => at <= (i === calls.length - 1 ? arrives : leaves));
    const [name, lon, lat] = stations[calls[next][0]];
    if (at >= calls[next][1]) {
      found.push({ lon, lat, words: `at ${name}` });
    } else {
      const [before, lonBefore, latBefore] = stations[calls[next - 1][0]];
      const share = (at - calls[next - 1][2]) / (calls[next][1] - calls[next - 1][2]);
      found.push({ lon: lonBefore + share * (lon - lonBefore), lat: latBefore + share * (lat - latBefore),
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
      status, km, metres: Math.round((feet || 0) * 0.3048 / 100) * 100, speed: Math.round((plane.gs || 0) * 1.852) }];
  }).sort((a, b) => a.km - b.km);
}

const readBuses = (answers) => answers.flatMap(({ buses = [] }) => buses).filter((bus) => bus.fix_age_s <= OLD_FIX);

// ---------- loading ----------

const travel = { on: null, city: null, way: "out", points: [], updated: null, problem: null, timer: null, started: 0, round: 0, lastFlightAsk: 0, choosingUntil: 0, train: null };
const stopLists = {};  // what we learned about each city's buses, by city id
const boards = {};     // train timetables, by city id
const squares = {};    // the squares of the map those are made from
let squareNames = null;
const runs = {};       // train stops, by the first two digits of the number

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
    if (!travel.train) return [];
    const { number, group } = travel.train;
    travel.train.where = trainsOnTheWay(group.trains[number], group.stations, Date.now());
    return travel.train.where.map(({ lon, lat, words }) => ({ at: [lon, lat], name: number, label: `Train ${number}, by the timetable: ${words}` }));
  },

  async buses(city) {
    const info = await findStops(city);
    if (travel.round % 3 === 0) loadTimes(info).then(() => fillTravel()); // slower, so it does not hold up the map
    const answers = await Promise.allSettled(info.live.map((system) => (
      askTravel(busUrl("buses", { system: system.id, ...here(city), radius_m: 5000, limit: 100 })))));
    const good = answers.filter((answer) => answer.status === "fulfilled").map((answer) => answer.value);
    if (info.live.length && !good.length) throw answers[0].reason;
    return readBuses(good).map((bus) => ({ at: [bus.lon, bus.lat], name: bus.route || "",
      label: `${bus.route ? `Bus ${bus.route}` : "Bus"}, seen ${bus.fix_age_s < 90 ? `${bus.fix_age_s} s` : `${Math.round(bus.fix_age_s / 60)} min`} earlier` }));
  },

  async flights(city) {
    const wait = travel.lastFlightAsk + FLIGHT_GAP - Date.now();
    if (wait > 0) await new Promise((done) => { setTimeout(done, wait); });
    travel.lastFlightAsk = Date.now();
    const flights = readFlights(await askTravel(`${FLIGHT_API}/${city.lat.toFixed(3)}/${city.lon.toFixed(3)}/${FLIGHT_MILES}`), city, kmBetween);
    return flights.map((flight) => ({ ...flight, at: [flight.lon, flight.lat], name: flight.callsign,
      label: `${flight.airline || "Flight"} ${flight.callsign}: ${flight.status.toLowerCase()}, ${flight.metres.toLocaleString("en-IN")} m up` }));
  },
};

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

function startTravel(on, city) {
  Object.assign(travel, { on, city, points: [], updated: null, problem: null, paused: false, started: Date.now(), round: 0, train: null });
  drawTravel();
  refreshTravel();
}

function stopTravel() {
  if (!travel.on) return;
  clearTimeout(travel.timer);
  Object.assign(travel, { on: null, city: null, points: [], train: null });
  drawTravel();
}

function drawTravel() {
  cityMap.showMoving(travel.points);
  drawKey();
  fillTravel();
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
  return [ways, far, trainCard(), ...rowsOf(nextTrains(board.rows, travel.way, Date.now()), (train) => row(clock(train.at),
    `${travel.way === "in" ? "From" : "To"} ${train.place}`, `${train.number} ${train.name} · ${train.station} · ${wait(train.wait)}`, () => followTrain(train.number)),
  board.nearest ? "No trains in the next 24 hours in our timetable." : `No railway station within ${FAR_STATION_KM} km.`),
  board.rows.length ? el("p", { className: "muted" }, "Tap a train to see where the timetable puts it now. India's railways publish no open live positions, so for delays, platforms and cancellations use the official ",
    outsideLink("https://enquiry.indianrail.gov.in/mntes/", "National Train Enquiry System"), ". Local trains in Mumbai and Chennai are missing. Timetable: community copy by P. Radha Krishna, through ",
    outsideLink("https://github.com/reclaimchennai/India_GTFS", "India_GTFS"), ".") : ""];
}

function trainCard() {
  if (!travel.train) return "";
  const { number, where } = travel.train;
  const text = !where ? "Loading…" : where.length ? `By the timetable, ${where.length > 1 ? `${where.length} of these are on the way: ` : ""}${where.map(({ words }) => words).join("; ")}.`
    : "By the timetable, it is not on the way right now.";
  return el("div", { className: "travel-train", ariaLive: "polite" }, el("strong", { textContent: `Train ${number}` }), el("p", { textContent: text }),
    outsideLink("https://enquiry.indianrail.gov.in/mntes/", "Check its real position (official site)"));
}

async function followTrain(number) {
  const start = number.slice(0, 2);
  try {
    runs[start] = runs[start] || await loadJson(`data/trains/runs/${start}.json`);
    if (travel.on !== "trains") return;
    travel.train = { number, group: runs[start], where: null };
    await refreshTravel();
    if (travel.points.length) {
      cityMap.lookAt(travel.points.map((point) => point.at));
      if (isPhone.matches) scrollTo({ top: 0, behavior: "smooth" }); // the map is above the panel
    }
  } catch (error) {
    travel.problem = error.message;
    fillTravel();
  }
}

function busRows(city) {
  const info = stopLists[city.id];
  if (!info) return [];
  const live = !info.live.length ? "No live buses are published for this place."
    : travel.updated ? `${travel.points.length} ${travel.points.length === 1 ? "bus" : "buses"} on the map now, within 5 km.` : "";
  const picker = el("select", { ariaLabel: "Bus stop", onfocus: () => { travel.choosingUntil = Date.now() + 15000; }, onchange: () => { travel.choosingUntil = 0; info.stop = info.stops[picker.selectedIndex]; info.times = null; fillTravel(); loadTimes(info).then(fillTravel); } },
    ...info.stops.map((stop) => el("option", { textContent: stop.name, selected: stop === info.stop })));
  return [el("p", { textContent: live }), stopSearch(city, info), info.stops.length ? picker : "", ...busTimes(info), busCredit(info)];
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
    `Live, ${bus.in_min > 0 ? `in ${bus.in_min} min` : "now"}${bus.delay_min > 1 ? `, ${bus.delay_min} min late` : ""}`));
  const planned = (info.times.timetable?.routes || []).map((route) => row(route.first, `${route.route} to ${route.towards}`,
    route.every_min ? `Timetable, about every ${route.every_min} min until ${route.last}` : "Timetable"));
  return [...missing, ...rowsOf([...live, ...planned], (item) => item, "No buses from this stop in the next hour.")];
}

function busCredit(info) {
  const names = info.live.map((system) => system.name).join(", ");
  return el("p", { className: "muted" }, names ? `Live bus data: ${names}, via ` : "Bus times via ", outsideLink("https://maps.reclaim.city/", "reclaim.city"),
    ". The map shows buses going both ways. The list shows buses leaving the stop.");
}

function flightRows(city) {
  if (!travel.updated) return [];
  const order = ["Arriving", "Leaving", "On the ground", "Flying low nearby", "Passing over"];
  const flights = [...travel.points].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.km - b.km);
  return [...rowsOf(flights, (flight) => row(flight.callsign, `${flight.status}${flight.airline ? ` · ${flight.airline}` : ""}`,
    [flight.type, `${Math.round(flight.km)} km away`, `${flight.metres.toLocaleString("en-IN")} m up`, `${flight.speed} km/h`].filter(Boolean).join(" · "),
    () => cityMap.lookAt([flight.at])), "No airline flights heard right now. That can also mean no volunteer has a receiver nearby."),
  el("p", { className: "muted" }, "Within 185 km. “Arriving” and “leaving” are judged from height and whether the aircraft is sinking or climbing. Its route is not part of the signal. Many flights are missing, because few people in India run receivers. ",
    outsideLink(`https://globe.adsb.fi/?lat=${city.lat}&lon=${city.lon}&zoom=9`, "See a fuller map at adsb.fi"),
    ". Data: ", outsideLink("https://avioadsb.org", "AvioADSB"), " (", outsideLink("https://creativecommons.org/licenses/by-nc/4.0/", "CC BY-NC 4.0"), "). Not for safety use.")];
}
