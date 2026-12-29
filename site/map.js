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
const MOST_NEARBY = 12;   // cities per stop, so one look around stays cheap
const FONT = ["Noto Sans Bold"];
const TERRAIN = {
  type: "raster-dem", // an image whose colours store the height of the ground
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  encoding: "terrarium", tileSize: 256, maxzoom: 14,
  attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain: Tilezen Joerd</a>',
};

const cityMap = {
  map: null, ready: false, theme: null, is3d: false,
  dots: { type: "FeatureCollection", features: [] }, selected: "",

  // onPick: a city was tapped. onArrive: the map stopped moving.
  async start(onPick, onArrive) {
    const maplibre = await import("./vendor/maplibre/maplibre-gl.mjs");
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
    map.on("mousemove", "dots", ({ features }) => {
      map.getCanvas().style.cursor = "pointer";
      label.setLngLat(features[0].geometry.coordinates).setText(features[0].properties.label).addTo(map);
    });
    map.on("mouseleave", "dots", () => { map.getCanvas().style.cursor = ""; label.remove(); });
    map.on("click", (event) => {
      // Look a little around the finger, because the dots are smaller than one.
      const { x, y } = event.point;
      const [hit] = map.queryRenderedFeatures([[x - 12, y - 12], [x + 12, y + 12]], { layers: ["dots"] });
      if (hit) onPick(hit.properties.id);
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
    if (this.is3d) map.setTerrain({ source: "terrain" });
    this.ready = true;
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

  // The cities on screen, nearest to the middle first. None while the view is too wide.
  nearby(cities) {
    if (!this.map || this.map.isMoving() || this.map.getZoom() < NEARBY_ZOOM) return [];
    const bounds = this.map.getBounds();
    const middle = this.map.getCenter();
    const distance = (city) => middle.distanceTo(middle.constructor.convert([city.lon, city.lat]));
    return cities.filter((city) => bounds.contains([city.lon, city.lat])).sort((a, b) => distance(a) - distance(b)).slice(0, MOST_NEARBY);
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
