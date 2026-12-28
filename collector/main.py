"""Collects one round of readings and news. Run with: python -m collector.main"""

import os
from datetime import datetime, timezone
from pathlib import Path

from collector.fetch import SOURCES, FetchError, RateLimited, fetch
from collector.news import update_news
from collector.readings import InvalidReading, find_flags, is_old, parse, to_text
from collector.storage import add_to_history, read_json, write_json

ROOT = Path(__file__).resolve().parent.parent
CITIES_FILE = ROOT / "collector" / "cities.json"
DATA_DIR = ROOT / "site" / "data"

GIVE_UP_AFTER = 5  # failed requests in a row mean the source is down, not the cities


def collect(cities, data_dir, now, fetch=fetch, simulate_failure="none"):
    """Fetch every city from every source, save the results, return the status.

    fetch is a parameter so that tests can pass in a fake one.
    """
    previous = {
        city["id"]: city
        for city in read_json(data_dir / "latest.json", {"cities": []})["cities"]
    }
    old_status = read_json(data_dir / "status.json", {"kinds": {}})

    latest = {
        city["id"]: {name: city[name] for name in ("id", "name", "state", "tier", "lat", "lon", "also")}
        for city in cities
    }
    errors = {kind: {} for source in SOURCES.values() for kind in source["kinds"]}

    for source_name, source in SOURCES.items():
        for city, payload, fetch_error in _fetch_all(source_name, cities, fetch, simulate_failure):
            for kind in source["kinds"]:
                last_good = previous.get(city["id"], {}).get(kind)
                error = fetch_error
                if error is None:
                    try:
                        reading = parse(kind, city["id"], payload, now)
                        latest[city["id"]][kind] = _save(data_dir, reading, now)
                        continue
                    except InvalidReading as problem:
                        error = str(problem)
                errors[kind][city["id"]] = error
                latest[city["id"]][kind] = _keep_last_good(last_good, error)

    status = {
        "checked_at": to_text(now),
        "kinds": {
            kind: _health(failed, len(cities), old_status.get("kinds", {}).get(kind, {}), now)
            for kind, failed in errors.items()
        },
    }
    status["overall"] = _overall(latest.values(), status["kinds"])
    write_json(data_dir / "latest.json",
               {"generated_at": to_text(now), "cities": list(latest.values())})
    write_json(data_dir / "status.json", status)
    return status


def _fetch_all(source_name, cities, fetch, simulate_failure):
    """Yield (city, payload, error) for every city. Exactly one of the last two is None."""
    gave_up = None
    failures_in_a_row = 0
    for city in cities:
        if simulate_failure in (source_name, "all"):
            yield city, None, "simulated failure"
            continue
        if gave_up:
            yield city, None, f"not requested, the source is failing: {gave_up}"
            continue
        try:
            payload = fetch(source_name, city)
        except FetchError as error:
            failures_in_a_row += 1
            if isinstance(error, RateLimited) or failures_in_a_row == GIVE_UP_AFTER:
                gave_up = str(error)
            yield city, None, str(error)
        else:
            failures_in_a_row = 0
            yield city, payload, None


def _save(data_dir, reading, now):
    """Store a good reading and return the entry for latest.json."""
    reading = add_to_history(data_dir, reading, find_flags)
    old = is_old(reading, now)
    return _entry(reading, "the source has not updated recently" if old else None)


def _keep_last_good(last_good, error):
    """After a failure, keep the last real values but clearly mark them stale."""
    if last_good is None or last_good["values"] is None:
        nothing = {"values": None, "source_time": None, "collected_at": None, "flags": []}
        return _entry(nothing, error)
    return _entry(last_good, error)


def _entry(reading, stale_reason):
    return {
        "values": reading["values"],
        "source_time": reading["source_time"],
        "collected_at": reading["collected_at"],
        "flags": reading["flags"],
        "stale": stale_reason is not None,
        "stale_reason": stale_reason,
    }


def _health(failed, total, old, now):
    worked = total - len(failed)
    return {
        "succeeded": worked,
        "failed": len(failed),
        "last_success_at": to_text(now) if worked else old.get("last_success_at"),
        "errors": failed,
    }


def _overall(cities, kinds):
    """ok: everything is fresh. down: nothing could be fetched. degraded: in between."""
    if all(kind["succeeded"] == 0 for kind in kinds.values()):
        return "down"
    if any(city[kind]["stale"] for city in cities for kind in kinds):
        return "degraded"
    return "ok"


def main():
    cities = read_json(CITIES_FILE, [])
    status = collect(
        cities=cities,
        data_dir=DATA_DIR,
        now=datetime.now(timezone.utc),
        simulate_failure=os.environ.get("SIMULATE_FAILURE") or "none",
    )
    print(f"overall: {status['overall']}")
    for kind, health in status["kinds"].items():
        print(f"{kind}: {health['succeeded']} succeeded, {health['failed']} failed")
        for city_id, error in health["errors"].items():
            print(f"  {city_id}: {error}")

    # News comes last and is separate: a news problem must never affect readings.
    news_file = DATA_DIR / "news.json"
    news = update_news(read_json(news_file, {}), cities, datetime.now(timezone.utc))
    write_json(news_file, news)
    print(f"news: {len(news['articles'])} headlines")
    for topic, state in news["topics"].items():
        print(f"  {topic}: {state.get('error') or 'ok'}")


if __name__ == "__main__":
    main()
