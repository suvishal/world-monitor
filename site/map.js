"use strict";
// The map: coloured dots, flying to a city, and the 3D view.
// It knows nothing about the panel. app.js tells it what to draw.

const BASEMAP = "https://tiles.openfreemap.org/styles/positron";
// We repaint the basemap in our own colours, so only the readings stand out.
const PALETTES = {
  light: { land: "#f5f5f5", green: "#ededed", sea: "#d3d6d8", road: "#dedede", border: "#a3a3a3", ink: "#111111", quiet: "#636363", paper: "#ffffff", building: "#d9d9d9", rim: "#11111199" },
  dark: { land: "#1c1c1c", green: "#202020", sea: "#090909", road: "#303030", border: "#5e5e5e", ink: "#ffffff", quiet: "#a3a3a3", paper: "#090909", building: "#4a4a4a", rim: "#090909" },
};
const INDIA = [[68, 7], [97, 35.8]];
const INDIA_PADDING = { top: 16, left: 12, right: 12, bottom: 48 }; // keeps the south clear of the credits
const NEARBY_ZOOM = 6.5;  // closer than this, the cities on screen load live readings
const MOST_NEARBY = 12;   // cities per stop, and as many towns, so one look around stays cheap
const FONT = ["Noto Sans Bold"];
const TERRAIN = {
  type: "raster-dem", // an image whose colours store the height of the ground
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  encoding: "terrarium", tileSize: 256, maxzoom: 14,
  attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain: Tilezen Joerd</a>',
};

const MAST_HEIGHT = 45; // metres; real heights are mostly unknown, so every column is the same

// The square root makes a circle's area, not its width, follow the count.
const sizeByCount = (small, large) => ["interpolate", ["linear"], ["sqrt", ["get", "count"]], 0, small, 60, large];

const signalPoints = (points) => ({ type: "FeatureCollection", features: points.map(({ at, label, count, name = "" }) => (
  { type: "Feature", geometry: { type: "Point", coordinates: at }, properties: { label, count, name } })) });

// A small square on the ground for each mast. The map raises it into a column.
const mastColumns = (points) => ({ type: "FeatureCollection", features: points.map(({ at: [lon, lat] }) => {
  const half = 0.00006; // about 7 m
  const corners = [[-half, -half], [half, -half], [half, half], [-half, half], [-half, -half]];
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [corners.map(([x, y]) => [lon + x, lat + y])] } };
}) });

// The round pictures that stand for a moving train, bus or flight, drawn once for each theme.
const TOKEN_SIZE = 60;
async function drawToken(picture, { ink, paper }) {
  const image = new Image();
  image.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${TOKEN_SIZE}" height="${TOKEN_SIZE}" viewBox="0 0 40 40">
    <circle cx="20" cy="20" r="18" fill="${ink}" stroke="${paper}" stroke-width="3"/>
    <g transform="translate(9.2 9.2) scale(.9)" fill="none" stroke="${paper}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${ICONS[picture]}</g></svg>`)}`;
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: TOKEN_SIZE, height: TOKEN_SIZE });
  const pen = canvas.getContext("2d");
  pen.drawImage(image, 0, 0);
  return pen.getImageData(0, 0, TOKEN_SIZE, TOKEN_SIZE);
}

const movingPoints = (points) => ({ type: "FeatureCollection", features: points.map(({ at, name, key, picture, turn = 0, faded = false }) => (
  { type: "Feature", geometry: { type: "Point", coordinates: at }, properties: { name, key, picture, turn, faded } })) });

// lines: [{ style: "done", "ahead", "guess" or "faint", points }]
const routeLines = (lines) => ({ type: "FeatureCollection", features: lines.filter(({ points }) => points.length > 1).map(({ style, points }) => (
  { type: "Feature", geometry: { type: "LineString", coordinates: points }, properties: { style } })) });

const cityMap = {
  map: null, ready: false, theme: null, is3d: false,
  dots: { type: "FeatureCollection", features: [] }, selected: "",
  signals: { cells: [], masts: [], wifi: [], lora: [] }, radar: null, // what signals.js wants shown
  towns: { type: "FeatureCollection", features: [] }, // every town, from towns.js
  moving: [], route: { lines: [], stops: [] }, tokens: {}, // trains, buses or flights and their way, from travel.js

  // onPick: a city was tapped. onArrive: the map stopped moving. onPickMoving: a train, bus or flight was tapped.
  async start(onPick, onArrive, onPickMoving) {
    const maplibre = await import("./vendor/maplibre/maplibre-gl.mjs");
    for (const [theme, colors] of Object.entries(PALETTES)) {
      for (const picture of ["train", "bus", "plane"]) this.tokens[`${picture}-${theme}`] = await drawToken(picture, colors);
    }
    this.theme = document.documentElement.dataset.theme;
    const map = this.map = new maplibre.Map({
      container: "map", style: BASEMAP, bounds: INDIA,
      fitBoundsOptions: { padding: INDIA_PADDING }, minZoom: 2, maxPitch: 75, attributionControl: { compact: true },
    });
    map.addControl(new maplibre.NavigationControl({ visualizePitch: true }), "top-right");
    // Changing the basemap removes our layers, so this runs after every change.
    map.on("style.load", () => this.addLayers());

    map.on("moveend", onArrive);

    const label = new maplibre.Popup({ closeButton: false, closeOnClick: false, offset: 14 });
    for (const layer of ["towns", "dots"]) {
      map.on("mousemove", layer, ({ features }) => {
        map.getCanvas().style.cursor = "pointer";
        label.setLngLat(features[0].geometry.coordinates).setText(features[0].properties.label).addTo(map);
      });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; label.remove(); });
    }
    map.on("click", (event) => {
      // Look a little around the finger, because the dots are smaller than one.
      const { x, y } = event.point;
      const nearby = [[x - 12, y - 12], [x + 12, y + 12]];
      const fromFinger = ({ geometry }) => map.project(geometry.coordinates).dist(event.point);
      const [hit] = map.queryRenderedFeatures(nearby, { layers: ["dots", "towns"] }).sort((a, b) => fromFinger(a) - fromFinger(b));
      const nearFinger = [[x - 7, y - 7], [x + 7, y + 7]];
      const [moving] = map.queryRenderedFeatures(nearFinger, { layers: ["moving"] });
      if (moving) {
        label.remove();
        onPickMoving(moving.properties.key);
        return;
      }
      const [signal] = map.queryRenderedFeatures(nearFinger, { layers: ["signal-lora", "signal-wifi", "signal-masts", "signal-cells"] });
      if (signal) {
        label.remove(); // the city label that a mouse brings up
        new maplibre.Popup({ closeButton: false, offset: 10 }).setLngLat(signal.geometry.coordinates).setText(signal.properties.label).addTo(map);
      } else if (hit) onPick(hit.properties.id);
    });
  },

  addLayers() {
    const map = this.map;
    const colors = PALETTES[this.theme];
    for (const layer of map.getStyle().layers) this.recolor(layer, colors);
    map.addLayer({
      id: "buildings-3d", type: "fill-extrusion", source: "openmaptiles", "source-layer": "building", minzoom: 14,
      paint: {
        "fill-extrusion-color": colors.building,
        "fill-extrusion-height": ["coalesce", ["get", "render_height"], 6],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0.92,
      },
    });
    map.addSource("terrain", TERRAIN);
    map.addSource("towns", { type: "geojson", data: this.towns });
    map.addLayer({
      id: "towns", type: "circle", source: "towns", minzoom: NEARBY_ZOOM, maxzoom: 13,
      paint: { "circle-color": colors.paper, "circle-stroke-color": colors.quiet, "circle-stroke-width": 1.5,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 6.5, 1.5, 10, 5] },
    });
    map.addLayer({
      id: "town-names", type: "symbol", source: "towns", minzoom: 8, maxzoom: 10, // then the basemap's own names take over
      layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": 11, "text-anchor": "top", "text-offset": [0, 0.5],
        "symbol-sort-key": ["get", "rank"] }, // the biggest towns get their names first
      paint: { "text-color": colors.quiet, "text-halo-color": colors.paper, "text-halo-width": 1.5 },
    });
    map.addSource("cities", { type: "geojson", data: this.dots });
    const grow = (small, extra) => ["+", small, ["*", extra, ["get", "size"]]]; // higher values get bigger dots
    map.addLayer({
      id: "dots", type: "circle", source: "cities", maxzoom: 13,
      layout: { "circle-sort-key": ["get", "order"] },
      paint: {
        "circle-color": ["get", "color"],
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, grow(2.5, 3.5), 5, grow(5, 10), 6.5, grow(13, 9), 9, grow(17, 12)],
        "circle-opacity": 0.92,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 6, 1.5],
        "circle-stroke-color": colors.rim,
      },
    });
    map.addLayer({
      id: "ring", type: "circle", source: "cities", maxzoom: 13, filter: ["==", ["get", "id"], this.selected],
      paint: {
        "circle-color": "transparent", "circle-stroke-color": colors.ink, "circle-stroke-width": 3,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, grow(6, 3.5), 5, grow(9, 10), 6.5, grow(18, 9), 9, grow(22, 12)],
      },
    });
    map.addLayer({
      id: "numbers", type: "symbol", source: "cities", minzoom: 6, maxzoom: 13,
      layout: { "text-field": ["get", "value"], "text-font": FONT, "text-size": 12, "text-allow-overlap": true },
      paint: { "text-color": ["get", "ink"] },
    });
    map.addLayer({
      id: "names", type: "symbol", source: "cities", maxzoom: 10,
      layout: {
        "text-field": ["get", "name"], "text-font": FONT, "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 8, 14],
        "text-anchor": "top", "text-offset": ["interpolate", ["linear"], ["zoom"], 4, ["literal", [0, 0.7]], 7, ["literal", [0, 1.3]]],
        "symbol-sort-key": ["-", 0, ["get", "order"]],
      },
      paint: { "text-color": colors.ink, "text-halo-color": colors.paper, "text-halo-width": 1.5 },
    });
    map.addSource("signal-cells", { type: "geojson", attribution: '<a href="https://opencellid.org">OpenCellID</a> <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>',
      data: signalPoints(this.signals.cells) });
    map.addLayer({
      id: "signal-cells", type: "circle", source: "signal-cells",
      paint: {
        "circle-color": SIGNALS.cells.color, "circle-pitch-alignment": "map", "circle-opacity": 0.55,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, sizeByCount(2, 16), 9, sizeByCount(8, 44), 14, sizeByCount(40, 160)],
      },
    });
    for (const kind of ["masts", "wifi", "lora"]) {
      map.addSource(`signal-${kind}`, { type: "geojson", data: signalPoints(this.signals[kind]) });
      const isRing = kind === "lora"; // few and rounded, so a wide ring instead of an exact dot
      map.addLayer({
        id: `signal-${kind}`, type: "circle", source: `signal-${kind}`,
        paint: {
          "circle-color": isRing ? "transparent" : SIGNALS[kind].color,
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, isRing ? 6 : 1.8, 10, isRing ? 14 : 5, 14, isRing ? 30 : 8],
          "circle-stroke-color": isRing ? SIGNALS[kind].color : colors.paper,
          "circle-stroke-width": isRing ? 3 : ["interpolate", ["linear"], ["zoom"], 6, 0, 9, 1.5],
        },
      });
    }
    map.addSource("mast-columns", { type: "geojson", data: mastColumns(this.signals.masts) });
    map.addLayer({
      id: "mast-columns", type: "fill-extrusion", source: "mast-columns", minzoom: 13,
      paint: { "fill-extrusion-color": SIGNALS.masts.color, "fill-extrusion-height": MAST_HEIGHT, "fill-extrusion-opacity": 0.9 },
    });
    // The way of a train, bus or flight: solid where it has been, dotted where it is going.
    map.addSource("route", { type: "geojson", data: routeLines(this.route.lines) });
    const isStyle = (...styles) => ["in", ["get", "style"], ["literal", styles]];
    const round = { "line-cap": "round", "line-join": "round" };
    map.addLayer({ id: "route-edge", type: "line", source: "route", filter: isStyle("done"), layout: round,
      paint: { "line-color": colors.paper, "line-width": 8 } });
    map.addLayer({ id: "route-done", type: "line", source: "route", filter: isStyle("done"), layout: round,
      paint: { "line-color": colors.ink, "line-width": 4 } });
    map.addLayer({ id: "route-ahead", type: "line", source: "route", filter: isStyle("ahead"), layout: round,
      paint: { "line-color": colors.ink, "line-width": 4, "line-dasharray": [0, 2] } }); // round ends make each empty dash a dot
    map.addLayer({ id: "route-faint", type: "line", source: "route", filter: isStyle("guess", "faint"), layout: round,
      paint: { "line-color": colors.quiet, "line-width": ["match", ["get", "style"], "guess", 3, 2], "line-dasharray": [0, 2.5],
        "line-opacity": ["match", ["get", "style"], "guess", 0.9, 0.55] } });
    map.addSource("route-stops", { type: "geojson", data: signalPoints(this.route.stops) });
    map.addLayer({ id: "route-stops", type: "circle", source: "route-stops",
      paint: { "circle-color": colors.paper, "circle-stroke-color": colors.ink, "circle-stroke-width": 2,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, ["case", [">", ["get", "count"], 0], 4, 0], 8, 3.5, 13, 5],
        "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 4, ["case", [">", ["get", "count"], 0], 1, 0], 7, 1] } });
    map.addLayer({
      id: "route-names", type: "symbol", source: "route-stops",
      layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": 12, "text-anchor": "top", "text-offset": [0, 0.6],
        "symbol-sort-key": ["-", 0, ["get", "count"]] }, // the first and last stop get their names first
      paint: { "text-color": colors.ink, "text-halo-color": colors.paper, "text-halo-width": 2 },
    });
    for (const picture of ["train", "bus", "plane"]) {
      if (map.hasImage(`token-${picture}`)) map.removeImage(`token-${picture}`); // the basemap has its own "bus", so ours needs another name
      map.addImage(`token-${picture}`, this.tokens[`${picture}-${this.theme}`], { pixelRatio: 2 });
    }
    map.addSource("moving", { type: "geojson", data: movingPoints(this.moving) });
    map.addLayer({
      id: "moving", type: "symbol", source: "moving",
      layout: { "icon-image": ["concat", "token-", ["get", "picture"]], "icon-rotate": ["get", "turn"], "icon-allow-overlap": true, "icon-ignore-placement": true,
        "symbol-sort-key": ["case", ["get", "faded"], 0, 1],
        "icon-size": ["interpolate", ["linear"], ["zoom"], 5, ["case", ["get", "faded"], 0.5, 0.95], 13, ["case", ["get", "faded"], 0.7, 1.2]] },
      paint: { "icon-opacity": ["case", ["get", "faded"], 0.4, 1] },
    });
    map.addLayer({
      id: "moving-names", type: "symbol", source: "moving", minzoom: 6,
      layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": 12, "text-anchor": "left", "text-offset": [1.4, 0] },
      paint: { "text-opacity": ["case", ["get", "faded"], 0, 1], "text-color": colors.ink, "text-halo-color": colors.paper, "text-halo-width": 2 },
    });
    if (this.is3d) map.setTerrain({ source: "terrain" });
    this.ready = true;
    this.hideRepeatedTowns();
    this.showSignals(this.signals, this.radar);
  },

  // lists: { masts, wifi, lora }, each a list of { at, label }. radar: a tile address, or null.
  showSignals(lists, radar) {
    this.signals = lists;
    this.radar = radar;
    if (!this.ready) return; // addLayers will draw them
    const map = this.map;
    for (const [kind, points] of Object.entries(lists)) map.getSource(`signal-${kind}`).setData(signalPoints(points));
    map.getSource("mast-columns").setData(mastColumns(lists.masts));
    map.setLayoutProperty("signal-cells", "visibility", lists.cells.length ? "visible" : "none"); // hides its credit too
    if (map.getLayer("radar")) map.removeLayer("radar");
    if (map.getSource("radar")) map.removeSource("radar");
    if (radar) {
      map.addSource("radar", { type: "raster", tiles: [radar], tileSize: 256, maxzoom: 7, // RainViewer has nothing closer
        attribution: '<a href="https://www.rainviewer.com/">RainViewer</a>' });
      map.addLayer({ id: "radar", type: "raster", source: "radar", paint: { "raster-opacity": 0.75 } }, "dots");
    }
    this.fadeCities();
  },

  // Fade the cities while something else is on the map, so that it stands out.
  fadeCities() {
    const map = this.map;
    const lists = this.signals;
    const isBusy = Boolean(this.radar || this.moving.length || this.route.lines.length) || Object.values(lists).some((points) => points.length);
    const faded = lists.cells.length ? 0 : this.route.lines.length ? 0.1 : 0.2; // cell circles sit exactly on the cities
    map.setPaintProperty("dots", "circle-opacity", isBusy ? faded : 0.92);
    map.setPaintProperty("dots", "circle-stroke-opacity", isBusy ? faded : 1);
    map.setPaintProperty("numbers", "text-opacity", isBusy ? 0 : 1);
    map.setPaintProperty("names", "text-opacity", this.route.stops.length ? 0 : 1);
    map.setLayoutProperty("towns", "visibility", isBusy ? "none" : "visible");
    map.setLayoutProperty("town-names", "visibility", isBusy ? "none" : "visible");
  },

  // points: a list of { at, name, key, picture, turn, faded }
  showMoving(points) {
    this.moving = points;
    if (!this.ready) return; // addLayers will draw them
    this.map.getSource("moving").setData(movingPoints(points));
    this.fadeCities();
  },

  // The map's credit starts open. After the visitor's first tap it may fold behind its (i) button.
  foldCredit() {
    const credit = this.map?.getContainer().querySelector(".maplibregl-compact-show");
    credit?.classList.remove("maplibregl-compact-show");
    credit?.removeAttribute("open");
  },

  // stops: a list of { at, name, count }, where count is 1 for the first and last stop.
  showRoute(lines, stops) {
    this.route = { lines, stops };
    if (!this.ready) return; // addLayers will draw them
    this.map.getSource("route").setData(routeLines(lines));
    this.map.getSource("route-stops").setData(signalPoints(stops));
    this.fadeCities();
  },

  // Move so that these places are in view.
  lookAt(places, zoom) {
    if (!this.map || this.is3d) return;
    if (places.length === 1) {
      this.map.easeTo({ center: places[0], zoom: zoom || Math.max(this.map.getZoom(), 9) });
      return;
    }
    const [lons, lats] = [0, 1].map((axis) => places.map((place) => place[axis]));
    this.map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: { top: 45, bottom: 80, left: 45, right: 55 }, maxZoom: zoom || 9 });
  },

  // One basemap layer in our colours.
  recolor(layer, colors) {
    const map = this.map;
    const { id, type } = layer;
    if (type === "background") map.setPaintProperty(id, "background-color", colors.land);
    if (type === "fill") map.setPaintProperty(id, "fill-color", id === "water" ? colors.sea : colors.green);
    if (type === "line") {
      map.setPaintProperty(id, "line-color",
        id.startsWith("boundary") ? colors.border : id === "waterway" ? colors.sea : colors.road);
    }
    if (type === "symbol" && !id.includes("shield")) { // road signs keep their own colours
      map.setPaintProperty(id, "text-color", colors.quiet);
      map.setPaintProperty(id, "text-halo-color", colors.paper);
    }
    // Our own city names replace the basemap's until the view is close.
    if (/^label_(city|town|village|other)/.test(id)) map.setLayerZoomRange(id, 10, 24);
  },

  isClose() {
    return Boolean(this.map) && !this.map.isMoving() && this.map.getZoom() >= NEARBY_ZOOM;
  },

  // Small empty circles for every town. A tap opens one.
  showTowns(towns) {
    if (this.towns.features.length) return; // the list never changes during a visit
    this.towns = { type: "FeatureCollection", features: towns.map(({ id, name, state, lat, lon }, rank) => (
      { type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { id, name, rank, label: `${name}, ${state}` } })) };
    if (this.ready) this.map.getSource("towns").setData(this.towns); // otherwise addLayers will draw them
  },

  // A town with a reading has a coloured dot, so its empty circle goes.
  hideRepeatedTowns() {
    const shown = this.dots.features.map(({ properties }) => properties.id);
    for (const layer of ["towns", "town-names"]) this.map.setFilter(layer, ["!", ["in", ["get", "id"], ["literal", shown]]]);
  },

  // What to load for this view: the cities nearest to the middle, and the biggest towns. Nothing while the view is too wide.
  nearby(cities, towns) {
    if (!this.isClose()) return [];
    const bounds = this.map.getBounds();
    const middle = this.map.getCenter();
    const distance = (city) => middle.distanceTo(middle.constructor.convert([city.lon, city.lat]));
    const inView = (list) => list.filter((place) => bounds.contains([place.lon, place.lat]));
    return [...inView(cities).sort((a, b) => distance(a) - distance(b)).slice(0, MOST_NEARBY), ...inView(towns).slice(0, MOST_NEARBY)];
  },

  // Ring one city while someone points at it elsewhere on the page.
  mark(cityId) {
    if (this.ready) this.map.setFilter("ring", ["==", ["get", "id"], cityId || this.selected]);
  },

  show(dots, selected) {
    this.dots = dots;
    this.selected = selected || "";
    if (!this.ready) return; // addLayers will draw them
    this.map.getSource("cities").setData(dots);
    this.hideRepeatedTowns();
    this.map.setFilter("ring", ["==", ["get", "id"], this.selected]);
  },

  setTheme(theme) {
    if (!this.map || theme === this.theme) return;
    this.theme = theme;
    this.ready = false;
    this.map.setStyle(BASEMAP, { diff: false });
  },

  goTo(city, in3d = false) {
    if (!this.map) return;
    this.is3d = in3d;
    this.map.resize();
    if (this.ready) this.map.setTerrain(in3d ? { source: "terrain" } : null);
    if (!city) this.map.fitBounds(INDIA, { padding: INDIA_PADDING, pitch: 0, bearing: 0 });
    else this.map.flyTo({ center: [city.lon, city.lat], zoom: in3d ? 15.8 : 8.5, pitch: in3d ? 62 : 0, bearing: in3d ? -20 : 0,
      duration: in3d ? 3500 : 1800 });
  },
};
