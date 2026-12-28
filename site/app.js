"use strict";

const HOUR = 3600 * 1000;
const STALE_AFTER = 3 * HOUR;       // the same limit as the collector
const REFRESH_EVERY = 10 * 60 * 1000;
const HISTORY_DAYS = 7;

// Everything that differs between the two views lives here.
// A level applies up to and including "max". Text is black unless "ink" is set.
const KINDS = {
  air: {
    title: "Air quality",
    scale: "US AQI",
    main: "us_aqi",
    show: (value) => String(Math.round(value)),
    fields: { us_aqi: ["US AQI", ""], pm2_5: ["PM2.5", " µg/m³"], pm10: ["PM10", " µg/m³"] },
    levels: [
      { max: 50, name: "Good", color: "#00e400" },
      { max: 100, name: "Moderate", color: "#ffff00" },
      { max: 150, name: "Unhealthy for sensitive groups", color: "#ff7e00" },
      { max: 200, name: "Unhealthy", color: "#ff0000" },
      { max: 300, name: "Very unhealthy", color: "#8f3f97", ink: "#fff" },
      { max: Infinity, name: "Hazardous", color: "#7e0023", ink: "#fff" },
    ],
    charts: [["us_aqi"], ["pm2_5", "pm10"]],
    note: "AQI uses the US scale, not India's. It also covers gases such as ozone, and may not match the PM values shown for the same hour.",
  },
  heat: {
    title: "Heat",
    scale: "Feels like, °C",
    main: "feels_like",
    show: (value) => `${Math.round(value)}°`,
    fields: { feels_like: ["Feels like", "°C"], temperature: ["Temperature", "°C"] },
    levels: [
      { max: 26.9, name: "Below caution level", color: "#fdebdc" },
      { max: 31.9, name: "Caution", color: "#fdbe85" },
      { max: 40.9, name: "Extreme caution", color: "#fd8d3c" },
      { max: 53.9, name: "Danger", color: "#d94801" },
      { max: Infinity, name: "Extreme danger", color: "#7f2704", ink: "#fff" },
    ],
    charts: [["feels_like", "temperature"]],
    note: "Levels follow the US heat index bands, applied to the model's feels-like temperature.",
  },
};
const COLORS = ["var(--series-1)", "var(--series-2)"];

const state = { kind: "air", cityId: null, latest: null, status: null, problem: null };
const panel = document.getElementById("panel");
const markers = new Map();

// ---------- small helpers ----------

// Build an element. Text is always set as text, never as HTML.
function el(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
});
const formatTime = (time) => `${timeFormat.format(new Date(time))} IST`;

function age(time) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(time)) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

const isLate = (time) => Date.now() - new Date(time) > STALE_AFTER;

// The browser checks age too: if the collector dies, nobody is left to write "stale".
function staleReason(entry) {
  if (entry.stale) return entry.stale_reason;
  return isLate(entry.source_time) ? "no newer reading has arrived" : null;
}

const levelOf = (kind, value) => KINDS[kind].levels.find((level) => value <= level.max);

async function loadJson(path) {
  const response = await fetch(path, { cache: "no-cache" }); // always check for a newer file
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

// ---------- map ----------

const map = L.map("map", { zoomSnap: 0.25, minZoom: 3, maxZoom: 10 });
map.fitBounds([[8.5, 69.5], [30.5, 93.5]]);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

// The coloured value shown on the map ("pin") and in the city list ("chip").
function badge(className, entry) {
  const kind = KINDS[state.kind];
  const node = el("span", { className, textContent: "–" });
  if (entry.values) {
    const value = entry.values[kind.main];
    const level = levelOf(state.kind, value);
    node.textContent = kind.show(value);
    node.style.background = level.color;
    node.style.color = level.ink || "#000";
  }
  if (staleReason(entry)) node.classList.add("stale");
  return node;
}

function describe(entry) {
  if (!entry.values) return "No data";
  const name = levelOf(state.kind, entry.values[KINDS[state.kind].main]).name;
  return staleReason(entry) ? `Stale (was ${name})` : name;
}

function drawMarkers() {
  for (const city of state.latest.cities) {
    const entry = city[state.kind];
    const pin = badge("pin", entry);
    if (entry.flags.length && !staleReason(entry)) pin.classList.add("flagged");
    const icon = L.divIcon({ html: pin, className: "", iconSize: [38, 26] });
    const label = `${city.name}: ${pin.textContent}, ${describe(entry)}`;
    if (!markers.has(city.id)) {
      const marker = L.marker([city.lat, city.lon], { icon }).addTo(map);
      marker.on("click", () => selectCity(city.id));
      markers.set(city.id, marker);
    }
    const marker = markers.get(city.id);
    marker.setIcon(icon);
    marker.getElement().title = label;
    marker.getElement().setAttribute("aria-label", label);
  }
}

function drawLegend() {
  const kind = KINDS[state.kind];
  const rows = kind.levels.map((level) => {
    const swatch = el("i");
    swatch.style.background = level.color;
    return el("div", {}, swatch, level.name);
  });
  const grey = el("i");
  grey.style.background = "#d5d5d5";
  document.getElementById("legend").replaceChildren(
    el("strong", { textContent: kind.scale }), ...rows, el("div", {}, grey, "Stale or missing"));
}

// ---------- health badge ----------

function drawHealth() {
  const { status, latest } = state;
  let summary = "❔ Health unknown";
  const details = [];
  if (status) {
    const anyStale = latest && latest.cities.some((c) => staleReason(c.air) || staleReason(c.heat));
    if (isLate(status.checked_at)) summary = "⛔ Collector not updating";
    else if (status.overall === "down") summary = "⛔ Data sources down";
    else if (anyStale || status.overall !== "ok") summary = "⚠️ Some data is stale";
    else summary = "✅ All data fresh";

    details.push(el("p", { textContent: `Last check: ${formatTime(status.checked_at)} (${age(status.checked_at)})` }));
    for (const [kind, source] of Object.entries(status.sources)) {
      const total = source.succeeded + source.failed;
      const last = source.last_success_at ? formatTime(source.last_success_at) : "never";
      details.push(el("p", { textContent:
        `${KINDS[kind].title}: ${source.succeeded} of ${total} cities updated. Last success: ${last}.` }));
    }
  }
  if (state.problem) details.push(el("p", { textContent: state.problem }));
  document.querySelector("#health summary").textContent = summary;
  document.getElementById("health-details").replaceChildren(...details);
}

// ---------- side panel ----------

function drawPanel() {
  if (state.cityId) drawCity();
  else drawList();
}

function drawList() {
  const kind = KINDS[state.kind];
  const value = (city) => (city[state.kind].values ? city[state.kind].values[kind.main] : -Infinity);
  const cities = [...state.latest.cities].sort((a, b) => value(b) - value(a));
  const items = cities.map((city) => {
    const entry = city[state.kind];
    const button = el("button", { type: "button", onclick: () => selectCity(city.id) },
      city.name, el("span", { className: "muted", textContent: describe(entry) }), badge("chip", entry));
    return el("li", {}, button);
  });
  panel.replaceChildren(
    el("h2", { textContent: `${kind.title}, highest first` }),
    el("p", { className: "muted", textContent: `${kind.scale}. Choose a city for details.` }),
    el("ul", { className: "cities" }, ...items));
}

function drawCity() {
  const kind = KINDS[state.kind];
  const city = state.latest.cities.find((c) => c.id === state.cityId);
  const entry = city[state.kind];
  const back = el("button", { type: "button", className: "back", textContent: "← All cities",
    onclick: () => { state.cityId = null; drawPanel(); } });
  const parts = [back, el("h2", { textContent: city.name }),
    el("p", { textContent: `${kind.title}: ${describe(entry)}` })];

  const reason = staleReason(entry);
  if (reason) {
    parts.push(el("p", { className: "notice", textContent: entry.values
      ? `Stale: these are the last values we received, not current ones. Reason: ${reason}`
      : `No reading yet. Reason: ${reason}` }));
  }
  for (const flag of entry.flags) {
    parts.push(el("p", { className: "notice unusual", textContent: `Unusual: ${flag}` }));
  }
  if (entry.values) {
    const boxes = Object.entries(kind.fields).map(([field, [label, unit]]) =>
      el("div", {}, el("dt", { textContent: label }),
        el("dd", {}, String(entry.values[field]), el("small", { textContent: unit }))));
    parts.push(el("dl", { className: "values" }, ...boxes),
      el("p", { className: "muted", textContent:
        `Reading for ${formatTime(entry.source_time)} (${age(entry.source_time)}). Collected ${formatTime(entry.collected_at)}.` }));
  }
  parts.push(el("p", { className: "muted", textContent: kind.note }));

  const history = el("div", {}, el("h3", { textContent: "Last 7 days" }), el("p", { textContent: "Loading…" }));
  parts.push(history);
  panel.replaceChildren(...parts);
  drawHistory(history, city.id, state.kind);
}

async function drawHistory(box, cityId, kindName) {
  const kind = KINDS[kindName];
  const end = Date.now();
  const start = end - HISTORY_DAYS * 24 * HOUR;
  const days = Array.from({ length: HISTORY_DAYS + 1 }, (_, i) =>
    new Date(end - i * 24 * HOUR).toISOString().slice(0, 10)); // files are split by UTC day
  const heading = el("h3", { textContent: "Last 7 days" });
  try {
    const files = await Promise.all(days.map((day) => loadJson(`data/history/${day}.json`)));
    const points = files.flatMap((file) => file || [])
      .filter((r) => r.city === cityId && r.kind === kindName)
      .map((r) => ({ time: Date.parse(r.source_time), values: r.values }))
      .filter((p) => p.time >= start && p.time <= end)
      .sort((a, b) => a.time - b.time);
    if (!points.length) {
      box.replaceChildren(heading, el("p", { textContent: "No readings collected yet." }));
      return;
    }
    const charts = kind.charts.flatMap((fields) => {
      const unit = kind.fields[fields[0]][1];
      const series = fields.map((field, i) => ({ field, label: kind.fields[field][0], color: COLORS[i] }));
      const title = `${series.map((s) => s.label).join(" and ")}${unit ? ` (${unit.trim()})` : ""}`;
      return [el("h3", { textContent: title }),
        lineChart({ points, series, start, end, unit, formatTime })];
    });
    box.replaceChildren(heading,
      el("p", { className: "muted", textContent: `Readings collected: ${points.length}. Gaps are missing data.` }),
      ...charts, historyTable(points, kind));
  } catch (error) {
    box.replaceChildren(heading, el("p", { textContent: `Could not load history (${error.message}).` }));
  }
}

function historyTable(points, kind) {
  const cells = (tag, texts) => el("tr", {}, ...texts.map((text) => el(tag, { textContent: text })));
  const names = Object.keys(kind.fields);
  const table = el("table", {},
    cells("th", ["Time", ...names.map((name) => kind.fields[name][0])]),
    ...[...points].reverse().map((p) => cells("td", [formatTime(p.time), ...names.map((n) => p.values[n])])));
  return el("details", {}, el("summary", { textContent: "Show as table" }),
    el("div", { className: "table" }, table));
}

function selectCity(cityId) {
  state.cityId = cityId;
  drawPanel();
  panel.scrollTop = 0;
  if (matchMedia("(max-width: 760px)").matches) panel.scrollIntoView({ behavior: "smooth" });
}

// ---------- start ----------

function draw() {
  drawLegend();
  drawHealth();
  if (state.latest) {
    drawMarkers();
    drawPanel();
  } else {
    panel.replaceChildren(el("p", { textContent: "Readings could not be loaded. Please try again later." }));
  }
}

async function refresh() {
  state.problem = null;
  // Load separately, so one broken file does not hide the other.
  const [latest, status] = await Promise.allSettled([
    loadJson("data/latest.json"), loadJson("data/status.json")]);
  if (latest.status === "fulfilled" && latest.value) state.latest = latest.value;
  else state.problem = "The newest readings could not be loaded.";
  if (status.status === "fulfilled" && status.value) state.status = status.value;
  else state.problem = "The health file could not be loaded.";
  draw();
}

for (const button of document.querySelectorAll(".switch button")) {
  button.addEventListener("click", () => {
    state.kind = button.dataset.kind;
    for (const other of document.querySelectorAll(".switch button")) {
      other.setAttribute("aria-pressed", String(other === button));
    }
    draw();
  });
}
refresh();
setInterval(refresh, REFRESH_EVERY);
