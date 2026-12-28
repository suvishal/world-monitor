"use strict";
// Draws a small line chart as SVG. It knows nothing about cities or air quality.

const SVG = "http://www.w3.org/2000/svg";
const GAP_MS = 3 * 3600 * 1000; // a longer gap breaks the line instead of hiding it

function svg(tag, attributes, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

// points: [{time, values}] sorted by time. series: [{field, label, color}].
function lineChart({ points, series, start, end, unit, formatTime }) {
  const width = 340, height = 150, left = 34, right = 6, top = 8, bottom = 20;
  const all = points.flatMap((p) => series.map((s) => p.values[s.field]));
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]
    .find((size) => (Math.max(...all) - Math.min(0, ...all)) / size <= 4) || 2000;
  const low = Math.floor(Math.min(0, ...all) / step) * step;
  const high = Math.max(Math.ceil(Math.max(...all) / step) * step, low + step);
  const x = (time) => left + ((time - start) / (end - start)) * (width - left - right);
  const y = (value) => top + ((high - value) / (high - low)) * (height - top - bottom);

  const name = series.map((s) => s.label).join(" and ");
  const chart = svg("svg", { viewBox: `0 0 ${width} ${height}`, class: "chart", role: "img",
    "aria-label": `${name} over the last 7 days. The same numbers are in the table below.` });

  for (let value = low; value <= high; value += step) {
    chart.append(svg("line", { x1: left, x2: width - right, y1: y(value), y2: y(value), class: "grid" }));
    chart.append(svg("text", { x: left - 5, y: y(value) + 4, "text-anchor": "end" }, value));
  }
  chart.append(svg("text", { x: left, y: height - 5 }, "7 days ago"));
  chart.append(svg("text", { x: width - right, y: height - 5, "text-anchor": "end" }, "Now"));

  for (const { field, color } of series) {
    let path = "";
    points.forEach((point, i) => {
      const joined = i > 0 && point.time - points[i - 1].time <= GAP_MS;
      const joinsNext = i + 1 < points.length && points[i + 1].time - point.time <= GAP_MS;
      const at = [x(point.time), y(point.values[field])];
      path += `${joined ? "L" : "M"}${at}`;
      // A reading with no neighbours has no line, so draw it as a dot.
      if (!joined && !joinsNext) chart.append(svg("circle", { cx: at[0], cy: at[1], r: 4, fill: color }));
    });
    chart.append(svg("path", { d: path, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round" }));
  }

  // Pointing at the chart shows the nearest reading.
  const cursor = svg("line", { y1: top, y2: height - bottom, class: "cursor", visibility: "hidden" });
  chart.append(cursor);
  const readout = document.createElement("div");
  readout.className = "readout muted";
  readout.textContent = "Touch or hover to read a value.";
  chart.addEventListener("pointermove", (event) => {
    const box = chart.getBoundingClientRect();
    const target = ((event.clientX - box.left) / box.width) * width;
    const nearest = points.reduce((best, p) =>
      Math.abs(x(p.time) - target) < Math.abs(x(best.time) - target) ? p : best);
    cursor.setAttribute("x1", x(nearest.time));
    cursor.setAttribute("x2", x(nearest.time));
    cursor.setAttribute("visibility", "visible");
    const values = series.map((s) => `${s.label} ${nearest.values[s.field]}${unit}`).join(", ");
    readout.textContent = `${values} at ${formatTime(nearest.time)}`;
  });

  const box = document.createElement("div");
  if (series.length > 1) {
    for (const { label, color } of series) {
      const key = document.createElement("span");
      key.className = "key";
      const mark = document.createElement("i");
      mark.style.background = color;
      key.append(mark, label);
      box.append(key);
    }
  }
  box.append(chart, readout);
  return box;
}
