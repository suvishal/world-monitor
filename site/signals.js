"use strict";
// Radio signals on the map: rain radar, telecom masts, mobile cells, public Wi-Fi and LoRa gateways.
// The lists come from collector/signals.py. The radar picture comes live from RainViewer.

const RADAR_INDEX = "https://api.rainviewer.com/public/weather-maps.json";
const NEARBY_KM = 10;
const SIGNALS = {
  radar: { title: "Rain radar", short: "Radar", icon: "radar", color: "#4aa8d8",
    about: "Radio pulses bouncing off rain, seen by weather radars. Blank means no rain was seen, or no radar covers that place." },
  masts: { title: "Mobile and telecom masts", short: "Masts", icon: "radio-tower", color: "#c2409a", one: "mast", many: "masts",
    about: "Only those volunteers have mapped. India has far more." },
  cells: { title: "Mobile cells", short: "Cells", icon: "smartphone", color: "#c2409a", one: "cell", many: "cells",
    about: "Counted in the 2 km square at each city's centre. Volunteers' phones recorded them over the years, and one tower carries several. More does not mean a better signal." },
  wifi: { title: "Public Wi-Fi", short: "Wi-Fi", icon: "wifi", color: "#1f7ae0", one: "place", many: "places",
    about: "Cafes, stations, hotels and other public places that offer Wi-Fi. Some ask you to be a customer." },
  lora: { title: "LoRa gateways", short: "LoRa", icon: "router", color: "#b87400", one: "gateway", many: "gateways",
    about: "Long-range, low-power radio for sensors, such as water meters and farm probes. Active in the last 30 days, placed to about 1 km." },
};

const POINT_SIGNALS = ["cells", "masts", "wifi", "lora"]; // in drawing order, so masts sit on top of cells

const signals = { on: new Set(), lists: {}, index: null, radar: null, problem: null };

async function loadSignal(kind) {
  if (kind === "radar") {
    const response = await fetch(RADAR_INDEX, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { host, radar } = await response.json();
    const newest = radar.past.at(-1);
    signals.radar = { time: newest.time * 1000, tiles: `${host}${newest.path}/256/{z}/{x}/{y}/2/1_1.png` };
  } else if (!signals.lists[kind]) {
    signals.lists[kind] = await loadJson(`data/signals/${kind}.json`) || [];
  }
}

async function loadSignalIndex() {
  signals.index = signals.index || await loadJson("data/signals/index.json") || {};
}

const cellCount = ([, , , count]) => `${count.toLocaleString("en-IN")} ${count === 1 ? "cell" : "cells"} recorded`;

function signalLabel(kind, point) {
  if (kind === "wifi") return `${point[2]} (${point[3]}): public Wi-Fi`;
  if (kind === "lora") return `${point[2]} LoRa ${point[2] === 1 ? "gateway" : "gateways"}, within about 1 km`;
  if (kind === "cells") {
    return `${point[2]} centre: ${cellCount(point)}`;
  }
  return "Telecom mast";
}

function drawSignals() {
  const layers = {};
  for (const kind of POINT_SIGNALS) {
    layers[kind] = signals.on.has(kind) ? signals.lists[kind].map((point) => ({ at: [point[0], point[1]], count: point[3], label: signalLabel(kind, point) })) : [];
  }
  cityMap.showSignals(layers, signals.on.has("radar") ? signals.radar.tiles : null);
  drawKey();
}

// The black key on the map: the signals that are on, and any moving trains, buses or flights.
function drawKey() {
  const key = document.getElementById("signal-key");
  key.hidden = !signals.on.size && !travel.on;
  const moving = travel.on ? el("span", {}, el("i", { className: "moving" }), travel.on === "trains" ? (travel.points.length ? "Train, by the timetable" : "Trains")
    : `${travel.paused ? "Paused" : "Live"} ${travel.on}: ${travel.updated ? travel.points.length || "none" : "loading"}`) : "";
  key.replaceChildren(moving, ...[...signals.on].map((kind) => {
    const swatch = el("i");
    swatch.style.background = SIGNALS[kind].color;
    if (kind === "cells") swatch.style.opacity = 0.5; // the same pink as masts, but faint, as on the map
    const when = kind === "radar" ? `, ${age(signals.radar.time)}` : "";
    return el("span", {}, swatch, `${SIGNALS[kind].short}${when}`);
  }), button({ onclick: () => { stopTravel(); signals.on.clear(); drawSignals(); drawPanel(); } }, icon("x"), "Hide"));
  // Lift the map's credits above the key, so both can be read.
  document.documentElement.style.setProperty("--key-height", `${key.offsetHeight}px`);
}

// box: the list of buttons, redrawn after each tap.
async function toggleSignal(kind, box, city) {
  signals.problem = null;
  if (signals.on.has(kind)) signals.on.delete(kind);
  else {
    try {
      await loadSignal(kind);
      signals.on.add(kind);
      if (isPhone.matches) scrollTo({ top: 0, behavior: "smooth" }); // the map is above the panel
    } catch (error) {
      signals.problem = `${SIGNALS[kind].title} could not be loaded (${error.message}).`;
    }
  }
  drawSignals();
  fillSignals(box, city);
}

function signalCount(kind, city) {
  const { one, many } = SIGNALS[kind];
  const words = (count) => `${count.toLocaleString("en-IN")} ${count === 1 ? one : many}`;
  if (kind === "radar") return signals.on.has(kind) ? `Seen ${formatTime(signals.radar.time)}` : "Live picture, new every 10 minutes";
  if (!city && kind === "cells") return `${signals.index.cells.count.toLocaleString("en-IN")} cells across our city centres`;
  if (!city) return signals.index && signals.index[kind] ? `${words(signals.index[kind].count)} on the map` : "";
  const list = signals.lists[kind] || [];
  if (kind === "cells") {
    const here = list.find(([lon, lat]) => kmBetween(city, { lon, lat }) < 1);
    return here ? `${cellCount(here)} in the central 2 km` : "Only counted in the main cities";
  }
  const near = list.filter(([lon, lat]) => kmBetween(city, { lon, lat }) <= NEARBY_KM);
  return `${words(kind === "lora" ? near.reduce((sum, point) => sum + point[2], 0) : near.length)} within ${NEARBY_KM} km`;
}

// OpenCelliD asks for this wording beside the map.
const cellCredit = () => el("p", { className: "muted" }, "Cell tower data from ", outsideLink("https://opencellid.org", "OpenCellID"),
  ", licensed under ", outsideLink("https://creativecommons.org/licenses/by-sa/4.0/", "CC BY-SA 4.0"),
  ". Changes: counted per city centre.");

function fillSignals(box, city) {
  // Mobile cells need a key on the collector's side, so they may be missing.
  const available = Object.entries(SIGNALS).filter(([kind]) => kind !== "cells" || signals.index?.cells?.count);
  box.replaceChildren(...available.map(([kind, { title, icon: picture, color, about }]) => {
    const node = button({ onclick: () => toggleSignal(kind, box, city) }, icon(picture),
      el("span", {}, title, el("small", { textContent: signalCount(kind, city) }), city ? "" : el("small", { textContent: about })),
      el("em", { textContent: signals.on.has(kind) ? "On" : "Off" }));
    node.setAttribute("aria-pressed", String(signals.on.has(kind)));
    node.style.setProperty("--signal", color);
    return el("li", {}, node);
  }), available.some(([kind]) => kind === "cells") ? el("li", {}, cellCredit()) : "", signals.problem ? el("li", {}, el("p", { textContent: signals.problem })) : "");
}

// The Signals tab on the home page.
function signalsTab() {
  const box = el("ul", { className: "signals" });
  fillSignals(box);
  if (!signals.index) loadSignalIndex().then(() => fillSignals(box)).catch(() => {});
  return [
    el("p", { className: "muted", textContent: "Radio is all around us. Tap one to see it on the map. In a city's 3D view, masts stand up as columns." }),
    box,
    el("p", { className: "muted", textContent: "Bluetooth, UWB and Zigbee are missing on purpose. They reach only a few metres, so nobody publishes a map of them, and scanning for them would track people's own devices." }),
    el("p", { className: "muted" }, "Masts and Wi-Fi: © ", outsideLink("https://www.openstreetmap.org/copyright", "OpenStreetMap contributors"),
      ". LoRa: ", outsideLink("https://www.thethingsindustries.com/docs/concepts/packet-broker/api/", "Packet Broker"),
      ". Radar: ", outsideLink("https://www.rainviewer.com/", "RainViewer"), ". Lists are refreshed weekly.")];
}

// The same buttons on a city's page, counting what is near it.
function signalsNearby(city) {
  const box = el("ul", { className: "signals" }, el("li", {}, el("p", { textContent: "Loading…" })));
  const section = el("section", {}, el("h3", { textContent: "Signals nearby" }), box);
  whenNear(section, async () => {
    try {
      await loadSignalIndex();
      await Promise.all(POINT_SIGNALS.filter((kind) => signals.index[kind]?.count).map(loadSignal));
      fillSignals(box, city);
    } catch (error) {
      box.replaceChildren(el("li", {}, el("p", { textContent: `Signals could not be loaded (${error.message}).` })));
    }
  });
  return section;
}
