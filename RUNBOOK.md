# Runbook

## Start here

1. Open the live map and click the **health badge**.
2. Open the newest **Collect and publish** run in the Actions tab.
3. Read its **Collect readings** step. It lists every failure with a reason, as does `site/data/status.json`.

| Badge | Meaning | Go to |
|---|---|---|
| ✅ All data fresh | Nothing to do | |
| ⚠️ Some data is stale | Some cities, or one source, failed or are old | A or B |
| ⛔ Data sources down | The last run got nothing at all | A |
| ⛔ Collector not updating | No completed check for over 3 hours | C |
| ❔ Health unknown | The browser could not load `status.json` | D |

## A. A source is failing

| Reason shown | Likely cause | Action |
|---|---|---|
| `HTTP 429` | Rate limit, perhaps used up by others on the same IP address | Wait for the next run, which may get another machine. If it lasts a day, log an incident |
| `HTTP 5xx`, `network error` | Open-Meteo or network trouble | Wait for one more run |
| `HTTP 400` | Our request is wrong, or the API changed | Compare `collector/fetch.py` with the [API docs](https://open-meteo.com/en/docs) |
| `is missing`, `is outside` | The response changed, or the data is bad | Open the API URL in a browser and compare it with `tests/samples/` |
| `simulated failure` | Someone ran the failure drill | Run the workflow again with `none` |
| `not requested, the source is failing` | We stopped after a 429 or 5 failures in a row | Look at the reason that follows it |

Heat and water come from the same request, so they normally fail together.

## B. Data is stale but nothing failed

The reason says "the source has not updated recently". The API answered with an old time.
This is upstream, so there is nothing to fix here. Do not raise the 3-hour limit to hide it.

## C. The collector stopped

- **No recent runs:** GitHub may have delayed or dropped them. Press **Run workflow**.
- **Workflow is disabled:** GitHub disables schedules in public repos after 60 days without activity. Press **Enable workflow**.
- **"Collect readings" is red:** often a damaged JSON file. The collector stops rather than overwrite history.
  Find the last good version with `git log -- site/data`, restore that file and commit it.
- **"Save data to the repo" is red:** usually someone pushed at the same moment. Run it again.

## D. The page or its files do not load

- **`deploy` is red:** check that **Settings → Pages → Source** is **GitHub Actions**, then run it again.
- **Cities show but the background map is blank:** OpenStreetMap tiles are unavailable. Our data is not affected.

## E. News is missing or old

Open the health badge to see when news last updated, then the **Collect news** step of the newest
**Collect and publish** run. That step may fail without failing the run.

- **A download failed:** nothing to do. The next run starts again at the first file that failed.
- **A publisher is missing:** add its domain to `PUBLISHERS` in `collector/news.py`.
- **Wrong city:** add a `news_as` list to that city in `collector/cities.json`, as Anand has.

## F. The Clock stopped

Actions > **Clock** should show one run waiting.

- **Nothing is waiting:** press **Run workflow** once.
- **It failed with "needs a wait timer":** Settings > Environments > `hourly-clock` > tick **Wait timer**, enter `52`,
  save, then press **Run workflow** on Clock.
- **To stop it:** disable the Clock workflow, then cancel the waiting run.

## G. Mobile cells are missing or old

1. Open `site/data/signals/index.json` and read `cells`. No `cells` entry means the `OPENCELLID_KEY` secret is not set.
2. "API Key not known" or "401" means the key is wrong. "429" means today's 1,000 free requests are used up.
   For a wrong key, check it at opencellid.org, then update it under Settings > Secrets and variables > Actions.
3. The next try is 12 hours after a failure. The map keeps the last good list until then.

## H. Trains, buses or flights do not load

These come straight from the source to the visitor's browser. Our collector is not involved.

1. The page shows the reason under the three buttons. "The free limit is used up" clears by itself, for flights within a day.
2. Buses: open https://api.reclaim.city/transit/v1/systems. If it fails, the service is down, and we can only wait.
3. Trains missing or wrong: the timetable is old. Run `python -m collector.trains`, then `node collector/tracks.mjs`, and commit the result.
4. Few flights, and the credit under the list says AvioADSB: the relay did not answer or heard nothing. Open its address with `/flights?lat=17.4&lon=78.5`.
   - `"ac": [...]` with aircraft: it works.
   - "answered 429" or "used up for now": the limit is used up. Without a key this is common. With one, wait until tomorrow.
   - `"hasKey": false`: Cloudflare has no secret called `ADSBLOL_KEY`. No `hasKey` at all: Cloudflare runs an old version, so deploy again.
   - "answered 401" or "403": the key is wrong or has run out. Get a new one and save it in Cloudflare → **world-monitor-relay** → **Settings** → **Variables and Secrets** as the secret `ADSBLOL_KEY`.
   - "answered 5xx": adsb.lol is down.
   - No answer: Cloudflare dashboard → **Workers & Pages** → **world-monitor-relay** → look at the last build and the logs.

## Failure drill

1. Actions → **Collect and publish** → **Run workflow** → set `simulate_failure` to `all`.
2. Expect grey cities with their old times, and the badge "Data sources down".
3. Expect the `alarm` job to be **red**. That is the alarm working.
4. Run it again with `none` and check that the map recovers.

After a real problem that visitors could see, add an entry to [INCIDENTS.md](INCIDENTS.md).

## A live camera shows "Video unavailable"

The owner probably restarted the stream, which gives it a new video ID.

1. Open the owner's channel from the link under the player and find the current live video.
2. Copy the 11 characters after `watch?v=` into `video` in `site/cameras.json`, and push.
3. If the channel no longer streams, delete its line.

## The map does not load

Check that https://tiles.openfreemap.org/styles/positron opens. It is a free service with no guarantee.
The city list, news and charts do not depend on it.
