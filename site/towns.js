"use strict";
// Every town in India, from GeoNames (collector/towns.py). The list holds names and positions, no readings.
// It loads once, when someone zooms in, searches, picks a state or shares a location.

let townsLoading = null;
let allTowns = []; // biggest first

const toTown = ({ states, districts }, [id, name, state, district, lat, lon]) => ({
  id: `p${id}`, name, area: states[state], state: [districts[district], states[state]].filter(Boolean).join(", "),
  tier: 3, isPlace: true, lat, lon, also: [] });

function loadTowns() {
  townsLoading = townsLoading || loadJson("data/towns.json").then((list) => {
    allTowns = list.towns.map((row) => toTown(list, row));
    return allTowns;
  }).catch((error) => {
    townsLoading = null; // so that the next try asks again
    throw error;
  });
  return townsLoading;
}

// Towns in one state (or anywhere, if area is empty) whose name starts with these letters.
function findTowns(towns, area, words) {
  const wanted = words.trim().toLowerCase();
  return towns.filter((town) => (!area || town.area === area) && town.name.toLowerCase().startsWith(wanted));
}

const nearestTo = (here, list, distance) => list.reduce((best, next) => (distance(here, next) < distance(here, best) ? next : best));
