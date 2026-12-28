"""Reads and writes the JSON files that the map loads."""

import json
import os
from datetime import timedelta
from pathlib import Path

from collector.readings import from_text

ROOT = Path(__file__).resolve().parent.parent
CITIES_FILE = ROOT / "collector" / "cities.json"
DATA_DIR = ROOT / "site" / "data"

KEEP_DAYS = 8  # the map shows 7 days; older readings remain in the Git history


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
        json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    os.replace(temporary, path)


def history_path(data_dir, city_id):
    return data_dir / "history" / f"{city_id}.json"


def add_to_history(data_dir, reading, find_flags):
    """Flag a reading and save it in its city's file.

    A reading is identified by city + kind + source time. If that reading is
    already saved, the saved one is returned and nothing changes, so running
    the collector twice cannot create duplicates.
    """
    path = history_path(data_dir, reading["city"])
    history = read_json(path, {})
    same_kind = history.get(reading["kind"], [])
    for saved in same_kind:
        if saved["source_time"] == reading["source_time"]:
            return {**reading, **saved}

    end = from_text(reading["source_time"])
    earlier = [r for r in same_kind if end - timedelta(days=7) <= from_text(r["source_time"]) < end]
    reading = {**reading, "flags": find_flags(reading, earlier)}

    oldest = end - timedelta(days=KEEP_DAYS)
    kept = [r for r in same_kind if from_text(r["source_time"]) >= oldest]
    kept.append({name: reading[name] for name in ("source_time", "collected_at", "values", "flags")})
    history[reading["kind"]] = sorted(kept, key=lambda r: r["source_time"])
    write_json(path, history)
    return reading
