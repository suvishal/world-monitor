"""Collects one round of readings. Run with: python -m collector.main"""

import os
from datetime import datetime, timedelta, timezone

from collector.fetch import SOURCES, FetchError, RateLimited, fetch
from collector.readings import InvalidReading, find_flags, from_text, is_old, parse, to_text
from collector.storage import CITIES_FILE, DATA_DIR, add_to_history, read_json, write_json

FRESH_FOR = timedelta(minutes=50)  # newer than this, there is no need to ask again
REST_TIER_3 = timedelta(minutes=80)  # tier 3 is asked every second round, to stay inside the free daily limit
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
    due = []
    for city in cities:
        if is_resting(city, previous.get(city["id"]), now):
            latest[city["id"]].update({kind: previous[city["id"]][kind] for kind in errors})
        else:
            due.append(city)

    for source_name, source in SOURCES.items():
        for city, payload, fetch_error in _fetch_all(source_name, due, fetch, simulate_failure):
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
            kind: _health(failed, len(due), old_status.get("kinds", {}).get(kind, {}), now)
            for kind, failed in errors.items()
        },
    }
    status["overall"] = _overall(latest.values(), status["kinds"])
    write_json(data_dir / "latest.json",
               {"generated_at": to_text(now), "cities": list(latest.values())})
    write_json(data_dir / "status.json", status)
    return status


def is_resting(city, last, now):
    """True for a tier 3 place whose readings are all good and recent, so this round can skip it."""
    if city["tier"] != 3 or last is None:
        return False
    entries = [last[kind] for source in SOURCES.values() for kind in source["kinds"]]
    return all(not entry["stale"] and now - from_text(entry["collected_at"]) < REST_TIER_3 for entry in entries)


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


def is_fresh(status, now):
    """True if the last round got everything and is still recent."""
    if status.get("overall") != "ok":
        return False
    checked_at = datetime.fromisoformat(status["checked_at"])
    return now - checked_at < FRESH_FOR


def main():
    now = datetime.now(timezone.utc)
    cities = read_json(CITIES_FILE, [])
    collected = {city["id"] for city in read_json(DATA_DIR / "latest.json", {"cities": []})["cities"]}
    is_same_list = collected == {city["id"] for city in cities}  # a new city should not wait an hour
    if os.environ.get("ALWAYS_COLLECT") != "yes" and is_same_list and is_fresh(read_json(DATA_DIR / "status.json", {}), now):
        print("skipped: the readings are still fresh")
        return
    status = collect(
        cities=cities,
        data_dir=DATA_DIR,
        now=now,
        simulate_failure=os.environ.get("SIMULATE_FAILURE") or "none",
    )
    print(f"overall: {status['overall']}")
    for kind, health in status["kinds"].items():
        print(f"{kind}: {health['succeeded']} succeeded, {health['failed']} failed")
        for city_id, error in health["errors"].items():
            print(f"  {city_id}: {error}")


if __name__ == "__main__":
    main()
