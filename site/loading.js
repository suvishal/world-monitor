"use strict";
// The see-through layer shown while a city loads. It never blocks taps, and it lifts as soon
// as the readings arrive. The fact stays a little longer, so there is time to read it.

const SHOW_AFTER = 250;        // quicker loads show nothing, so the page does not flicker
const LIFT_AFTER = 8000;       // never keep the page dim longer than this
const READING_TIME = 7000;

const loadingLayer = document.getElementById("loading");
const factCard = document.getElementById("fact");
let factsLeft = [];
let hideFact = null;

function showCard(heading, text, ...more) {
  clearTimeout(hideFact);
  factCard.replaceChildren(el("strong", { textContent: heading }), el("p", { textContent: text }), ...more,
    button({ className: "round", ariaLabel: "Close", onclick: () => { factCard.hidden = true; } }, icon("x")));
  factCard.hidden = false;
}
const closeCardSoon = () => { hideFact = setTimeout(() => { factCard.hidden = true; }, READING_TIME); };

function randomFact() {
  if (!factsLeft.length) factsLeft = [...FACTS]; // no repeats until all have been shown
  return factsLeft.splice(Math.floor(Math.random() * factsLeft.length), 1)[0];
}

// Show the layer while this work is going on.
async function whileLoading(title, work) {
  let shown = false;
  const appear = setTimeout(() => {
    shown = true;
    const { text, source, link } = randomFact();
    loadingLayer.hidden = false;
    showCard(title, text, outsideLink(link, `Source: ${source}`));
    factCard.classList.add("busy");
  }, SHOW_AFTER);
  const lift = () => {
    clearTimeout(appear);
    if (!shown) return;
    shown = false;
    loadingLayer.hidden = true;
    factCard.classList.remove("busy");
    factCard.querySelector("strong").textContent = "Did you know?";
    closeCardSoon();
  };
  const latest = setTimeout(lift, LIFT_AFTER);
  try {
    return await work;
  } finally {
    clearTimeout(latest);
    lift();
  }
}
