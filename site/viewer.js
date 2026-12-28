"use strict";
// The pop-up that shows a city in 3D or plays a live camera.
// Nothing here is downloaded until someone opens it, so the main map stays fast.

const viewer = document.getElementById("viewer");
const viewerBody = document.getElementById("viewer-body");
let map3d = null;

function openViewer(title, note, ...content) {
  document.getElementById("viewer-title").textContent = title;
  document.getElementById("viewer-note").replaceChildren(...note);
  viewerBody.replaceChildren(...content);
  viewer.showModal();
}

// Closing must really stop the video and free the 3D map's memory.
viewer.addEventListener("close", () => {
  if (map3d) map3d.remove();
  map3d = null;
  viewerBody.replaceChildren();
});
document.getElementById("viewer-close").addEventListener("click", () => viewer.close());

const outsideLink = (href, textContent) =>
  el("a", { href, textContent, target: "_blank", rel: "noopener noreferrer" });

// ---------- live cameras ----------

function openCamera(camera) {
  const frame = el("iframe", {
    src: `https://www.youtube-nocookie.com/embed/${camera.video}?autoplay=1&mute=1`,
    title: `Live camera: ${camera.place}`,
    allow: "autoplay; fullscreen; picture-in-picture",
    referrerPolicy: "strict-origin-when-cross-origin", // YouTube refuses players that hide where they are
  });
  openViewer(camera.place, [
    `Published by ${camera.owner} on YouTube. It can go offline at any time: `,
    outsideLink(camera.channel, "open the owner's channel"), ".",
  ], frame);
}

// ---------- 3D ----------

const STYLE_3D = "https://tiles.openfreemap.org/styles/liberty"; // streets and 3D buildings
const TERRAIN = {
  type: "raster-dem", // an image whose colours store the height of the ground
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  encoding: "terrarium", tileSize: 256, maxzoom: 14,
  attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain: Tilezen Joerd</a>',
};

async function open3d(city) {
  const box = el("div", { id: "map3d" }, el("p", { textContent: "Loading the 3D map…" }));
  openViewer(`${city.name} in 3D`, [
    "Drag to move. Turn and tilt with two fingers, or by dragging with the right mouse button. " +
    "Buildings come from OpenStreetMap volunteers, so many are missing or have guessed heights."], box);
  try {
    if (!document.getElementById("maplibre-css")) {
      document.head.append(el("link", { id: "maplibre-css", rel: "stylesheet", href: "vendor/maplibre/maplibre-gl.css" }));
    }
    const maplibre = await import("./vendor/maplibre/maplibre-gl.mjs");
    if (!box.isConnected) return; // closed while it was loading
    box.replaceChildren();
    const map = new maplibre.Map({
      container: box, style: STYLE_3D, center: [city.lon, city.lat], zoom: 16, pitch: 60, bearing: -20, maxPitch: 80,
    });
    map3d = map;
    map.addControl(new maplibre.NavigationControl({ visualizePitch: true }));
    map.on("load", () => {
      map.addSource("terrain", TERRAIN);
      map.setTerrain({ source: "terrain" });
    });
  } catch (error) {
    box.replaceChildren(el("p", { textContent:
      `The 3D map could not start (${error.message}). Your browser may not support WebGL. Try the Google Earth link instead.` }));
  }
}

// ---------- the part shown in each city's panel ----------

function lookAround(city) {
  const box = el("div", { className: "look" }, el("h3", { textContent: "Look around" }));
  const at = `${city.lat},${city.lon}`;
  box.append(el("p", { className: "buttons" },
    el("button", { type: "button", textContent: "🏙️ 3D view", onclick: () => open3d(city) }),
    outsideLink(`https://earth.google.com/web/@${at},0a,6000d,35y,0h,60t,0r`, "Google Earth ↗"),
    outsideLink(`https://www.google.com/maps/@?api=1&map_action=map&center=${encodeURIComponent(at)}&zoom=15&basemap=satellite`, "Google satellite ↗")));
  const cameras = state.cameras.filter((camera) => camera.city === city.id);
  box.append(cameras.length
    ? el("p", { className: "buttons" }, ...cameras.map((camera) => cameraButton(camera)))
    : el("p", { className: "muted", textContent: `We have not found an official public live camera for ${city.name} yet.` }));
  return box;
}

const cameraButton = (camera, where = "") =>
  el("button", { type: "button", textContent: `📹 ${where}${camera.place}`, onclick: () => openCamera(camera) });

function cameraList() {
  return el("details", { className: "look" },
    el("summary", { textContent: `📹 Live cameras (${state.cameras.length})` }),
    el("p", { className: "muted", textContent: "Only streams that owners publish on purpose. So far these are all places of worship." }),
    el("p", { className: "buttons" }, ...state.cameras.map((camera) =>
      cameraButton(camera, `${state.latest.cities.find((c) => c.id === camera.city).name}: `))));
}
