// The flight relay. It runs on Cloudflare's free plan, not on GitHub Pages.
//
// Why it exists: adsb.lol hears many more aircraft over India than the source our page can read by itself,
// but it does not allow web pages to read it directly. So the page asks this relay, and the relay asks adsb.lol.
//
//   page  ->  GET /flights?lat=17.4&lon=78.5  ->  relay  ->  adsb.lol
//
// adsb.lol gives 500 free answers a day, shared by all our visitors. So the relay remembers each answer for
// 25 seconds, and visitors looking at the same area share it.
//
// Without a key, adsb.lol counts by internet address, and Cloudflare's addresses are shared with strangers who use up
// the same limit. A key gives us our own limit. It is saved in Cloudflare as the secret ADSBLOL_KEY, never in this file.

const SOURCE = "https://api.adsb.lol/v2/point";
const MILES = 100;                // nautical miles around the place, the same as the page uses
const FRESH_FOR = 25000;          // ms
const PAGES = ["https://suvishal.github.io", "http://localhost:8123"]; // who may read the answers
const INDIA = { south: 6, north: 38, west: 68, east: 98 };

// Cloudflare keeps these while this copy of the relay is running. It may start several copies,
// or stop one at any time. Then we only lose a little sharing, nothing important.
const answers = new Map();        // "17.4/78.5" -> { time, planes }
let restUntil = 0;                // after "too many requests", do not ask again before this time

// Rounding to 0.1 degrees (about 11 km) lets neighbours share an answer, and hides where exactly someone is.
function readPlace(params) {
  const [lat, lon] = ["lat", "lon"].map((name) => (params.get(name) ? Number(params.get(name)) : NaN));
  const isInIndia = lat >= INDIA.south && lat <= INDIA.north && lon >= INDIA.west && lon <= INDIA.east;
  return isInIndia ? `${lat.toFixed(1)}/${lon.toFixed(1)}` : null;
}

// Only airline flights (three letters and a number) and only what the page shows. Private aircraft stay private.
function keepAirlines({ ac = [] }) {
  return ac.filter(({ flight, lat }) => /^[A-Z]{3}\d/.test(flight || "") && typeof lat === "number")
    .map(({ flight, lat, lon, alt_baro, baro_rate, track, gs, t, desc, seen_pos = 0 }) => (
      { flight: flight.trim(), lat, lon, alt_baro, baro_rate, track, gs, t, desc, seen_pos }));
}

async function askSource(place, key) {
  const headers = { "User-Agent": "world-monitor", ...(key ? { "x-api-key": key } : {}) };
  const response = await fetch(`${SOURCE}/${place}/${MILES}`, { headers, signal: AbortSignal.timeout(10000) });
  if (response.status === 429) {
    restUntil = Date.now() + (Number(response.headers.get("Retry-After")) || 600) * 1000;
  }
  if (!response.ok) throw new Error(`adsb.lol answered ${response.status}`);
  return keepAirlines(await response.json());
}

async function getPlanes(place, key) {
  const now = Date.now();
  for (const [key, { time }] of answers) {
    if (now - time > FRESH_FOR) answers.delete(key);
  }
  if (!answers.has(place)) {
    if (now < restUntil) throw new Error("the free limit of adsb.lol is used up for now");
    // Only finished answers are shared. Cloudflare does not let one visitor's request wait for another's.
    const planes = await askSource(place, key);
    answers.set(place, { time: Date.now(), planes });
  }
  return answers.get(place);
}

export default {
  async fetch(request, env) { // env holds the secrets saved in Cloudflare
    const origin = request.headers.get("Origin");
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: {
      "Content-Type": "application/json", "Cache-Control": "no-store", Vary: "Origin",
      ...(PAGES.includes(origin) ? { "Access-Control-Allow-Origin": origin } : {}), // this header is what lets our page read the answer
    } });

    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/flights") return reply(404, { error: "use GET /flights?lat=..&lon=.." });
    if (origin && !PAGES.includes(origin)) return reply(403, { error: "this relay only serves World Monitor" });
    const place = readPlace(url.searchParams);
    if (!place) return reply(400, { error: "lat and lon must be a place in India" });

    const hasKey = Boolean(env.ADSBLOL_KEY); // says if a key is saved, never what it is
    try {
      const { time, planes } = await getPlanes(place, env.ADSBLOL_KEY);
      const age = (Date.now() - time) / 1000; // a remembered position is older than it was when we got it
      return reply(200, { hasKey, ac: planes.map((plane) => ({ ...plane, seen_pos: plane.seen_pos + age })) });
    } catch (error) {
      return reply(Date.now() < restUntil ? 429 : 502, { hasKey, error: error.message });
    }
  },
};
