// Traces every train along the real railway lines. Run by hand after collector/trains.py: node collector/tracks.mjs
//
// The timetable only says where trains stop. The basemap (OpenStreetMap, through OpenFreeMap) knows where the
// tracks are. For each pair of stops in a row we find the shortest way along the tracks.
//
//   site/data/trains/tracks/<12>.json  {"PUNE LNL": line, ...} for the trains whose number starts with 12

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { PbfReader, VectorTile } from "../site/vendor/vector-tile/vector-tile.mjs";

const TRAINS = new URL("../site/data/trains/", import.meta.url);
const ZOOMS = [9, 10];
const UNIT_AT_ZOOM_9 = 18;      // metres in one tile unit, in the middle of India
const JOIN = 110;               // metres; loose ends this close are one track
const SNAP = 1500;              // metres; stations are sometimes placed beside the track
const ROUGHNESS = 25;           // metres; how far the stored line may stray from the track
const DETOUR = 2.5;             // a way this many times the straight line, plus the spare metres, is surely wrong
const SPARE = 25000;
const DOWNLOADS_AT_ONCE = 8;

// paths.js is a plain script for the page, so we run it and take what we need.
const { TILE_UNITS, toUnits, toLonLat, clipLine, buildNetwork, shortestPath, simplifyLine, encodeLine, gap } = new Function(
  `${readFileSync(new URL("../site/paths.js", import.meta.url), "utf8")}
  return { TILE_UNITS, toUnits, toLonLat, clipLine, buildNetwork, shortestPath, simplifyLine, encodeLine, gap };`)();

const groups = readdirSync(new URL("runs/", TRAINS)).map((file) => [file, JSON.parse(readFileSync(new URL(`runs/${file}`, TRAINS)))]);
const stations = Object.assign({}, ...groups.map(([, group]) => group.stations));
const codes = Object.keys(stations);
const number = new Map(codes.map((code, i) => [code, i]));

// Pairs of stops in a row, written the same way for both directions.
const pairName = (a, b) => (a < b ? `${a} ${b}` : `${b} ${a}`);
const pairsOf = ({ trains }) => new Set(Object.values(trains).flatMap(([, , , calls]) => (
  calls.slice(1).map(([code], i) => [calls[i][0], code]).filter(([a, b]) => a !== b).map(([a, b]) => pairName(a, b)))));
const pairs = new Set(groups.flatMap(([, group]) => [...pairsOf(group)]));

// The tiles under the straight lines between stops, and the ones around them.
function tilesFor(pairs, spots) {
  const tiles = new Set();
  for (const [a, b] of pairs.map((pair) => pair.split(" ").map((code) => spots[number.get(code)]))) {
    const steps = Math.ceil(gap(a, b) / (TILE_UNITS / 8)) + 1;
    for (let i = 0; i <= steps; i += 1) {
      const [x, y] = [0, 1].map((axis) => Math.floor((a[axis] + (b[axis] - a[axis]) * i / steps) / TILE_UNITS));
      for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) tiles.add(`${x + dx}/${y + dy}`);
    }
  }
  return [...tiles];
}

const { tiles: [address] } = await (await fetch("https://tiles.openfreemap.org/planet")).json();

async function readTracks(tiles, zoom) {
  const lines = [];
  const waiting = [...tiles];
  const download = async () => {
    while (waiting.length) {
      const name = waiting.pop();
      const response = await fetch(address.replace("{z}/{x}/{y}", `${zoom}/${name}`));
      if (!response.ok) throw new Error(`tile ${zoom}/${name}: HTTP ${response.status}`);
      const layer = new VectorTile(new PbfReader(new Uint8Array(await response.arrayBuffer()))).layers.transportation;
      for (let i = 0; i < (layer?.length || 0); i += 1) {
        const feature = layer.feature(i);
        if (feature.properties.class !== "rail") continue;
        for (const line of feature.loadGeometry()) {
          for (const points of clipLine(line.map((point) => [point.x, point.y]), ...name.split("/").map(Number), layer.extent)) lines.push({ points });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: DOWNLOADS_AT_ONCE }, download));
  return lines;
}

// First the whole country from far away. Small branch lines only appear on closer maps, so what is left tries again there.
const traced = {};
for (const zoom of ZOOMS) {
  const left = [...pairs].filter((pair) => !traced[pair]);
  const spots = codes.map((code) => toUnits(stations[code].slice(1), zoom));
  const tiles = tilesFor(left, spots);
  const metres = 1 / (UNIT_AT_ZOOM_9 / 2 ** (zoom - 9)); // units in a metre
  const network = buildNetwork(await readTracks(tiles, zoom), spots, { join: JOIN * metres, snap: SNAP * metres });
  for (const pair of left) {
    const [a, b] = pair.split(" ").map((code) => number.get(code));
    const path = shortestPath(network, a, b, gap(spots[a], spots[b]) * DETOUR + SPARE * metres);
    if (path) traced[pair] = encodeLine(simplifyLine(path, ROUGHNESS * metres).map((point) => toLonLat(point, zoom)));
  }
  console.log(`zoom ${zoom}: ${tiles.length} tiles, ${Object.keys(traced).length} of ${pairs.size} stretches traced`);
}

rmSync(new URL("tracks/", TRAINS), { recursive: true, force: true });
mkdirSync(new URL("tracks/", TRAINS));
for (const [file, group] of groups) {
  const found = [...pairsOf(group)].filter((pair) => traced[pair]).sort();
  writeFileSync(new URL(`tracks/${file}`, TRAINS), `${JSON.stringify(Object.fromEntries(found.map((pair) => [pair, traced[pair]])))}\n`);
}
