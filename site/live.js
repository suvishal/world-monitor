"use strict";
// The backup: gets readings straight from Open-Meteo when our shared copy is old.
// Open-Meteo counts one request per city and limits each connection, so ask for as little as possible.
// The checks are the same as in collector/readings.py. tests/test_live.py compares the two.

const KEEP_LIVE_FOR = 30 * 60 * 1000; // reuse an answer this long, so refreshing costs nothing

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

// These cities from one source, in a single request. Returns { kind: { cityId: entry } }.
async function fetchLive(sourceName, cities) {
  const key = `live-${sourceName}-${cities.length === 1 ? cities[0].id : "all"}`;
  const saved = savedLive(key) || savedLive(`live-${sourceName}-all`);
  if (saved) return saved;
  const source = LIVE_SOURCES[sourceName];
  const list = (field) => cities.map((city) => city[field]).join(",");
  const response = await fetch(
    `${source.url}?latitude=${list("lat")}&longitude=${list("lon")}&${source.askFor}&timeformat=unixtime`,
    { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(response.status === 429 ? "Open-Meteo's free limit is used up on this connection" : `HTTP ${response.status}`);
  const answer = await response.json();
  const answers = Array.isArray(answer) ? answer : [answer]; // one city comes back without a list
  if (answers.length !== cities.length) throw new Error("the answer does not match our cities");
  const now = Date.now();
  const kinds = Object.fromEntries(source.kinds.map((kind) => [kind, Object.fromEntries(
    cities.map((city, i) => [city.id, parseLive(kind, answers[i], now)]).filter(([, entry]) => entry))]));
  try { localStorage.setItem(key, JSON.stringify({ at: now, kinds })); } catch { /* it still works, just without saving */ }
  return kinds;
}

function savedLive(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    return saved && Date.now() - saved.at < KEEP_LIVE_FOR ? saved.kinds : null;
  } catch {
    return null;
  }
}
