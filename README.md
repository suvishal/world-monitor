# World Monitor

A public map of estimated air quality, heat and rainfall across India: 192 cities in every state and territory,
refreshed every hour or two, and about 6,900 more towns that load live when you look at them.
It has local news for each city, a 3D view of every place and a few official live cameras,
trains, buses and flights in and out of each place,
and a map of radio signals: rain radar, telecom masts, public Wi-Fi and LoRa gateways.
Pick a state, or search any town or village, for its live readings and the week ahead, in plain words for everyday life or farming.

**Live map:** https://suvishal.github.io/world-monitor/

> All values are **model estimates, not official station readings**. AQI uses the **US scale**, not India's.

## How it works

```mermaid
flowchart LR
  T["GitHub Actions<br>hourly or manual"] --> C["Collector<br>Python"]
  W["Open-Meteo<br>weather API"] --> C
  A["Open-Meteo<br>air quality API"] --> C
  N["GDELT<br>open news files"] --> C
  C --> F["JSON files<br>in this repo"]
  F --> P["GitHub Pages"]
  P --> B["Map in<br>your browser"]
```

1. The **Clock** workflow waits about an hour, starts the collector, then starts the next clock.
   GitHub's schedule is the backup. The collector skips if the readings are under 50 minutes old.
2. The collector asks each API about each city, checks the answers and saves them as JSON.
3. The same run reads the news files published since the last run and keeps headlines about our cities.
   Then it commits the JSON and publishes the `site/` folder.
4. The browser draws India from that JSON, then loads live readings for the city you open and its neighbours.
   There is no server or database.

"Use my location" picks the nearest city on your device. Your exact location is never sent or saved.

| Path | What it does |
|---|---|
| `collector/fetch.py` | HTTP requests, timeouts and retries |
| `collector/readings.py` | Parsing, validation and unusual-reading rules |
| `collector/news.py` | Finds headlines and matches them to cities |
| `collector/storage.py` | JSON files and the duplicate check |
| `collector/main.py` | Runs one collection and works out system health |
| `collector/signals.py` | Once a week, lists mapped masts, mobile cells, public Wi-Fi and LoRa gateways |
| `collector/india.json` | A rough outline of India, to leave out gateways in other countries |
| `site/signals.js` | The Signals tab and its map layers |
| `collector/trains.py` | Run by hand: turns the all-India train timetable into small files |
| `collector/tracks.mjs` | Run by hand: traces every train along the real tracks |
| `site/paths.js` | Finds the way along lines on the map |
| `site/routes.js` | The way of a train, bus or flight |
| `relay/worker.js` | The flight relay, on Cloudflare |
| `site/travel.js` | Trains, buses and flights: live positions, next departures |
| `site/app.js` | The panel: summary, city list, one city, news and cameras |
| `site/skyline.js` | One bar per city, north to south |
| `site/local-names.js` | Each city's name in its own script |
| `site/live.js` | Loads live readings for the cities being looked at |
| `site/loading.js`, `site/facts.js` | The see-through loading layer and its facts, each with a source |
| `site/week.js` | The week ahead: 7 days of rain, heat and air, for everyday life or farming |
| `site/places.js` | Finds any town or village by name |
| `site/map.js` | The map, its dots and the 3D view |
| `site/kinds.js` | Levels, colours and advice for air, heat and water |
| `site/cameras.json` | Hand-checked list of live cameras |
| `collector/towns.py` | Run by hand: builds the list of every town from GeoNames |
| `site/towns.js` | Finds towns by name, state or distance |
| `site/data/towns.json` | Every town's name and position, without readings |
| `site/data/latest.json` | Newest reading per city, for the map |
| `site/data/history/<city>.json` | One city's last 8 days, for the charts |
| `site/data/news.json` | Headlines from the last 7 days |
| `site/data/status.json` | System health: what worked, what failed and why |

## Key decisions

| Decision | Why | Cost |
|---|---|---|
| Files instead of a database | Free, no server to run, and Git keeps every version | Poor for complex queries or frequent writes |
| One request per city per API | A failure affects one city only | About 8,800 requests a day; the free limit is 10,000, so there is little room for more cities |
| Tier 3 places are asked every second round | Asking all 192 every round would pass the free limit | Their shared readings can be nearly two hours old |
| Other towns are never collected. The visitor's browser asks for them | 6,900 towns every hour would be 330,000 requests a day | No history, charts or news for them |
| One file with every town, loaded only when needed | One 130 KB download gives instant search, states and the nearest town | A visitor who only looks at one state still loads the whole list |
| Trains are stored by map square, not by city | Any town gets a train board, not only our cities | Busy squares are bigger (Kolkata: about 140 KB compressed) |
| One history file per city | Opening a city downloads one small file, not every city's data | Older days are only in the Git history |
| Heat and rainfall from one request | No extra API calls | If weather fails, both go stale |
| News from GDELT's open files, not its search service | The search service refused most of our requests. The files have never refused one | We download about 5 MB per 15 minutes and filter it ourselves |
| Only listed Indian publishers | Most other matches were websites reposting agency stories | A good publisher we have not listed is missed |
| A headline counts as local only if it names the city, or the article mentions that city most | Passing mentions are not local news | Some real local stories are missed |
| News runs last and may fail | Missing headlines must never block the readings | News can be older than the readings |
| News never affects the health badge | A missing headline is not a wrong reading | News problems only show inside the badge |
| All-or-nothing readings | Never mixes values from different times | One bad field rejects the whole reading |
| Retry only timeouts, network errors, invalid JSON and 5xx (3 attempts) | These are often temporary. A 4xx is not | A few seconds slower during trouble |
| Stop asking a source after HTTP 429, or 5 failures in a row | The source is failing, not one city | Remaining cities wait for the next run |
| Reading identity = city + kind + source time | Running twice cannot create duplicates | If the model revises an hour, we keep the first value |
| The page loads live readings only for the city you open, then its neighbours on the map: up to 12 cities and the 12 biggest towns | Like a game that loads the world around the player: nobody pays for places they never look at. A city costs 2 requests, then 1 for each neighbour (24 at most). Anything under 30 minutes old is not asked for again | The checks exist in Python and JavaScript, so a test compares them. The PM2.5 jump check only runs on collected readings |
| The rest of India comes from one shared copy | It costs visitors no requests, however many there are | Those readings can be an hour old or more |
| A Clock workflow that restarts itself | GitHub's schedule skipped most runs | Needs an environment with a wait timer, and stops itself if the timer is missing |
| The week ahead is loaded only when its box comes near the screen | It costs 2 requests, and a device keeps it for an hour | A redraw in a new tab asks again |
| Farming shows forecasts and known limits, not crop advice | Good advice depends on the crop, soil and stage. We link to the government's Kisan Call Centre instead | Farmers must still judge for themselves |
| No spraying advice | Published wind limits range from 5 to 20 km/h, so we show the wind and point to the product label | One less answer on the page |
| Freshness checked in the collector **and** the browser | If the collector dies, it cannot write "stale" itself | The 3-hour limit lives in two files |
| Total outage fails the run *after* publishing | The map shows stale data and the run still turns red | None worth noting |

## 3D view and live cameras

The whole map uses [MapLibre](https://maplibre.org/), which can tilt into 3D. An earlier version used Leaflet,
which only draws flat maps. MapLibre is bigger (about 415 KB compressed against 42 KB), but one library now does both.
The basemap and buildings come from [OpenFreeMap](https://openfreemap.org/) and ground height from open terrain
tiles. None of them needs a key. Without WebGL2 the map cannot start, but the rest of the page still works.
Google's own 3D tiles need a billing account, so the site links to Google Earth and Google Maps instead.

**Cameras** are listed by hand in `site/cameras.json`. The rules for adding one:

- The owner publishes it on purpose: on a YouTube channel in the name of the place it shows, or by listing it
  on [Windy](https://www.windy.com/webcams).
- We play it in YouTube's or Windy's own player, which needs no key. Windy opens live video in a new tab. Nothing is copied or recorded.
- We looked at each Windy camera's picture before adding it, and left one out because it carries adverts.
- Never an unsecured private camera, and never a repost of someone else's stream.

## Trains, buses and flights

Nothing loads until a visitor taps one of the three buttons on a city's page. Then the visitor's browser asks the
source directly, again every 20 seconds, and pauses after 10 minutes or while the page is in the background.

| | Source | Live? | What to know |
|---|---|---|---|
| Buses | [reclaim.city](https://api.reclaim.city/docs/), no key | Yes, where the operator's buses are tracked | Other cities show the timetable only, or nothing. Free to use with credit. The positions belong to the operators, so we show them and never store them |
| Flights | [adsb.lol](https://www.adsb.lol) (ODbL) through [our relay](#the-flight-relay), else [AvioADSB](https://avioadsb.org) (CC BY-NC 4.0). No keys | Yes | Volunteers' receivers, so flights are missing in both. AvioADSB misses more: on 30 December 2026 it had 0 aircraft near Hyderabad when adsb.lol had 22 and adsb.fi 19. Those two do not let a web page read them directly. AvioADSB allows 100 requests a day for each network. We judge "arriving" and "leaving" from height and climb. Private aircraft are left out |
| Trains | A community copy of the railways' timetable, through [India_GTFS](https://github.com/reclaimchennai/India_GTFS) | **No** | India's railways publish no open live positions. We show where the timetable puts a train and link to the official NTES site. The source states no licence |

Tapping one draws its way on the map: solid where it has been, dotted where it is going, with a picture where it is now.

| | The way | Where it is now |
|---|---|---|
| Trains | Real tracks. `collector/tracks.mjs` finds the shortest way along OpenStreetMap's railway lines for each of the 15,458 pairs of stops. 99.5% are traced; the rest are straight lines. Where the timetable gives a distance, our length is within 10% of it for 95% of the longer stretches | By the timetable, moved every second |
| Buses | The operator gives the stops in order. The browser finds the way between them along the roads of the basemap. This is a guess, and a stop without a road nearby gets a straight line. Stops published far off the route are left out | The bus's last GPS position |
| Flights | The direct way over the globe. The two airports come from an open list of flight numbers, [standing-data](https://github.com/vradarserver/standing-data) (CC0). If the aircraft is far from the listed route, we show none | The last signal. Between answers it keeps its speed and heading, for a minute at most |

Trains and buses share one path-finder, `site/paths.js` (the A* search), so there is one piece of code to test.

Update the train timetable with `python -m collector.trains`, then `node collector/tracks.mjs` (Node 22), then commit `site/data/trains`.

### The flight relay

A browser lets a page read another site's data only if that site allows it, with a header called `Access-Control-Allow-Origin` (this rule is CORS). adsb.lol does not send it. So `relay/worker.js`, a small program on Cloudflare's free plan, sits in between: the page asks the relay, the relay asks adsb.lol. The rule binds browsers, not servers.

- **One limit for everyone.** adsb.lol gives 500 answers a day without a key, and all visitors share them. The page asks every 30 seconds and the relay remembers an answer for 25 seconds, so people looking at the same area share it. One place watched without a break would use the day's answers in about 4 hours.
- **It is not needed.** If the relay fails, hears nothing, or has used up its limit, the page asks AvioADSB itself.
- **It passes on little.** Only GET, only places in India rounded to about 11 km, only airline flights. Browsers let only our page read it. This does not stop someone's own program from using up the limit.
- **One secret, which is optional.** Without a key, adsb.lol counts by internet address, and Cloudflare's are shared with strangers: in our first test only 4 of 12 requests got through. A free key gives us our own limit. It is saved in Cloudflare as the secret `ADSBLOL_KEY` and never reaches the page or this repository.
- **It stores nothing on disk.**

It is separate from GitHub Pages: Cloudflare deploys it from the `relay` folder when that folder changes. The page finds it through `FLIGHT_RELAY` in `site/travel.js`; while that is empty, the relay is not used.

Try it on your computer with `npx wrangler dev -c relay/wrangler.jsonc`, then open `http://localhost:8787/flights?lat=17.4&lon=78.5`.

## Radio signals

| Signal | Source | What to know |
|---|---|---|
| Rain radar | [RainViewer](https://www.rainviewer.com/), loaded by the visitor's browser | Free for personal and educational use. Parts of India have no radar in it |
| Telecom masts | OpenStreetMap | Only what volunteers mapped, far fewer than exist. A mast on the map says nothing about coverage |
| Mobile cells | [OpenCelliD](https://opencellid.org/) | Needs a free key. How many cells volunteers' phones have recorded in the 2 km square at each city's centre, old ones included. One tower carries several cells. Not a coverage map |
| Public Wi-Fi | OpenStreetMap | Named public places only. No homes, offices or holiday flats |
| LoRa gateways | [Packet Broker](https://www.thethingsindustries.com/docs/concepts/packet-broker/api/) | Owners chose to share these. Seen in the last 30 days, rounded to about 1 km |

The lists load only when a visitor asks for them. If a weekly refresh fails, the last list stays and the error is
written in `site/data/signals/index.json`.

Left out on purpose: Bluetooth, UWB, Zigbee and private networks have no open map, and scanning for them would track
people's devices. Maps of household Wi-Fi exist, but they expose homes.

**The OpenCelliD key** is the project's only secret. It is a repository secret named `OPENCELLID_KEY`, used only by the
weekly collection. It never reaches the site, the data files or the logs. Without it, everything else works and the
Mobile cells button stays hidden.

OpenCelliD publishes no country file for India and rounds Indian positions, so we use only its official count of
cells in an area. Copies of an older India file exist elsewhere. We do not use them.

## Stale and unusual readings

A reading is **stale** if the last attempt to refresh it failed, or if its source time is more than 3 hours old.
The map then shows the last real value in grey with its original time. If there never was one, it shows "–".

A reading is **unusual** if:

- US AQI is above 200 ("Very unhealthy" or worse).
- Rain today, or on any of the next 3 days, is 64.5 mm or more ("Heavy" for India's weather department).
- Feels-like temperature is 41°C or more (the "Danger" band of the US heat index).
- PM2.5 is at least double the city's 7-day median **and** at least 35 µg/m³ above it.
  This needs 48 earlier readings, so it starts after about two days.

These are simple project rules, not health advice.

## Cities

8 tier 1, 116 tier 2 and 68 smaller places. "Tier" has no single legal definition, so this uses the government's
house-rent classes (X is tier 1, Y is tier 2) as listed on
[Wikipedia](https://en.wikipedia.org/wiki/Classification_of_Indian_cities), which may differ slightly
from the official order. Coordinates come from Open-Meteo's geocoding API.

We chose the 68 smaller places ("tier 3" in our files) by hand to fill gaps. Before them, 12 states and territories had no place at all.
Now all 36 have one, and 94% of the towns we know are within 100 km of one.

Every other town comes from [GeoNames](https://www.geonames.org/). Update that list with `python -m collector.towns`, then commit `site/data/towns.json`.

## Limitations

- **Water shows rainfall, not water level.** On 2026-12-28 the two official reservoir sources could not be
  used from GitHub's machines: India-WRIS timed out and the Central Water Commission site answered HTTP 401.
- Only 8 of the 192 cities have a camera, two more cameras are elsewhere, and 8 of the 15 cameras show places of worship. We judged YouTube
  owners from channel names, not by contacting them. Six cameras send recent pictures, not video.
- The site cannot tell whether a camera is streaming right now. If it is offline, the player says so.
- 3D buildings come from OpenStreetMap volunteers. Many are missing or have guessed heights.
- Local city names: 132 of 180 match [GeoNames](https://www.geonames.org/). The other 48 have not been checked by a reader. 12 cities have none, mostly in the North-East.
- GeoNames is incomplete. Some towns are missing, misspelt or listed under an old district, and a few entries are suburbs. Villages are found only by searching.
- News is matched automatically, so a few headlines will be off topic. It is English only, and small cities
  often have none.
- Outside Europe, the air model has a grid of about 45 km and updates every 12 hours. It cannot show neighbourhood differences, and towns close together often show the same air.
- The AQI comes directly from Open-Meteo. It covers gases as well as particles, and may not match the PM values shown for the same hour.
- GitHub can delay or drop scheduled runs, even with four tries an hour, so "hourly" is a target.
- Live readings fill the page, not the 7-day charts or the PM2.5 jump check. Those use collected readings only.
- Open-Meteo limits free use by IP address. GitHub's machines are shared, so other users could use up the limit.
- The free API is for non-commercial use only: no ads or subscriptions.
- History starts on the day the collector first ran. Past days are not backfilled.
- The Git history grows with every run. It will need trimming one day.
- Borders are drawn by OpenStreetMap and may differ from India's official maps.

## Run it yourself

Needs Python 3.11 or newer. The collector has no dependencies.

```bash
python -m collector.main
```

```bash
python -m collector.news
```

```bash
python -m http.server 8000 --directory site
```

Then open http://localhost:8000. To see an outage, run this and reload the page:

```bash
SIMULATE_FAILURE=all python -m collector.main
```

Tests need pytest and make no network calls:

```bash
pip install -r requirements-dev.txt && pytest
```

Local runs change files in `site/data`. Undo that with `git restore site/data` before committing.

To publish a copy: in **Settings → Pages**, set **Source** to **GitHub Actions**, then run the
**Collect and publish** workflow. To add a city, add a line to `collector/cities.json`.

When something breaks, see [RUNBOOK.md](RUNBOOK.md). Past incidents go in [INCIDENTS.md](INCIDENTS.md).

## Credits

- [Weather and air quality data by Open-Meteo.com](https://open-meteo.com/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Air quality comes from the Copernicus Atmosphere Monitoring Service (CAMS).
- Towns and districts: [GeoNames](https://www.geonames.org/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), through [geonamescache](https://pypi.org/project/geonamescache/) and [cities.json](https://github.com/lutangar/cities.json). Changes: accents removed, our own cities left out.
- Live buses and bus times: the operators, via [reclaim.city](https://maps.reclaim.city/). Flights: [adsb.lol](https://www.adsb.lol) ([ODbL](https://opendatacommons.org/licenses/odbl/)) and [AvioADSB](https://avioadsb.org) (CC BY-NC 4.0). Flight routes and airports: [Virtual Radar Server](https://github.com/vradarserver/standing-data) (CC0). Train timetable: P. Radha Krishna's community GTFS, through [India_GTFS](https://github.com/reclaimchennai/India_GTFS).
- Cell tower data from [OpenCellID](https://opencellid.org), licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), and so is `cells.json`. Changes: counted per city centre.
- Masts and public Wi-Fi: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), so `masts.json` and `wifi.json` are under the [ODbL](https://opendatacommons.org/licenses/odbl/). LoRa gateways: Packet Broker. We found no licence stated for that data. Rain radar: RainViewer.
- Map: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [OpenFreeMap](https://openfreemap.org/) and © [OpenMapTiles](https://openmaptiles.org/), and so are the train tracks in `tracks/` ([ODbL](https://opendatacommons.org/licenses/odbl/)), drawn with [MapLibre](https://maplibre.org/). Terrain: [Tilezen Joerd](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
- Font: [Anek](https://github.com/EkType/Anek) by Ek Type, Mumbai (OFL). Icons: [Lucide](https://lucide.dev) (ISC).
