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

Open the health badge to see the last success for each topic, then the newest **News** run in the Actions tab.
New headlines reach the map at the next **Collect and publish** run.

- **`HTTP 429`:** GDELT allows very few requests, and GitHub's machines are shared. Each topic is tried once
  per run and again an hour later, usually from another machine. Several refusals in a row are normal. Old headlines stay for up to 7 days. Readings are not affected.
- **Wrong city:** add a `news_as` list to that city in `collector/cities.json`, as Anand has.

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

## The 3D view does not load

Check that https://tiles.openfreemap.org/styles/liberty opens. It is a free service with no guarantee.
The main map does not depend on it.
