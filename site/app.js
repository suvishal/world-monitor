"use strict";

const HOUR = 3600 * 1000;
const STALE_AFTER = 3 * HOUR;       // the same limit as the collector
const REFRESH_EVERY = 10 * 60 * 1000;
const HISTORY_DAYS = 7;
const NUMBERS_FROM_ZOOM = 6.5;     // below this, cities are plain dots
const HEADLINES = 5;

const COLORS = ["var(--series-1)", "var(--series-2)"];

const state = { kind: "air", cityId: null, search: "", latest: null, status: null, news: null, cameras: [], problem: null };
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

const map = L.map("map", { zoomSnap: 0.25, minZoom: 3, maxZoom: 11 });
map.fitBounds([[8, 69.5], [34.8, 92.5]]);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

// A coloured mark holding the value: a dot on the map, a chip in lists.
function mark(className, entry, kindName = state.kind) {
  const node = el("span", { className, textContent: "–" });
  if (entry.values) {
    const value = entry.values[KINDS[kindName].main];
    const level = levelOf(kindName, value);
    node.textContent = KINDS[kindName].show(value);
    node.style.background = level.color;
    node.style.color = level.ink || "#000";
  }
  if (staleReason(entry)) node.classList.add("stale");
  return node;
}

function describe(entry, kindName = state.kind) {
  if (!entry.values) return "No data";
  const name = levelOf(kindName, entry.values[KINDS[kindName].main]).name;
  return staleReason(entry) ? `Stale (was ${name})` : name;
}

function drawMarkers() {
  for (const city of state.latest.cities) {
    const entry = city[state.kind];
    const dot = mark(`dot tier-${city.tier}`, entry);
    if (entry.flags.length && !staleReason(entry)) dot.classList.add("flagged");
    if (city.id === state.cityId) dot.classList.add("selected");
    const icon = L.divIcon({ html: dot, className: "dot-area", iconSize: [32, 32] });
    const label = `${city.name}: ${dot.textContent}, ${describe(entry)}`;
    if (!markers.has(city.id)) {
      const marker = L.marker([city.lat, city.lon], { icon, riseOnHover: true }).addTo(map);
      marker.on("click", () => selectCity(city.id));
      marker.bindTooltip("", { direction: "top", offset: [0, -10] });
      markers.set(city.id, marker);
    }
    const marker = markers.get(city.id);
    marker.setIcon(icon);
    marker.setZIndexOffset(city.id === state.cityId ? 2000 : city.tier === 1 ? 1000 : 0);
    marker.setTooltipContent(label);
    marker.getElement().setAttribute("aria-label", label);
  }
}

function showNumbersWhenClose() {
  map.getContainer().classList.toggle("close", map.getZoom() >= NUMBERS_FROM_ZOOM);
}
map.on("zoomend", showNumbersWhenClose);
showNumbersWhenClose();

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
    const anyStale = latest && latest.cities.some((c) =>
      Object.keys(KINDS).some((kind) => staleReason(c[kind])));
    if (isLate(status.checked_at)) summary = "⛔ Collector not updating";
    else if (status.overall === "down") summary = "⛔ Data sources down";
    else if (anyStale || status.overall !== "ok") summary = "⚠️ Some data is stale";
    else summary = "✅ All data fresh";

    details.push(el("p", { textContent: `Last check: ${formatTime(status.checked_at)} (${age(status.checked_at)})` }));
    for (const [kind, source] of Object.entries(status.kinds)) {
      const total = source.succeeded + source.failed;
      const last = source.last_success_at ? formatTime(source.last_success_at) : "never";
      details.push(el("p", { textContent:
        `${KINDS[kind].title}: ${source.succeeded} of ${total} cities updated. Last success: ${last}.` }));
    }
  }
  if (state.news) {
    for (const [topic, news] of Object.entries(state.news.topics)) {
      const last = news.last_success_at ? formatTime(news.last_success_at) : "never";
      const problem = news.error ? ` Last try failed: ${news.error}.` : "";
      details.push(el("p", { textContent: `${KINDS[topic].title} news: updated ${last}.${problem}` }));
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
  const fresh = state.latest.cities.filter((city) => !staleReason(city[state.kind]));
  const search = el("input", { type: "search", id: "search", value: state.search,
    placeholder: "Search a city or state" });
  search.setAttribute("aria-label", "Search a city or state");
  const list = el("ul", { className: "cities" });
  search.addEventListener("input", () => { state.search = search.value; fillList(list); });
  fillList(list);
  panel.replaceChildren(
    search,
    el("h2", { textContent: `${kind.title} now` }),
    levelBar(fresh),
    ...(state.cameras.length ? [cameraList()] : []),
    el("p", { className: "muted", textContent: `${kind.scale}, highest first. Choose a city for details and news.` }),
    list);
}

function fillList(list) {
  const kind = KINDS[state.kind];
  const wanted = state.search.trim().toLowerCase();
  const value = (city) => (city[state.kind].values ? city[state.kind].values[kind.main] : -Infinity);
  const cities = state.latest.cities
    .filter((city) => [city.name, city.state, ...city.also].some((name) => name.toLowerCase().includes(wanted)))
    .sort((a, b) => value(b) - value(a) || a.name.localeCompare(b.name));
  const items = cities.map((city) => {
    const entry = city[state.kind];
    const name = el("span", {}, city.name, el("small", { textContent: describe(entry) }));
    return el("li", {}, el("button", { type: "button", onclick: () => selectCity(city.id) },
      name, mark("chip", entry)));
  });
  list.replaceChildren(...(items.length ? items : [el("li", { textContent: "No city matches." })]));
}

// How many cities are at each level, as one bar plus words.
function levelBar(cities) {
  const kind = KINDS[state.kind];
  const counts = kind.levels.map((level) => ({ level, count: 0 }));
  for (const city of cities) {
    const level = levelOf(state.kind, city[state.kind].values[kind.main]);
    counts.find((c) => c.level === level).count += 1;
  }
  const used = counts.filter((c) => c.count);
  if (!used.length) return el("p", { textContent: "No fresh readings right now." });
  const bar = el("div", { className: "level-bar" }, ...used.map(({ level, count }) => {
    const part = el("i");
    part.style.background = level.color;
    part.style.flexGrow = count;
    return part;
  }));
  bar.setAttribute("aria-hidden", "true");
  const words = used.map(({ level, count }) => `${count} ${level.name.toLowerCase()}`).join(", ");
  return el("div", {}, bar, el("p", { textContent: `${words}.` }));
}

function drawCity() {
  const kind = KINDS[state.kind];
  const city = state.latest.cities.find((c) => c.id === state.cityId);
  const entry = city[state.kind];
  const back = el("button", { type: "button", className: "back", textContent: "← All cities",
    onclick: () => selectCity(null) });
  const parts = [back, el("h2", {}, city.name, el("small", { textContent: ` ${city.state}` })),
    glance(city)];

  const reason = staleReason(entry);
  if (reason) {
    parts.push(el("p", { className: "notice", textContent: entry.values
      ? `Stale: these are the last values we received, not current ones. Reason: ${reason}`
      : `No reading yet. Reason: ${reason}` }));
  } else {
    parts.push(el("p", { className: "advice", textContent: levelOf(state.kind, entry.values[kind.main]).advice }));
  }
  for (const flag of entry.flags) {
    parts.push(el("p", { className: "notice unusual", textContent: `Unusual: ${flag}` }));
  }
  if (entry.values) {
    const boxes = Object.entries(kind.fields).map(([field, [label, unit]]) =>
      el("div", {}, el("dt", { textContent: label }),
        el("dd", {}, String(entry.values[field] ?? "–"), el("small", { textContent: unit }))));
    parts.push(el("dl", { className: "values" }, ...boxes),
      el("p", { className: "muted", textContent:
        `Reading for ${formatTime(entry.source_time)} (${age(entry.source_time)}). Collected ${formatTime(entry.collected_at)}.` }));
  }
  parts.push(lookAround(city), newsSection(city));

  const history = el("div", {}, el("h3", { textContent: "Last 7 days" }), el("p", { textContent: "Loading…" }));
  parts.push(history, el("p", { className: "muted", textContent: kind.note }));
  panel.replaceChildren(...parts);
  drawHistory(history, city.id, state.kind);
}

// Air, heat and water side by side. Each card also switches the view.
function glance(city) {
  const cards = Object.entries(KINDS).map(([kindName, kind]) => {
    const card = el("button", { type: "button", onclick: () => selectKind(kindName) },
      el("span", { className: "muted", textContent: kind.title }),
      mark("chip", city[kindName], kindName),
      el("small", { textContent: describe(city[kindName], kindName) }));
    card.setAttribute("aria-pressed", String(kindName === state.kind));
    return card;
  });
  return el("div", { className: "glance" }, ...cards);
}

function newsSection(city) {
  const kind = KINDS[state.kind];
  const box = el("div", { className: "news" }, el("h3", { textContent: `${kind.title} news: ${city.name}` }));
  if (!state.news) {
    box.append(el("p", { textContent: "News could not be loaded." }));
    return box;
  }
  const updated = state.news.topics[state.kind].last_success_at;
  if (!updated) {
    box.append(el("p", { textContent: "This news has not loaded yet. The collector tries again every hour." }));
    return box;
  }
  const onTopic = state.news.articles.filter((a) => a.topic === state.kind);
  const local = onTopic.filter((a) => a.cities.includes(city.id)).slice(0, HEADLINES);
  if (local.length) {
    box.append(headlines(local));
  } else {
    box.append(el("p", { textContent: `No headlines naming ${city.name} in the last 7 days.` }));
    const national = onTopic.filter((a) => !a.cities.length).slice(0, 3);
    if (national.length) box.append(el("h4", { textContent: "More from Indian media" }), headlines(national));
  }
  box.append(el("p", { className: "muted", textContent:
    `Matched by keyword, so some may be off topic. Updated ${age(updated)}; refreshes about every 4 hours.` }));
  return box;
}

function headlines(articles) {
  return el("ul", {}, ...articles.map((article) => el("li", {},
    el("a", { href: article.url, target: "_blank", rel: "noopener noreferrer", textContent: article.title }),
    el("small", { textContent: `${article.source}, ${age(article.seen_at)}` }))));
}

async function drawHistory(box, cityId, kindName) {
  const kind = KINDS[kindName];
  const end = Date.now();
  const start = end - HISTORY_DAYS * 24 * HOUR;
  const heading = el("h3", { textContent: "Last 7 days" });
  try {
    const history = (await loadJson(`data/history/${cityId}.json`)) || {};
    const points = (history[kindName] || [])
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
    ...[...points].reverse().map((p) => cells("td", [formatTime(p.time), ...names.map((n) => p.values[n] ?? "–")])));
  return el("details", {}, el("summary", { textContent: "Show as table" }),
    el("div", { className: "table" }, table));
}

const isPhone = matchMedia("(max-width: 760px)");

function selectCity(cityId) {
  state.cityId = cityId;
  drawMarkers();
  drawPanel();
  panel.scrollTop = 0;
  if (cityId && isPhone.matches) panel.scrollIntoView({ behavior: "smooth" });
}

function selectKind(kindName) {
  state.kind = kindName;
  for (const button of document.querySelectorAll(".switch button")) {
    button.setAttribute("aria-pressed", String(button.dataset.kind === kindName));
  }
  draw();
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
  const [latest, status, news, cameras] = await Promise.allSettled([
    loadJson("data/latest.json"), loadJson("data/status.json"), loadJson("data/news.json"), loadJson("cameras.json")]);
  if (latest.status === "fulfilled" && latest.value) state.latest = latest.value;
  else state.problem = "The newest readings could not be loaded.";
  if (status.status === "fulfilled" && status.value) state.status = status.value;
  else state.problem = "The health file could not be loaded.";
  if (news.status === "fulfilled" && news.value) state.news = news.value;
  if (cameras.status === "fulfilled" && cameras.value) state.cameras = cameras.value;
  // Do not redraw the panel under someone who is typing a search.
  if (document.activeElement && document.activeElement.id === "search") return;
  draw();
}

for (const button of document.querySelectorAll(".switch button")) {
  button.addEventListener("click", () => selectKind(button.dataset.kind));
}
refresh();
setInterval(refresh, REFRESH_EVERY);
