"use strict";
// Any town or village in India, found by name. Open-Meteo looks it up in the GeoNames list.
// A place behaves like one of our cities, but we keep no history or news for it.

const PLACES_URL = "https://geocoding-api.open-meteo.com/v1";
const places = readPlaces(); // the ones this device has opened: { id: place }

function readPlaces() {
  try { return JSON.parse(localStorage.getItem("places")) || {}; } catch { return {}; }
}

const withoutMarks = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); // Bārāmati -> Baramati

function toPlace(found) {
  const area = [...new Set([found.admin2, found.admin1].filter(Boolean).map((name) => withoutMarks(name).replace(/ district$/i, "")))];
  return { id: `p${found.id}`, name: withoutMarks(found.name), state: area.join(", "), tier: 3, isPlace: true,
    lat: found.latitude, lon: found.longitude, also: [] };
}

async function askPlaces(path) {
  const response = await fetch(`${PLACES_URL}/${path}`, { signal: AbortSignal.timeout(10000) });
  if (response.status === 404) return {};
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function searchPlaces(name) {
  const { results = [] } = await askPlaces(`search?name=${encodeURIComponent(name)}&count=12&language=en&countryCode=IN`);
  return results.filter((found) => found.feature_code.startsWith("PPL")).map(toPlace); // towns and villages only
}

// A place from a shared link, such as #p1277091/air.
async function placeById(id) {
  if (!/^p\d+$/.test(id)) return null;
  if (places[id]) return places[id];
  const found = await askPlaces(`get?id=${id.slice(1)}`);
  return found.country_code === "IN" ? toPlace(found) : null;
}

function keepPlace(place) {
  places[place.id] = place;
  try { localStorage.setItem("places", JSON.stringify(places)); } catch { /* it still works, just without remembering */ }
}

const onMap = {}; // places added on this visit, so they can be added again when latest.json is refreshed

// Add a place to the loaded cities, with no readings yet.
function addPlace(place, cities) {
  onMap[place.id] = place;
  if (cities.some((city) => city.id === place.id)) return;
  const nothing = { values: null, source_time: null, collected_at: null, flags: [], stale: true, stale_reason: "live readings have not arrived" };
  cities.push({ ...place, air: { ...nothing }, heat: { ...nothing }, water: { ...nothing } });
}
