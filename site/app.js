"use strict";

const HOUR = 3600 * 1000;
const STALE_AFTER = 3 * HOUR;       // the same limit as the collector
const FAR_AWAY = 300;               // km; further than this from every place, we cannot guess one
const IN_THE_CITY = 10;             // km from the middle of one of our cities
const REFRESH_EVERY = 10 * 60 * 1000;
const HISTORY_DAYS = 7;
const HEADLINES = 5;
const MORE_TOWNS = 10;
const GREY = { light: ["#cfcfcf", "#111111"], dark: ["#5a5a5a", "#ffffff"] };

const COLORS = ["var(--series-1)", "var(--series-2)"];
const TABS = { cities: "Cities", news: "News", cameras: "Cameras", signals: "Signals" };

const state = {
  kind: "air", cityId: null, tab: "cities", search: "", area: "", level: null, headlines: HEADLINES, is3d: false,
  latest: null, status: null, news: null, cameras: [], problem: null, drawnKind: null,
  live: null, // null, "loading" or the reason the last live request failed
  myCity: null, // the visitor's own city, remembered on this device
};
const panel = document.getElementById("panel");
const switcher = document.querySelector(".switch");
const isPhone = matchMedia("(max-width: 860px)");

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

const cityById = (id) => state.latest.cities.find((city) => city.id === id);
const ourCities = () => state.latest.cities.filter((city) => !city.isPlace); // without the places a visitor added
const outsideLink = (href, ...children) =>
  el("a", { href, target: "_blank", rel: "noopener noreferrer" }, ...children);
const button = (properties, ...children) => el("button", { type: "button", ...properties }, ...children);

function describe(entry, kindName = state.kind) {
  if (!entry.values) return "No data";
  const name = levelOf(kindName, entry.values[KINDS[kindName].main]).name;
  return staleReason(entry) ? `Stale (was ${name})` : name;
}

// ---------- map ----------

function drawMap() {
  const kind = KINDS[state.kind];
  const theme = document.documentElement.dataset.theme;
  const highest = Math.max(1, ...state.latest.cities.map((city) => (city[state.kind].values || {})[kind.main] || 0));
  const features = state.latest.cities.map((city) => {
    const entry = city[state.kind];
    const value = entry.values && entry.values[kind.main];
    const level = entry.values && !staleReason(entry) ? levelOf(state.kind, value) : null;
    if (city.isPlace && !entry.values && city.id !== state.cityId) return null; // its empty circle is enough
    const hidden = state.level !== null && level !== kind.levels[state.level];
    return hidden ? null : {
      type: "Feature", geometry: { type: "Point", coordinates: [city.lon, city.lat] },
      properties: {
        id: city.id, name: city.name, tier: city.tier, value: entry.values ? kind.show(value) : "–",
        color: level ? level.color : GREY[theme][0], ink: level ? level.ink || "#000000" : GREY[theme][1],
        label: `${city.name}: ${entry.values ? kind.show(value) : "–"}, ${describe(entry)}`,
        size: Math.max(0, value || 0) / highest, // bigger dot, higher value
        order: (city.tier === 1 ? 10000 : 0) + (value || 0), // big cities and high values on top
      },
    };
  });
  cityMap.show({ type: "FeatureCollection", features: features.filter(Boolean) }, state.cityId);

  document.getElementById("legend").replaceChildren(
    el("strong", { textContent: kind.scale }),
    ...kind.levels.map((level) => {
      const swatch = el("i");
      swatch.style.background = level.color;
      return el("span", {}, swatch, level.name);
    }));
}

function set3d(on) {
  state.is3d = on;
  document.body.classList.toggle("is-3d", on);
  document.getElementById("leave-3d").hidden = !on;
  scrollTo({ top: 0, behavior: "smooth" });
  cityMap.goTo(state.cityId && cityById(state.cityId), on);
  drawPanel();
}

// ---------- health badge ----------

function drawHealth() {
  const { status, latest } = state;
  let summary = ["unknown", "Status unknown"];
  const details = [];
  if (status) {
    const anyStale = latest && ourCities().some((c) =>
      Object.keys(KINDS).some((kind) => staleReason(c[kind])));
    const entry = latest && state.cityId && cityById(state.cityId)[state.kind];
    if (state.live === "loading") summary = ["unknown", "Loading…"];
    else if (entry && !staleReason(entry)) summary = ["good", Date.now() - Date.parse(entry.collected_at) < KEEP_LIVE_FOR ? "Live" : "Fresh"];
    else if (entry) summary = ["bad", "Old reading"];
    else if (isLate(status.checked_at)) summary = ["bad", "Not updating"];
    else if (status.overall === "down") summary = ["bad", "Data sources down"];
    else if (anyStale || status.overall !== "ok") summary = ["warn", "Some data is stale"];
    else summary = ["good", "All data fresh"];

    details.push(el("p", { textContent: `Last check: ${formatTime(status.checked_at)} (${age(status.checked_at)})` }));
    for (const [kind, source] of Object.entries(status.kinds)) {
      const total = source.succeeded + source.failed;
      const last = source.last_success_at ? formatTime(source.last_success_at) : "never";
      details.push(el("p", { textContent:
        `${KINDS[kind].title}: ${source.succeeded} of ${total} cities updated. Last success: ${last}.` }));
    }
  }
  if (state.live && state.live !== "loading") details.push(el("p", { textContent: `Live readings could not be loaded: ${state.live}.` }));
  if (state.news) {
    const last = state.news.last_success_at ? formatTime(state.news.last_success_at) : "never";
    const problem = state.news.error ? ` Last try failed: ${state.news.error}.` : "";
    details.push(el("p", { textContent: `News: updated ${last}.${problem}` }));
  }
  if (state.problem) details.push(el("p", { textContent: state.problem }));
  const [level, words] = summary;
  document.querySelector("#health summary").replaceChildren(el("i", { className: level }), words);
  document.getElementById("health-details").replaceChildren(...details);
}

// ---------- panel: home ----------

function drawPanel() {
  document.body.classList.toggle("is-home", !state.cityId);
  if (state.cityId) drawCity();
  else {
    stopTravel();
    drawHome();
  }
}

function drawHome() {
  const tabs = el("div", { className: "tabs", role: "group" }, ...Object.entries(TABS).map(([tab, name]) => {
    const node = button({ onclick: () => { state.tab = tab; drawPanel(); } }, name);
    node.setAttribute("aria-pressed", String(tab === state.tab));
    return node;
  }));
  const content = { cities: citiesTab, news: newsTab, cameras: camerasTab, signals: signalsTab }[state.tab]();
  panel.replaceChildren(myPlace(), stage(), tabs, ...content);
}

// The visitor's own city, or a way to find it.
function myPlace() {
  const city = state.myCity && cityById(state.myCity);
  const find = button({ onclick: findMe }, icon("locate"), city ? "Find me again" : "Use my location");
  if (!city) {
    return el("section", { className: "my-place" }, find, el("p", { textContent: "Or search below for any town or village." }));
  }
  const entry = city[state.kind];
  const reading = entry.values ? KINDS[state.kind].show(entry.values[KINDS[state.kind].main]) : "–";
  return el("section", { className: "my-place" }, button({ onclick: () => selectCity(city.id) },
    icon("house"), `${city.name} ${reading}`), find);
}

// When most readings are old, say so, and still show the last ones, in grey.
function oldStage() {
  const kind = KINDS[state.kind];
  const known = ourCities().filter((city) => city[state.kind].values);
  if (!known.length) return el("section", { className: "stage" }, el("p", { textContent: "No readings yet." }));
  const value = (city) => city[state.kind].values[kind.main];
  const times = known.map((city) => Date.parse(city[state.kind].source_time)).sort((a, b) => a - b);
  const typical = times[Math.floor(times.length / 2)];
  const highest = Math.max(1, ...known.map(value));
  const bars = skyline({
    animate: false,
    cities: [...known].sort((a, b) => b.lat - a.lat).map((city) => (
      { id: city.id, label: `${city.name} was ${kind.show(value(city))}`, size: Math.max(0, value(city)) / highest, color: "#7a7a7a" })),
    onPoint: (cityId) => cityMap.mark(cityId || ""),
    onPick: selectCity,
  });
  return el("section", { className: "stage" },
    el("h2", { className: "lead" }, el("span", { textContent: `These readings are from ${age(typical)}. Open a city or zoom in for live ones.` })),
    el("p", { className: "old-note", textContent: `Most are from ${formatTime(typical)}. Do not treat them as current.` }), bars);
}

// The top of the home page: one big number, the skyline, and the levels as filters.
function stage() {
  const kind = KINDS[state.kind];
  const value = (city) => city[state.kind].values[kind.main];
  const fresh = ourCities().filter((city) => !staleReason(city[state.kind]));
  if (fresh.length < ourCities().length / 2) return oldStage(); // too few to speak for the country

  const bad = fresh.filter((city) => value(city) > kind.badFrom).length;
  const top = fresh.reduce((best, city) => (value(city) > value(best) ? city : best));
  const lead = bad
    ? [el("b", { textContent: bad }), el("span", { textContent: kind.summary(fresh.length) })]
    : [el("b", { textContent: kind.show(value(top)) }), el("span", { textContent: `${top.name} ${kind.top}` })];

  const highest = Math.max(value(top), 1);
  const bars = skyline({
    animate: state.drawnKind !== state.kind, // only when the view changes, not on every redraw
    cities: [...fresh].sort((a, b) => b.lat - a.lat).map((city) => {
      const level = levelOf(state.kind, value(city));
      return {
        id: city.id, label: `${city.name} ${kind.show(value(city))}`, size: Math.max(0, value(city)) / highest,
        color: level.color, faded: state.level !== null && level !== kind.levels[state.level],
      };
    }),
    onPoint: (cityId) => cityMap.mark(cityId || ""),
    onPick: selectCity,
  });
  state.drawnKind = state.kind;

  const filters = kind.levels.map((level, index) => {
    const count = fresh.filter((city) => levelOf(state.kind, value(city)) === level).length;
    if (!count) return "";
    const swatch = el("i");
    swatch.style.background = level.color;
    const node = button({ onclick: () => {
      state.level = state.level === index ? null : index; // a second tap clears it
      state.tab = "cities";
      drawMap();
      drawPanel();
    } }, swatch, el("b", { textContent: count }), level.name);
    node.setAttribute("aria-pressed", String(state.level === index));
    return node;
  });
  return el("section", { className: "stage" }, el("h2", { className: "lead" }, ...lead), bars,
    el("div", { className: "filters" }, ...filters));
}

function citiesTab() {
  const search = el("input", { type: "search", id: "search", value: state.search, placeholder: "Any city, town or village" });
  search.setAttribute("aria-label", "Search any city, town or village");
  const list = el("div", { className: "quilt" });
  const everywhere = el("div", { className: "everywhere" });
  const towns = el("div", { className: "everywhere" });
  const update = () => { fillList(list); offerSearch(everywhere); fillTowns(towns); };
  search.addEventListener("input", () => { state.search = search.value; update(); });
  search.addEventListener("keydown", (event) => { if (event.key === "Enter") searchEverywhere(everywhere); });
  const names = [...new Set(ourCities().map((city) => city.state))].sort(); // we have a city in every one
  const areas = el("select", { ariaLabel: "State or territory", className: "area", onchange: () => { state.area = areas.value; update(); showArea(); } },
    el("option", { value: "", textContent: "All of India" }), ...names.map((name) => el("option", { value: name, textContent: name, selected: name === state.area })));
  update();
  return [el("label", { className: "search" }, icon("search"), search), areas, everywhere, list, towns];
}

// Move the map to the chosen state.
async function showArea() {
  if (!state.area) {
    cityMap.goTo(null);
    return;
  }
  const area = state.area;
  const towns = await loadTowns().catch(() => []);
  const inside = [...ourCities().filter((city) => city.state === area), ...findTowns(towns, area, "")];
  if (area === state.area) cityMap.lookAt(inside.map((place) => [place.lon, place.lat]));
}

// Towns beyond our own cities: those in the chosen state, or those that match the search.
let townsShown = 0;
async function fillTowns(box) {
  const { area, search } = state;
  const isWanted = area || search.trim().length >= 2;
  townsShown = MORE_TOWNS;
  box.replaceChildren();
  if (!isWanted) return;
  try {
    await loadTowns();
  } catch (error) {
    box.replaceChildren(el("p", { textContent: `The list of towns could not be loaded (${error.message}).` }));
    return;
  }
  if (area === state.area && search === state.search) drawTowns(box);
}

function drawTowns(box) {
  const found = findTowns(allTowns, state.area, state.search);
  if (!found.length) {
    box.replaceChildren();
    return;
  }
  const more = found.length > townsShown
    ? button({ onclick: () => { townsShown += 5 * MORE_TOWNS; drawTowns(box); } }, icon("chevron-right"), `Show more (${(found.length - townsShown).toLocaleString("en-IN")} left)`) : "";
  box.replaceChildren(el("h3", { textContent: `${found.length.toLocaleString("en-IN")} ${found.length === 1 ? "town" : "towns"}${state.area ? ` in ${state.area}` : ""}` }),
    el("p", { className: "muted", textContent: "Biggest first. Readings load when you open one." }), placeRows(found.slice(0, townsShown)), more);
}

const placeRows = (list) => el("ul", {}, ...list.map((place) =>
  el("li", {}, button({ onclick: () => openPlace(place) }, icon("map-pin"),
    el("span", {}, place.name, el("small", { textContent: place.state })), icon("chevron-right")))));

// Looking beyond our own cities takes a request, so it waits for a tap or the Enter key.
function offerSearch(box) {
  const name = state.search.trim();
  box.hidden = name.length < 2;
  if (state.found && state.found.name === name) showFound(box);
  else box.replaceChildren(button({ onclick: () => searchEverywhere(box) }, icon("map-pin"), `Search villages too for “${name}”`));
}

async function searchEverywhere(box) {
  const name = state.search.trim();
  if (name.length < 2) return;
  box.replaceChildren(el("p", { textContent: "Searching…" }));
  try {
    state.found = { name, places: await searchPlaces(name) };
    if (state.search.trim() === name) showFound(box);
  } catch (error) {
    box.replaceChildren(el("p", { textContent: `The search did not work (${error.message}). Please try again.` }));
  }
}

function showFound(box) {
  const { name, places: found } = state.found;
  if (!found.length) {
    box.replaceChildren(el("p", { textContent: `No town or village called “${name}” was found. Try another spelling, or a bigger place nearby.` }));
    return;
  }
  box.replaceChildren(el("h3", { textContent: "Anywhere in India" }), placeRows(found));
}

function openPlace(place) {
  // If it is one of our own cities, open that: it has history and news too.
  const ours = ourCities().find((city) => kmBetween(city, place) < 15 && [city.name, ...city.also].includes(place.name));
  if (!ours) {
    keepPlace(place);
    addPlace(place, state.latest.cities);
  }
  selectCity((ours || place).id);
}

function fillList(list) {
  const kind = KINDS[state.kind];
  const wanted = state.search.trim().toLowerCase();
  const value = (city) => (city[state.kind].values ? city[state.kind].values[kind.main] : -Infinity);
  const cities = ourCities()
    .filter((city) => [city.name, city.state, ...city.also].some((name) => name.toLowerCase().includes(wanted)))
    .filter((city) => !state.area || city.state === state.area)
    .filter((city) => state.level === null ||
      (!staleReason(city[state.kind]) && levelOf(state.kind, value(city)) === kind.levels[state.level]))
    .sort((a, b) => value(b) - value(a) || a.name.localeCompare(b.name));
  // One block of tiles for each level, worst first. Old or missing readings come last.
  const groups = [...kind.levels].reverse().map((level) => [level.name, level,
    cities.filter((city) => !staleReason(city[state.kind]) && levelOf(state.kind, value(city)) === level)]);
  groups.push(["Stale or missing", null, cities.filter((city) => staleReason(city[state.kind]))]);
  const blocks = groups.filter(([, , members]) => members.length).map(([name, level, members]) =>
    el("section", {}, el("h3", { textContent: name }), el("ul", {}, ...members.map((city) => el("li", {}, tile(city, level))))));
  list.replaceChildren(...(blocks.length ? blocks : [el("p", { className: "muted", textContent: "None of our main cities match." })]));
}

function tile(city, level) {
  const values = city[state.kind].values;
  const node = button({ className: level ? "tile" : "tile stale", onclick: () => selectCity(city.id) },
    el("span", {}, city.name, el("small", { textContent: city.state })),
    el("b", { textContent: values ? KINDS[state.kind].show(values[KINDS[state.kind].main]) : "–" }));
  if (level) paint(node, level);
  return node;
}

function paint(node, level) {
  node.style.background = level.color;
  node.style.color = level.ink || "#000";
}

function newsTab() {
  if (!state.news) return [waitForNews(el("p", {}))];
  const kind = KINDS[state.kind];
  const onTopic = state.news.articles.filter((a) => a.topics.includes(state.kind));
  const rest = state.news.articles.filter((a) => !a.topics.includes(state.kind));
  return [
    el("h3", { textContent: `${kind.title} news` }),
    onTopic.length ? articleList(onTopic.slice(0, 8), true) : el("p", { className: "muted", textContent: "Nothing in the last 7 days." }),
    el("h3", { textContent: "Latest from the cities" }), articleList(rest.slice(0, 15), true), newsNote()];
}

function camerasTab() {
  return [
    el("p", { className: "muted", textContent: "Only cameras that owners publish on purpose." }),
    el("ul", { className: "cameras" }, ...state.cameras.map((camera) => el("li", {},
      button({ onclick: () => openCamera(camera) }, icon("video"),
        el("span", {}, camera.place, el("small", { textContent: `${camera.city ? cityById(camera.city).name : camera.area}${camera.live === false ? " · recent pictures" : ""}` })), icon("chevron-right")))))];
}

// ---------- panel: one city ----------

function drawCity() {
  const kind = KINDS[state.kind];
  const city = cityById(state.cityId);
  const entry = city[state.kind];
  const history = el("section", {}, el("h3", { textContent: "Last 7 days" }), el("p", { textContent: "Loading…" }));
  panel.replaceChildren(
    hero(city, entry), glance(city), weekAhead(city), travelSection(city), lookAround(city), signalsNearby(city),
    ...(city.isPlace ? [details(entry)] : [cityNews(city), details(entry), history]), // we only collect history and news for our cities
    el("p", { className: "muted", textContent: kind.note }));
  if (!city.isPlace) drawHistory(history, city.id, state.kind);
}

// The answer first: one number, what it means and what to do. The level colours the whole block.
function hero(city, entry) {
  const kind = KINDS[state.kind];
  const [language, localName] = LOCAL_NAMES[city.id] || ["en", ""];
  const title = el("h2", { textContent: city.name });
  title.style.setProperty("--longest", Math.max(...city.name.split(/[ -]/).map((word) => word.length))); // sets the type size
  const box = el("section", { className: "hero stale" },
    button({ className: "back", onclick: () => selectCity(null) }, icon("arrow-left"), "All cities"), mineButton(city), title,
    el("p", { className: "place" }, localName ? el("span", { lang: language, dir: "auto", textContent: localName }) : "", el("span", { textContent: city.state })));
  const reason = staleReason(entry);
  if (entry.values) {
    const level = levelOf(state.kind, entry.values[kind.main]);
    if (!reason) {
      box.classList.remove("stale");
      paint(box, level);
    }
    box.append(el("p", { className: "big" }, el("b", { textContent: kind.show(entry.values[kind.main]) }),
      el("span", {}, el("strong", { textContent: describe(entry) }), el("small", { textContent: kind.scale }))));
    if (!reason) box.append(el("p", { className: "advice", textContent: level.advice }));
  }
  if (reason) {
    box.append(el("p", { className: "advice", textContent: entry.values
      ? `These are the last values we received, not current ones. Reason: ${reason}`
      : `No reading yet. Reason: ${reason}` }));
  }
  for (const flag of entry.flags) {
    box.append(el("p", { className: "unusual" }, icon("triangle-alert"), el("span", { textContent: `Unusual: ${flag}` })));
  }
  return box;
}

function mineButton(city) {
  const isMine = state.myCity === city.id;
  return button({ className: "back mine", disabled: isMine, onclick: () => { setMyCity(city.id); drawPanel(); } },
    icon("house"), isMine ? "Your city" : "Set as my city");
}

// The other two readings. Each card also switches the view.
function glance(city) {
  return el("div", { className: "glance" }, ...Object.entries(KINDS).filter(([kindName]) => kindName !== state.kind).map(([kindName, kind]) => {
    const entry = city[kindName];
    const value = entry.values && entry.values[kind.main];
    const card = button({ onclick: () => selectKind(kindName) },
      el("span", {}, icon(kind.icon), kind.title), el("b", { textContent: entry.values ? kind.show(value) : "–" }),
      el("small", { textContent: describe(entry, kindName) }));
    if (staleReason(entry)) card.className = "stale";
    else paint(card, levelOf(kindName, value));
    return card;
  }));
}

function lookAround(city) {
  const at = `${city.lat},${city.lon}`;
  const cameras = state.cameras.filter((camera) => camera.city === city.id);
  const box = el("section", {}, el("h3", { textContent: "Look around" }), el("div", { className: "actions" },
    button({ className: "main-action", onclick: () => set3d(!state.is3d) }, icon("box"), state.is3d ? "Leave 3D" : "3D view"),
    outsideLink(`https://earth.google.com/web/@${at},0a,6000d,35y,0h,60t,0r`, icon("globe"), "Google Earth"),
    outsideLink(`https://www.google.com/maps/@?api=1&map_action=map&center=${encodeURIComponent(at)}&zoom=15&basemap=satellite`,
      icon("satellite"), "Satellite"),
    ...cameras.map((camera) => button({ onclick: () => openCamera(camera) }, icon("video"), camera.place))));
  if (!cameras.length) {
    box.append(el("p", { className: "muted", textContent: `No official public camera found for ${city.name} yet.` }));
  }
  return box;
}

function cityNews(city) {
  const box = el("section", {}, el("h3", { textContent: `Latest from ${city.name}` }));
  if (!state.news) {
    box.append(el("p"));
    waitForNews(box, () => box.replaceWith(cityNews(city)));
    return box;
  }
  // First what matches the current view, then headlines that name the city. Newest first within each.
  const names = [city.name, ...city.also].map((name) => name.toLowerCase());
  const rank = (a) => (a.topics.includes(state.kind) ? 2 : 0) + (names.some((name) => a.title.toLowerCase().includes(name)) ? 1 : 0);
  const articles = state.news.articles.filter((a) => a.cities.includes(city.id)).sort((a, b) => rank(b) - rank(a));
  if (!articles.length) {
    box.append(el("p", { className: "muted", textContent: `No headlines about ${city.name} in the last 7 days.` }));
    return box;
  }
  box.append(articleList(articles.slice(0, state.headlines)));
  if (articles.length > state.headlines) {
    box.append(button({ className: "more", onclick: () => { state.headlines = Infinity; box.replaceWith(cityNews(city)); } },
      `Show ${articles.length - state.headlines} more`));
  }
  box.append(newsNote());
  return box;
}

// Do something only when this box comes near the screen.
function whenNear(box, action) {
  const watcher = new IntersectionObserver(([sight]) => {
    if (!sight.isIntersecting) return;
    watcher.disconnect();
    action();
  }, { rootMargin: "200px" });
  watcher.observe(box);
}

// The headlines are a bigger file, so it waits until someone scrolls to them.
function waitForNews(box, whenReady = drawPanel) {
  const words = box.matches("p") ? box : box.querySelector("p");
  words.textContent = "Loading news…";
  whenNear(box, async () => {
    try {
      state.news = await loadJson("data/news.json");
      if (!state.news) throw new Error("no file");
      if (box.isConnected) whenReady();
      drawHealth();
    } catch {
      words.textContent = "News could not be loaded.";
    }
  });
  return box;
}

function articleList(articles, withCity = false) {
  return el("ul", { className: "news" }, ...articles.map((article) => {
    const about = withCity ? `${article.cities.map((id) => cityById(id).name).join(", ")} · ` : "";
    return el("li", {}, outsideLink(article.url,
      el("span", { textContent: article.title }),
      el("small", {}, ...article.topics.map((topic) => el("em", { textContent: KINDS[topic].title })),
        `${about}${article.source} · ${age(article.seen_at)}`)));
  }));
}

const newsNote = () => el("p", { className: "muted", textContent:
  `Matched automatically, so a few may be off topic. English only. Updated ${state.news.last_success_at ? age(state.news.last_success_at) : "never"}.` });

function details(entry) {
  if (!entry.values) return "";
  return el("section", {}, el("h3", { textContent: "Details" }),
    el("dl", { className: "values" }, ...Object.entries(KINDS[state.kind].fields).map(([field, [label, unit]]) =>
      el("div", {}, el("dt", { textContent: label }),
        el("dd", {}, String(entry.values[field] ?? "–"), el("small", { textContent: unit }))))),
    el("p", { className: "muted", textContent:
      `Reading for ${formatTime(entry.source_time)} (${age(entry.source_time)}). Collected ${formatTime(entry.collected_at)}.` }));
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

// ---------- live cameras ----------

const viewer = document.getElementById("viewer");
const viewerBody = document.getElementById("viewer-body");

// A camera has either a YouTube "video" or a "windy" webcam number.
function cameraSource(camera) {
  if (camera.windy) {
    return {
      player: `https://webcams.windy.com/webcams/public/embed/player/${camera.windy}/${camera.live ? "live" : "day"}`,
      note: [camera.live ? "Press play to open the live video in a new tab" : "A new picture every few minutes, with a replay of the last 24 hours",
        ", shown through Windy.com. It can go offline at any time: ",
        outsideLink(`https://windy.com/webcams/${camera.windy}`, "see it on Windy"), "."],
    };
  }
  return {
    player: `https://www.youtube-nocookie.com/embed/${camera.video}?autoplay=1&mute=1`,
    note: [`Published by ${camera.owner} on YouTube. It can go offline at any time: `,
      outsideLink(camera.channel, "open the owner's channel"), "."],
  };
}

function openCamera(camera) {
  const { player, note } = cameraSource(camera);
  document.getElementById("viewer-title").textContent = camera.place;
  document.getElementById("viewer-note").replaceChildren(...note);
  viewerBody.replaceChildren(el("iframe", {
    src: player,
    title: `Camera: ${camera.place}`,
    allow: "autoplay; fullscreen; picture-in-picture",
    referrerPolicy: "strict-origin-when-cross-origin", // YouTube refuses players that hide where they are
  }));
  viewer.showModal();
}
viewer.addEventListener("close", () => viewerBody.replaceChildren()); // this is what stops the video
document.getElementById("viewer-close").append(icon("x"));
document.getElementById("viewer-close").addEventListener("click", () => viewer.close());

// ---------- choosing ----------

// The address bar remembers the view, so a link such as #pune/water can be shared.
function saveAddress() {
  history.replaceState(null, "", state.cityId || state.kind !== "air" ? `#${state.cityId || ""}/${state.kind}` : location.pathname);
}

function readAddress() {
  const [cityId, kindName] = location.hash.slice(1).split("/");
  if (KINDS[kindName]) state.kind = kindName;
  state.cityId = state.latest && cityById(cityId) ? cityId : null;
}

// A dot on the map is one of our cities, or a town that nobody has opened yet.
function pickOnMap(id) {
  if (cityById(id)) selectCity(id);
  else openPlace(allTowns.find((town) => town.id === id));
}

function selectCity(cityId) {
  state.cityId = cityId;
  state.headlines = HEADLINES;
  if (state.is3d) set3d(false);
  else cityMap.goTo(cityId && cityById(cityId));
  saveAddress();
  drawHealth();
  drawMap();
  drawPanel();
  document.getElementById("panel-area").scrollTop = 0;
  if (isPhone.matches) scrollTo({ top: 0, behavior: "smooth" });
  loadAround(true);
}

function selectKind(kindName) {
  state.kind = kindName;
  state.level = null;
  saveAddress();
  draw();
  loadAround();
}

// ---------- the visitor's own city ----------

function setMyCity(cityId) {
  state.myCity = cityId;
  try { localStorage.setItem("my-city", cityId); } catch { /* it still works, just without remembering */ }
}

function savedMyCity() {
  try { return localStorage.getItem("my-city"); } catch { return null; }
}

function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos((a.lat + b.lat) * rad / 2);
  return 6371 * Math.hypot(x, (b.lat - a.lat) * rad);
}

// Asks the browser where we are. The exact place never leaves this device: we only use it to pick a city.
function findMe() {
  if (!navigator.geolocation) {
    showCard("Your location", "This browser cannot share a location. Search for your city instead.");
    return;
  }
  const finding = new Promise((resolve) => navigator.geolocation.getCurrentPosition(
    ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude }),
    ({ code }) => resolve({ refused: code === 1 }), { maximumAge: 10 * 60 * 1000, timeout: 15000 }));
  Promise.all([finding, loadTowns().catch(() => [])]).then(([here, towns]) => {
    if (here.lat === undefined) {
      showCard("Your location", `${here.refused ? "Your browser did not share it." : "It could not be found."} Search for your city, then choose “Set as my city”.`);
      return;
    }
    // One of our cities has more to show, so it wins if the visitor is in it. Otherwise the nearest town does.
    const ours = nearestTo(here, ourCities(), kmBetween);
    const city = kmBetween(here, ours) < IN_THE_CITY ? ours : nearestTo(here, [ours, ...towns], kmBetween);
    const km = Math.round(kmBetween(here, city));
    if (km > FAR_AWAY) {
      showCard("Your location", `You seem to be ${km.toLocaleString("en-IN")} km from the nearest place we cover. Search for one instead.`);
      return;
    }
    if (city.isPlace) {
      keepPlace(city);
      addPlace(city, state.latest.cities);
    }
    setMyCity(city.id);
    selectCity(city.id);
    if (km > 25) {
      showCard("Nearest town", `${city.name} is the closest town we know, about ${km} km from you. For a closer forecast, search for your own village.`);
      closeCardSoon();
    }
  });
}

// ---------- start ----------

function draw() {
  switcher.replaceChildren(...Object.entries(KINDS).map(([kindName, kind]) => {
    const node = button({ onclick: () => selectKind(kindName) }, kind.title);
    node.setAttribute("aria-pressed", String(kindName === state.kind));
    return node;
  }));
  drawHealth();
  if (state.latest) {
    drawMap();
    drawPanel();
  } else {
    panel.replaceChildren(el("p", { textContent: "Readings could not be loaded. Please try again later." }));
  }
}

async function refresh() {
  state.problem = null;
  // Load separately, so one broken file does not hide the others.
  const files = { latest: "data/latest.json", status: "data/status.json" };
  if (!state.cameras.length) files.cameras = "cameras.json";
  if (state.news) files.news = "data/news.json"; // only if this visitor has looked at news
  const results = await Promise.allSettled(Object.values(files).map(loadJson));
  Object.keys(files).forEach((name, i) => {
    if (results[i].status === "fulfilled" && results[i].value) state[name] = results[i].value;
    else if (name === "latest" || name === "status") state.problem = "The newest data could not be loaded.";
  });
  if (!state.latest) return;
  for (const place of Object.values(onMap)) addPlace(place, state.latest.cities);
  applyLoaded(state.latest.cities);
}

// Like a game that loads the world around the player:
// 1. the city the visitor opened loads first, with all three readings;
// 2. then its neighbours on the map, cities and the biggest towns, for the chosen view only;
// 3. the rest of India stays as our shared copy, and costs no requests.
async function loadAround(showLayer = false) {
  if (!state.latest) return;
  const city = state.cityId && cityById(state.cityId);
  if (city && Object.keys(LIVE_SOURCES).some((name) => needsLoading(city, name))) {
    state.live = "loading";
    drawHealth();
    const work = loadAndDraw(Object.keys(LIVE_SOURCES).map((name) => [name, [city]]));
    await (showLayer ? whileLoading(`Getting live readings for ${city.name}`, work) : work);
  }
  const shown = Object.keys(LIVE_SOURCES).find((name) => LIVE_SOURCES[name].kinds.includes(state.kind));
  if (!cityMap.isClose() || travel.on) return; // the cities are faded while something moves on the map
  cityMap.showTowns(await loadTowns().catch(() => [])); // without the list, our cities still work
  const around = cityMap.nearby(ourCities(), allTowns);
  for (const place of around) if (place.isPlace) addPlace(place, state.latest.cities);
  await loadAndDraw([[shown, [...new Set(around.map((place) => cityById(place.id)))]]]);
}

async function loadAndDraw(requests) {
  const results = await Promise.allSettled(requests.map(([name, cities]) => loadCities(name, cities)));
  const failed = results.find((result) => result.status === "rejected");
  if (!failed && !results.some((result) => result.value)) return; // nothing was needed
  state.live = failed ? failed.reason.message : null;
  applyLoaded(state.latest.cities);
  if (isTyping()) return;
  const scrolled = document.getElementById("panel-area").scrollTop;
  draw();
  document.getElementById("panel-area").scrollTop = scrolled;
}

async function refreshAndDraw() {
  if (document.hidden) return; // nobody is looking
  await refresh();
  if (!isTyping()) draw();
  loadAround();
}

// Do not redraw the panel under someone who is typing a search.
const isTyping = () => Boolean(document.activeElement) && document.activeElement.id === "search";

async function start() {
  let arriving = null;
  const onArrive = () => { clearTimeout(arriving); arriving = setTimeout(loadAround, 400); }; // wait until the map rests
  const mapStarted = cityMap.start(pickOnMap, onArrive, pickMoving).catch((error) => {
    // Everything except the map still works without WebGL.
    document.getElementById("map").replaceChildren(el("p", { className: "map-problem",
      textContent: `The map could not start (${error.message}). The city list still works.` }));
  });
  await refresh();
  if (state.latest) {
    // The link, or this visitor's own city, may be a place that is not in our list.
    for (const id of [location.hash.slice(1).split("/")[0], savedMyCity() || ""]) {
      const place = await placeById(id).catch(() => null);
      if (!place) continue;
      keepPlace(place);
      addPlace(place, state.latest.cities);
    }
    applyLoaded(state.latest.cities);
    readAddress();
    state.myCity = cityById(savedMyCity()) ? savedMyCity() : null;
    if (!location.hash) state.cityId = state.myCity; // open where the visitor lives
  }
  draw(); // our shared copy at once, then live readings for this city
  loadAround(true);
  await mapStarted;
  if (state.cityId) cityMap.goTo(cityById(state.cityId));
}

document.getElementById("leave-3d").prepend(icon("arrow-left"));
document.getElementById("leave-3d").addEventListener("click", () => set3d(false));
new MutationObserver(() => state.latest && drawMap()) // grey dots differ between light and dark
  .observe(document.documentElement, { attributeFilter: ["data-theme"] });
start();
setInterval(refreshAndDraw, REFRESH_EVERY);
// Coming back to the tab counts as opening the page.
document.addEventListener("visibilitychange", refreshAndDraw);
