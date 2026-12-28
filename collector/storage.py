"""Reads and writes the JSON files that the map loads."""

import json
import os
from datetime import timedelta

from collector.readings import from_text

HISTORY_DAYS = 7


def read_json(path, default):
    """Return the file's content, or default if the file does not exist yet.

    A damaged file raises an error on purpose. Treating it as empty would
    quietly overwrite real history.
    """
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, data):
    """Write to a temporary file, then rename it into place.

    The rename happens in one step, so a crash cannot leave half a file behind.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    os.replace(temporary, path)


def history_path(data_dir, day):
    return data_dir / "history" / f"{day}.json"


def add_to_history(data_dir, reading):
    """Save a reading in its day's file. Return False if it is already there.

    A reading is identified by city + kind + source time, so running the
    collector twice within the same source interval changes nothing.
    """
    path = history_path(data_dir, reading["source_time"][:10])
    readings = read_json(path, [])
    if any(_key(saved) == _key(reading) for saved in readings):
        return False
    readings.append(reading)
    write_json(path, readings)
    return True


def recent_history(data_dir, reading):
    """This city's readings of the same kind from the 7 days before this one."""
    end = from_text(reading["source_time"])
    start = end - timedelta(days=HISTORY_DAYS)
    found = []
    for days_back in range(HISTORY_DAYS + 1):
        day = (end - timedelta(days=days_back)).date()
        for saved in read_json(history_path(data_dir, day), []):
            same_series = saved["city"] == reading["city"] and saved["kind"] == reading["kind"]
            if same_series and start <= from_text(saved["source_time"]) < end:
                found.append(saved)
    return found


def _key(reading):
    return reading["city"], reading["kind"], reading["source_time"]
