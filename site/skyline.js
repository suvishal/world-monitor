"use strict";
// The skyline: one bar per city, from the far north on the left to the far south on the right.
// It shows the shape of the whole country at once. The city list holds the same values as text.

// cities: [{id, label, size, color, faded}] in order. size is 0 to 1.
function skyline({ cities, onPoint, onPick, animate }) {
  const chart = svg("svg", { viewBox: `0 0 ${cities.length} 100`, preserveAspectRatio: "none", class: animate ? "bars rise" : "bars" });
  chart.setAttribute("aria-hidden", "true");
  const bars = cities.map((city, i) => {
    const height = 2 + city.size * 98; // even the smallest value stays visible
    const bar = svg("rect", { x: i + 0.1, y: 100 - height, width: 0.8, height, fill: city.color, opacity: city.faded ? 0.2 : 1 });
    bar.style.animationDelay = `${i * 4}ms`;
    chart.append(bar);
    return bar;
  });

  const readout = document.createElement("button");
  readout.type = "button";
  readout.textContent = "Slide along the skyline";
  let current = null;
  readout.addEventListener("click", () => current && onPick(current.id));

  function pointAt(event) {
    const box = chart.getBoundingClientRect();
    const i = Math.min(cities.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * cities.length)));
    current = cities[i];
    readout.textContent = `${current.label} →`;
    bars.forEach((bar, j) => bar.classList.toggle("on", i === j));
    onPoint(current.id);
  }
  chart.addEventListener("pointermove", pointAt);
  chart.addEventListener("pointerdown", pointAt);
  // A mouse can hit one thin bar, so a click opens it. A finger cannot, so it uses the button below.
  chart.addEventListener("click", (event) => { if (event.pointerType === "mouse") onPick(current.id); });
  chart.addEventListener("pointerleave", () => onPoint(null));

  const box = document.createElement("div");
  box.className = "skyline";
  const scale = document.createElement("p");
  const [north, south] = ["North", "South"].map((word) => {
    const node = document.createElement("span");
    node.textContent = word;
    return node;
  });
  scale.append(north, readout, south);
  box.append(chart, scale);
  return box;
}
