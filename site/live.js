"use strict";
// Loads live readings straight from Open-Meteo, only for the cities the visitor is looking at.
// Open-Meteo counts one request per city, so we never ask for a city we already have.
// The checks are the same as in collector/readings.py. tests/test_live.py compares the two.

const KEEP_LIVE_FOR = 30 * 60 * 1000;  // a reading collected more recently than this is not asked for again
const KEEP_SAVED_FOR = 24 * 60 * 60 * 1000;
const ASK_AGAIN_AFTER = 2 * 60 * 1000; // wait this long after a failure

const LIVE_SOURCES = {
  air_quality: {
    url: "https://air-quality-api.open-meteo.com/v1/air-quality",
    kinds: ["air"],
    askFor: "current=pm2_5,pm10,us_aqi,ozone,nitrogen_dioxide",
  },
  weather: {
    url: "https://api.open-meteo.com/v1/forecast",
    kinds: ["heat", "water"],
    askFor: "current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m" +
      "&daily=precipitation_sum&past_days=7&forecast_days=4&timezone=Asia/Kolkata",
  },
};

// Our name: [their name, lowest believable value, highest believable value]
const LIVE_FIELDS = {
  air: {
    pm2_5: ["pm2_5", 0, 2000], pm10: ["pm10", 0, 5000], us_aqi: ["us_aqi", 0, 1000],
    ozone: ["ozone", 0, 2000], nitrogen_dioxide: ["nitrogen_dioxide", 0, 5000],
  },
  heat: {
    temperature: ["temperature_2m", -40, 60], feels_like: ["apparent_temperature", -50, 80],
    humidity: ["relative_humidity_2m", 0, 100], wind: ["wind_speed_10m", 0, 400],
  },
};

function believable(value, low, high) {
  if (typeof value !== "number" || !(value >= low && value <= high)) throw new Error("a value is missing or impossible");
  return value;
}

function liveRainfall(payload) {
  const days = payload.daily.precipitation_sum; // 7 past days, today, then 3 more
  if (days.length !== 11) throw new Error("wrong number of days");
  days.forEach((day) => believable(day, 0, 2000));
  const total = (some) => Math.round(some.reduce((sum, day) => sum + day, 0) * 10) / 10;
  return {
    rain_today: days[7], rain_past_7_days: total(days.slice(0, 7)),
    rain_next_3_days: total(days.slice(8)), wettest_next_day: Math.max(...days.slice(8)),
  };
}

// The unusual-reading rules that need no history. The collector also looks for sudden jumps in PM2.5.
function liveFlags(kind, values) {
  if (kind === "air") return values.us_aqi > 200 ? ["AQI above 200"] : [];
  if (kind === "heat") return values.feels_like >= 41 ? ["Feels like 41°C or more"] : [];
  const flags = [];
  if (values.rain_today >= 64.5) flags.push(`Heavy rain today (${values.rain_today} mm)`);
  if (values.wettest_next_day >= 64.5) flags.push(`Heavy rain forecast (${values.wettest_next_day} mm in one day)`);
  return flags;
}

// One city's answer as an entry like those in latest.json, or null if it cannot be trusted.
function parseLive(kind, payload, now) {
  try {
    const values = kind === "water" ? liveRainfall(payload) : Object.fromEntries(
      Object.entries(LIVE_FIELDS[kind]).map(([name, [theirs, low, high]]) => [name, believable(payload.current[theirs], low, high)]));
    if (!Number.isInteger(payload.current.time)) return null; // a missing time must not become 1970
    const time = payload.current.time * 1000;
    if (time > now + 3600 * 1000) return null;
    const text = (moment) => new Date(moment).toISOString().replace(/\.\d+Z$/, "Z");
    return { values, source_time: text(time), collected_at: text(now), flags: liveFlags(kind, values), stale: false, stale_reason: null };
  } catch {
    return null;
  }
}

// These cities from one source, in a single request. Returns { cityId: { kind: entry } }.
async function fetchLive(sourceName, cities) {
  const source = LIVE_SOURCES[sourceName];
  const list = (field) => cities.map((city) => city[field]).join(",");
  const response = await fetch(
    `${source.url}?latitude=${list("lat")}&longitude=${list("lon")}&${source.askFor}&timeformat=unixtime`,
    { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(response.status === 429 ? "Open-Meteo's free limit is used up on this connection" : `HTTP ${response.status}`);
  const answer = await response.json();
  const answers = Array.isArray(answer) ? answer : [answer]; // one city comes back without a list
  if (answers.length !== cities.length) throw new Error("the answer does not match our cities");
  const now = Date.now();
  return Object.fromEntries(cities.map((city, i) => [city.id, Object.fromEntries(
    source.kinds.map((kind) => [kind, parseLive(kind, answers[i], now)]).filter(([, entry]) => entry))]));
}

// ---------- what this device already has ----------

const loaded = readLoaded(); // { cityId: { kind: entry } }
const asked = {};            // when we last asked, so a failing city is not asked again and again

function readLoaded() {
  try {
    // Readings from before yesterday are of no use, and there can be thousands of towns.
    const isRecent = ([, entries]) => Object.values(entries).some((entry) => Date.now() - Date.parse(entry.collected_at) < KEEP_SAVED_FOR);
    return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem("loaded")) || {}).filter(isRecent));
  } catch { return {}; }
}

// Put what this device has loaded into the shared copy, wherever it is newer.
function applyLoaded(cities) {
  for (const city of cities) {
    for (const [kind, entry] of Object.entries(loaded[city.id] || {})) {
      const shared = city[kind];
      if (Date.parse(shared.collected_at) >= Date.parse(entry.collected_at)) continue;
      if (shared.source_time === entry.source_time) { // the same reading: only note that it was checked again
        Object.assign(shared, { collected_at: entry.collected_at, stale: false, stale_reason: null });
      } else if (!(Date.parse(shared.source_time) > Date.parse(entry.source_time))) {
        city[kind] = entry;
      }
    }
  }
}

function needsLoading(city, sourceName) {
  const { collected_at: collectedAt } = city[LIVE_SOURCES[sourceName].kinds[0]];
  const isRecent = Date.now() - Date.parse(collectedAt) < KEEP_LIVE_FOR;
  const justAsked = Date.now() - (asked[`${city.id}/${sourceName}`] || 0) < ASK_AGAIN_AFTER;
  return !isRecent && !justAsked;
}

// Load only the cities that need it. Returns true if anything new arrived.
async function loadCities(sourceName, cities) {
  const wanted = cities.filter((city) => needsLoading(city, sourceName));
  if (!wanted.length) return false;
  for (const city of wanted) asked[`${city.id}/${sourceName}`] = Date.now();
  for (const [cityId, entries] of Object.entries(await fetchLive(sourceName, wanted))) {
    loaded[cityId] = { ...loaded[cityId], ...entries };
  }
  try { localStorage.setItem("loaded", JSON.stringify(loaded)); } catch { /* it still works, just without saving */ }
  return true;
}
