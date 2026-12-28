# World Monitor

A public map of estimated air quality and heat for 20 major Indian cities, refreshed about every hour.

**Live map:** https://suvishal.github.io/world-monitor/

> All values are **model estimates, not official station readings**. AQI uses the **US scale**, not India's.

## How it works

```mermaid
flowchart LR
  T["GitHub Actions<br>hourly or manual"] --> C["Collector<br>Python"]
  W["Open-Meteo<br>weather API"] --> C
  A["Open-Meteo<br>air quality API"] --> C
  C --> F["JSON files<br>in this repo"]
  F --> P["GitHub Pages"]
  P --> B["Map in<br>your browser"]
```

1. GitHub Actions starts the collector at 17 minutes past each hour.
2. The collector asks each API about each city, checks the answers and saves them as JSON.
3. The same run commits the JSON and publishes the `site/` folder.
4. The browser loads the JSON and draws the map. There is no server or database.

| Path | What it does |
|---|---|
| `collector/fetch.py` | HTTP requests, timeouts and retries |
| `collector/readings.py` | Parsing, validation and unusual-reading rules |
| `collector/storage.py` | JSON files and the duplicate check |
| `collector/main.py` | Runs one collection and works out system health |
| `site/data/latest.json` | Newest reading per city, for the map |
| `site/data/history/YYYY-MM-DD.json` | Every reading, one file per UTC day |
| `site/data/status.json` | System health: what worked, what failed and why |

## Key decisions

| Decision | Why | Cost |
|---|---|---|
| Files instead of a database | Free, no server to run, and Git keeps every version | Poor for complex queries or frequent writes |
| One request per city per API | A failure affects one city only | 40 requests an hour instead of 2 |
| All-or-nothing readings | Never mixes values from different times | One bad field rejects the whole reading |
| Retry only timeouts, network errors, invalid JSON and 5xx (3 attempts) | These are often temporary. A 4xx is not | A few seconds slower during trouble |
| Stop asking a source after HTTP 429 | It is refusing us, not one city | Remaining cities wait for the next run |
| Reading identity = city + kind + source time | Running twice cannot create duplicates | If the model revises an hour, we keep the first value |
| Freshness checked in the collector **and** the browser | If the collector dies, it cannot write "stale" itself | The 3-hour limit lives in two files |
| Total outage fails the run *after* publishing | The map shows stale data and the run still turns red | None worth noting |

## Stale and unusual readings

A reading is **stale** if the last attempt to refresh it failed, or if its source time is more than 3 hours old.
The map then shows the last real value in grey with its original time. If there never was one, it shows "–".

A reading is **unusual** if:

- US AQI is above 200 ("Very unhealthy" or worse).
- Feels-like temperature is 41°C or more (the "Danger" band of the US heat index).
- PM2.5 is at least double the city's 7-day median **and** at least 35 µg/m³ above it.
  This needs 48 earlier readings, so it starts after about two days.

These are simple project rules, not health advice.

## Limitations

- Outside Europe, the air model has a grid of about 45 km and updates every 12 hours. It cannot show neighbourhood differences.
- The AQI comes directly from Open-Meteo. It covers gases as well as particles, and may not match the PM values shown for the same hour.
- GitHub can delay or drop scheduled runs, so "hourly" is a target.
- Open-Meteo limits free use by IP address. GitHub's machines are shared, so other users could use up the limit.
- The free API is for non-commercial use only: no ads or subscriptions.
- History starts on the day the collector first ran. Past days are not backfilled.
- Data files grow forever. This is fine for a long while, but not permanently.
- Borders are drawn by OpenStreetMap and may differ from India's official maps.

## Run it yourself

Needs Python 3.11 or newer. The collector has no dependencies.

```bash
python -m collector.main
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
- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), drawn with [Leaflet](https://leafletjs.com/).
