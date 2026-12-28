"""Collects one round of readings. Run with: python -m collector.main"""

import os
from datetime import datetime, timezone
from pathlib import Path

from collector.fetch import SOURCES, FetchError, RateLimited, fetch
from collector.readings import InvalidReading, find_flags, is_old, parse, to_text
from collector.storage import add_to_history, read_json, recent_history, write_json

ROOT = Path(__file__).resolve().parent.parent
CITIES_FILE = ROOT / "collector" / "cities.json"
DATA_DIR = ROOT / "site" / "data"


def collect(cities, data_dir, now, fetch=fetch, simulate_failure="none"):
    """Fetch every city from both sources, save the results, return the status.

    fetch is a parameter so that tests can pass in a fake one.
    """
    previous = {
        city["id"]: city
        for city in read_json(data_dir / "latest.json", {"cities": []})["cities"]
    }
    old_status = read_json(data_dir / "status.json", {"sources": {}})

    latest = {city["id"]: dict(city) for city in cities}
    sources = {}
    for kind in SOURCES:
        errors = {}
        refused = None  # set once the API rate-limits us
        for city in cities:
            last_good = previous.get(city["id"], {}).get(kind)
            try:
                if simulate_failure in (kind, "all"):
                    raise FetchError("simulated failure")
                if refused:
                    raise FetchError(f"not requested, API is refusing us: {refused}")
                reading = parse(kind, city["id"], fetch(kind, city), now)
            except (FetchError, InvalidReading) as error:
                if isinstance(error, RateLimited):
                    refused = str(error)
                errors[city["id"]] = str(error)
                latest[city["id"]][kind] = _keep_last_good(last_good, str(error))
                continue
            latest[city["id"]][kind] = _save(data_dir, reading, last_good, now)

        failed = len(errors)
        old_source = old_status["sources"].get(kind, {})
        sources[kind] = {
            "succeeded": len(cities) - failed,
            "failed": failed,
            "last_success_at": (
                to_text(now) if failed < len(cities) else old_source.get("last_success_at")
            ),
            "errors": errors,
        }

    status = {
        "checked_at": to_text(now),
        "overall": _overall(latest.values(), sources),
        "sources": sources,
    }
    write_json(data_dir / "latest.json",
               {"generated_at": to_text(now), "cities": list(latest.values())})
    write_json(data_dir / "status.json", status)
    return status


def _save(data_dir, reading, last_good, now):
    """Store a good reading and return the entry for latest.json."""
    reading["flags"] = find_flags(reading, recent_history(data_dir, reading))
    is_new = add_to_history(data_dir, reading)
    if not is_new and last_good and last_good["source_time"] == reading["source_time"]:
        reading = last_good  # already stored: keep the original collection time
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


def _overall(cities, sources):
    """ok: everything is fresh. down: nothing could be fetched. degraded: in between."""
    if all(source["succeeded"] == 0 for source in sources.values()):
        return "down"
    if any(city[kind]["stale"] for city in cities for kind in sources):
        return "degraded"
    return "ok"


def main():
    status = collect(
        cities=read_json(CITIES_FILE, []),
        data_dir=DATA_DIR,
        now=datetime.now(timezone.utc),
        simulate_failure=os.environ.get("SIMULATE_FAILURE") or "none",
    )
    print(f"overall: {status['overall']}")
    for kind, source in status["sources"].items():
        print(f"{kind}: {source['succeeded']} succeeded, {source['failed']} failed")
        for city_id, error in source["errors"].items():
            print(f"  {city_id}: {error}")


if __name__ == "__main__":
    main()
