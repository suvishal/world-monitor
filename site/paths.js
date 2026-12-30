"use strict";
// Finds the way along lines on the map: railway tracks for trains, roads for buses.
// collector/tracks.mjs uses it once for every train. The browser uses it for the bus someone taps.
//
// The basemap comes in square tiles of 4,096 units. We work in those units, counted across the whole
// world at one zoom level, so lines from neighbouring tiles fit together.

const TILE_UNITS = 4096;

function toUnits([lon, lat], zoom) {
  const size = TILE_UNITS * 2 ** zoom;
  return [(lon + 180) / 360 * size, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * size];
}

function toLonLat([x, y], zoom) {
  const size = TILE_UNITS * 2 ** zoom;
  return [x / size * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y / size))) * 180 / Math.PI];
}

const gap = ([x1, y1], [x2, y2]) => Math.hypot(x2 - x1, y2 - y1);

// The part of a segment inside a tile, or null. Tiles overlap a little, and we want each stretch only once.
function clipSegment([x1, y1], [x2, y2], size) {
  let [from, to] = [0, 1];
  for (const [start, step] of [[x1, x2 - x1], [y1, y2 - y1]]) {
    if (step === 0) {
      if (start < 0 || start > size) return null;
      continue;
    }
    const [enter, leave] = [(0 - start) / step, (size - start) / step].sort((a, b) => a - b);
    from = Math.max(from, enter);
    to = Math.min(to, leave);
  }
  if (from >= to) return null;
  const at = (share) => [x1 + share * (x2 - x1), y1 + share * (y2 - y1)];
  return [at(from), at(to)];
}

// Cut a line at the edges of its tile and move it to world units.
function clipLine(line, tileX, tileY, extent) {
  const pieces = [];
  let piece = null;
  const move = ([x, y]) => [x * TILE_UNITS / extent + tileX * TILE_UNITS, y * TILE_UNITS / extent + tileY * TILE_UNITS];
  for (let i = 1; i < line.length; i += 1) {
    const inside = clipSegment(line[i - 1], line[i], extent);
    if (!inside) {
      piece = null;
      continue;
    }
    const [start, end] = inside.map(move);
    if (!piece || gap(piece.at(-1), start) > 0.01) pieces.push(piece = [start]);
    piece.push(end);
  }
  return pieces;
}

// lines: [{ points, weight }]. places: stations or stops that must be reachable.
// Lines from map tiles do not always meet exactly, so a loose end is joined to whatever passes within
// "join" units of it, and a place to the lines within "snap" units.
function buildNetwork(lines, places, { join, snap }) {
  const spots = [];    // where each node is
  const links = [];    // for each node: [other node, cost, ...]
  const segments = []; // [node, node, weight, [[share along it, node], ...]]
  const byPlace = new Map();
  const addSpot = (point) => { links.push([]); return spots.push(point) - 1; };
  const nodeAt = (point) => {
    const key = `${Math.round(point[0])},${Math.round(point[1])}`;
    if (!byPlace.has(key)) byPlace.set(key, addSpot(point));
    return byPlace.get(key);
  };
  const connect = (a, b, cost) => { links[a].push(b, cost); links[b].push(a, cost); };

  const ends = [];
  for (const { points, weight = 1 } of lines) {
    const nodes = points.map(nodeAt);
    for (let i = 1; i < nodes.length; i += 1) if (nodes[i] !== nodes[i - 1]) segments.push([nodes[i - 1], nodes[i], weight, []]);
    ends.push(nodes[0], nodes.at(-1));
  }

  // A grid of squares, each listing the segments that touch it, so we never search the whole country.
  const cell = Math.max(64, join, snap);
  const grid = new Map();
  segments.forEach(([a, b], index) => {
    const [[x1, y1], [x2, y2]] = [spots[a], spots[b]];
    for (let x = Math.floor(Math.min(x1, x2) / cell); x <= Math.floor(Math.max(x1, x2) / cell); x += 1) {
      for (let y = Math.floor(Math.min(y1, y2) / cell); y <= Math.floor(Math.max(y1, y2) / cell); y += 1) {
        const key = `${x},${y}`;
        if (grid.has(key)) grid.get(key).push(index); else grid.set(key, [index]);
      }
    }
  });

  // Join a node to the segments near it.
  const attach = (node, reach, most, penalty) => {
    const point = spots[node];
    const near = new Set();
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        for (const index of grid.get(`${Math.floor(point[0] / cell) + dx},${Math.floor(point[1] / cell) + dy}`) || []) near.add(index);
      }
    }
    const found = [];
    for (const index of near) {
      const [a, b] = segments[index];
      if (a === node || b === node) continue;
      const [[x1, y1], [x2, y2]] = [spots[a], spots[b]];
      const share = Math.min(1, Math.max(0, ((point[0] - x1) * (x2 - x1) + (point[1] - y1) * (y2 - y1)) / ((x2 - x1) ** 2 + (y2 - y1) ** 2)));
      const on = [x1 + share * (x2 - x1), y1 + share * (y2 - y1)];
      const away = gap(point, on);
      if (away <= reach) found.push({ index, share, on, away });
    }
    for (const { index, share, on, away } of found.sort((a, b) => a.away - b.away).slice(0, most)) {
      const joint = addSpot(on);
      segments[index][3].push([share, joint]);
      connect(node, joint, away * penalty);
    }
  };
  for (const node of new Set(ends)) attach(node, join, 4, 1);
  const placeNodes = places.map((point) => {
    const node = addSpot(point);
    attach(node, snap, 6, 3); // the penalty makes it prefer the closest line
    return node;
  });

  for (const [a, b, weight, joints] of segments) {
    const chain = [a, ...joints.sort(([one], [two]) => one - two).map(([, node]) => node), b];
    for (let i = 1; i < chain.length; i += 1) connect(chain[i - 1], chain[i], gap(spots[chain[i - 1]], spots[chain[i]]) * weight);
  }
  return { spots, links, placeNodes };
}

// The shortest way between two places (the A* search): always look first at the node whose way so far,
// plus the straight line still to go, is shortest. Returns points, or null if there is no way within "limit".
function shortestPath({ spots, links, placeNodes }, from, to, limit) {
  const [start, goal] = [placeNodes[from], placeNodes[to]];
  const cost = new Map([[start, 0]]);
  const cameFrom = new Map();
  const done = new Set();
  const queue = [[gap(spots[start], spots[goal]), start]]; // a heap: each item is smaller than the two below it
  const swap = (a, b) => { [queue[a], queue[b]] = [queue[b], queue[a]]; };
  const push = (item) => {
    let i = queue.push(item) - 1;
    while (i > 0 && queue[i][0] < queue[(i - 1) >> 1][0]) { swap(i, (i - 1) >> 1); i = (i - 1) >> 1; }
  };
  const pop = () => {
    const top = queue[0];
    const last = queue.pop();
    if (queue.length) {
      queue[0] = last;
      for (let i = 0; ;) {
        const child = [2 * i + 1, 2 * i + 2].filter((c) => c < queue.length).sort((a, b) => queue[a][0] - queue[b][0])[0];
        if (child === undefined || queue[child][0] >= queue[i][0]) break;
        swap(i, child);
        i = child;
      }
    }
    return top;
  };
  while (queue.length) {
    const [estimate, node] = pop();
    if (node === goal) {
      const path = [];
      for (let step = cameFrom.get(goal); step !== undefined && step !== start; step = cameFrom.get(step)) path.push(spots[step]);
      return path.length ? path.reverse() : null; // without the two places themselves, which stand beside the line
    }
    if (estimate > limit) return null;
    if (done.has(node)) continue;
    done.add(node);
    for (let i = 0; i < links[node].length; i += 2) {
      const [next, total] = [links[node][i], cost.get(node) + links[node][i + 1]];
      if (total < (cost.get(next) ?? Infinity)) {
        cost.set(next, total);
        cameFrom.set(next, node);
        push([total + gap(spots[next], spots[goal]), next]);
      }
    }
  }
  return null;
}

// Drop points that lie almost on the straight line between their neighbours (Douglas-Peucker).
function simplifyLine(points, tolerance) {
  const keep = new Set([0, points.length - 1]);
  const work = [[0, points.length - 1]];
  while (work.length) {
    const [first, last] = work.pop();
    const [[x1, y1], [x2, y2]] = [points[first], points[last]];
    const length = Math.hypot(x2 - x1, y2 - y1);
    let [worst, most] = [-1, tolerance];
    for (let i = first + 1; i < last; i += 1) {
      const [x, y] = points[i];
      const away = length ? Math.abs((x2 - x1) * (y1 - y) - (x1 - x) * (y2 - y1)) / length : gap(points[i], points[first]);
      if (away > most) [worst, most] = [i, away];
    }
    if (worst > 0) {
      keep.add(worst);
      work.push([first, worst], [worst, last]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

// ---------- lines as short text ----------
// Google's "encoded polyline": each point is stored as the step from the one before, in units of 0.0001 degrees (11 m).

function encodeLine(points) {
  let text = "";
  let before = [0, 0];
  for (const [lon, lat] of points) {
    const now = [Math.round(lat * 1e4), Math.round(lon * 1e4)];
    now.forEach((value, i) => {
      let step = value - before[i];
      step = step < 0 ? ~(step << 1) : step << 1;
      for (; step >= 32; step >>= 5) text += String.fromCharCode((32 | (step & 31)) + 63);
      text += String.fromCharCode(step + 63);
    });
    before = now;
  }
  return text;
}

function decodeLine(text) {
  const values = [];
  for (let i = 0, value = 0, shift = 0; i < text.length; i += 1) {
    const part = text.charCodeAt(i) - 63;
    value |= (part & 31) << shift;
    shift += 5;
    if (part < 32) {
      values.push(value & 1 ? ~(value >> 1) : value >> 1);
      [value, shift] = [0, 0];
    }
  }
  const points = [];
  for (let i = 0, lat = 0, lon = 0; i < values.length; i += 2) {
    lat += values[i];
    lon += values[i + 1];
    points.push([lon / 1e4, lat / 1e4]);
  }
  return points;
}

// ---------- moving along a line ----------
// Lines are lists of [lon, lat]. East-west degrees shrink away from the equator, so we correct for that.

const stepLength = ([lon1, lat1], [lon2, lat2]) => 111.32 * Math.hypot(lat2 - lat1, (lon2 - lon1) * Math.cos((lat1 + lat2) * Math.PI / 360));
const lineLength = (line) => line.reduce((sum, point, i) => (i ? sum + stepLength(line[i - 1], point) : 0), 0);

// Cut a line this many km from its start. Returns [the part before, the part after]. Both contain the cut.
function cutLine(line, km) {
  let left = Math.max(0, km);
  for (let i = 1; i < line.length; i += 1) {
    const length = stepLength(line[i - 1], line[i]);
    if (left <= length) {
      const share = length ? left / length : 0;
      const cut = [0, 1].map((axis) => line[i - 1][axis] + share * (line[i][axis] - line[i - 1][axis]));
      return [[...line.slice(0, i), cut], [cut, ...line.slice(i)]];
    }
    left -= length;
  }
  return [line, [line.at(-1), line.at(-1)]];
}

// The point of a line nearest to a place: how far along it is, how far away, and which way the line runs there.
function nearestOnLine(line, [lon, lat]) {
  const narrow = Math.cos(lat * Math.PI / 180);
  let best = { away: Infinity, km: 0, heading: 0 };
  let km = 0;
  for (let i = 1; i < line.length; i += 1) {
    const [x1, y1, x2, y2] = [(line[i - 1][0] - lon) * narrow, line[i - 1][1] - lat, (line[i][0] - lon) * narrow, line[i][1] - lat];
    const [dx, dy] = [x2 - x1, y2 - y1];
    const share = dx || dy ? Math.min(1, Math.max(0, -(x1 * dx + y1 * dy) / (dx * dx + dy * dy))) : 0;
    const away = 111.32 * Math.hypot(x1 + share * dx, y1 + share * dy);
    const length = 111.32 * Math.hypot(dx, dy);
    if (away < best.away) best = { away, km: km + share * length, heading: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 };
    km += length;
  }
  return best;
}
