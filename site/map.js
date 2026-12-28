"use strict";
// The map: coloured dots, flying to a city, and the 3D view.
// It knows nothing about the panel. app.js tells it what to draw.

const BASEMAPS = {
  light: "https://tiles.openfreemap.org/styles/positron",
  dark: "https://tiles.openfreemap.org/styles/dark",
};
const INDIA = [[68, 7], [97, 35.8]];
const INDIA_PADDING = { top: 16, left: 12, right: 12, bottom: 48 }; // keeps the south clear of the credits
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

  async start(onPick) {
    const maplibre = await import("./vendor/maplibre/maplibre-gl.mjs");
    this.theme = document.documentElement.dataset.theme;
    const map = this.map = new maplibre.Map({
      container: "map", style: BASEMAPS[this.theme], bounds: INDIA,
      fitBoundsOptions: { padding: INDIA_PADDING }, minZoom: 2, maxPitch: 75, attributionControl: { compact: true },
    });
    map.addControl(new maplibre.NavigationControl({ visualizePitch: true }), "top-right");
    // Changing the basemap removes our layers, so this runs after every change.
    map.on("style.load", () => this.addLayers());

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
    const dark = this.theme === "dark";
    const ink = dark ? "#f2f4f5" : "#1c2526";
    const paper = dark ? "#0d1213" : "#ffffff";
    // Our own city names replace the basemap's until the view is close.
    for (const layer of map.getStyle().layers) {
      if (/^(label_(city|town|village|other)|place_(city|town|village|other|suburb))/.test(layer.id)) {
        map.setLayerZoomRange(layer.id, 10, 24);
      }
    }
    map.addLayer({
      id: "buildings-3d", type: "fill-extrusion", source: "openmaptiles", "source-layer": "building", minzoom: 14,
      paint: {
        "fill-extrusion-color": dark ? "#46565a" : "#d3dbdc",
        "fill-extrusion-height": ["coalesce", ["get", "render_height"], 6],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0.92,
      },
    });
    map.addSource("terrain", TERRAIN);
    map.addSource("cities", { type: "geojson", data: this.dots });
    const size = (close) => ["case", ["==", ["get", "tier"], 1], close + 2, close];
    map.addLayer({
      id: "dots", type: "circle", source: "cities", maxzoom: 13,
      layout: { "circle-sort-key": ["get", "order"] },
      paint: {
        "circle-color": ["get", "color"],
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, size(3.5), 5, size(6.5), 6.5, size(13), 9, size(16)],
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 6, 1.5],
        "circle-stroke-color": dark ? "#0d1213" : "#1c252699", // dark enough to show the palest dots
      },
    });
    map.addLayer({
      id: "ring", type: "circle", source: "cities", maxzoom: 13, filter: ["==", ["get", "id"], this.selected],
      paint: {
        "circle-color": "transparent", "circle-stroke-color": ink, "circle-stroke-width": 3,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 9, 5, 12, 6.5, 19, 9, 22],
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
      paint: { "text-color": ink, "text-halo-color": paper, "text-halo-width": 1.5 },
    });
    if (this.is3d) map.setTerrain({ source: "terrain" });
    this.ready = true;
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
    this.map.setStyle(BASEMAPS[theme], { diff: false });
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
