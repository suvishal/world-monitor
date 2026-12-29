"""The browser and the collector must turn the same answer into the same reading."""
import copy
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from collector.readings import InvalidReading, find_flags, parse

LIVE_JS = Path(__file__).parent.parent / "site" / "live.js"
SOURCES = {"air": "air_quality", "heat": "weather", "water": "weather"}

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")


def in_browser(cases, now):
    """Run live.js on each (kind, payload) and return what it made of them."""
    script = LIVE_JS.read_text() + """
      const { cases, now } = JSON.parse(require("fs").readFileSync(0, "utf8"));
      console.log(JSON.stringify(cases.map(([kind, payload]) => parseLive(kind, payload, now))));"""
    result = subprocess.run(["node", "-e", script], input=json.dumps({"cases": cases, "now": int(now.timestamp() * 1000)}),
                            capture_output=True, text=True, check=True, timeout=30)
    return json.loads(result.stdout)


def in_collector(kind, payload, now):
    try:
        reading = parse(kind, "test", payload, now)
    except InvalidReading:
        return None
    return {**{name: reading[name] for name in ("values", "source_time", "collected_at")},
            "flags": find_flags(reading, []), "stale": False, "stale_reason": None}


def test_browser_and_collector_agree(samples, now):
    def changed(kind, section, field, value):
        payload = copy.deepcopy(samples[SOURCES[kind]])
        payload[section][field] = value
        return kind, payload

    cases = [(kind, samples[source]) for kind, source in SOURCES.items()] + [
        changed("air", "current", "us_aqi", 201),
        changed("air", "current", "us_aqi", None),
        changed("air", "current", "pm2_5", -1),
        changed("air", "current", "time", None),
        changed("air", "current", "time", int(now.timestamp()) + 7200),
        changed("heat", "current", "apparent_temperature", 41),
        changed("heat", "current", "temperature_2m", 61),
        changed("heat", "current", "relative_humidity_2m", True),
        changed("water", "daily", "precipitation_sum", [1.1, 2.2, 0, 0, 0, 0, 0.3, 70.5, 1, 99.9, 3]),
        changed("water", "daily", "precipitation_sum", [0] * 10),
        changed("water", "daily", "precipitation_sum", [0] * 10 + [None]),
        ("heat", {"error": True}),
    ]
    expected = [in_collector(kind, payload, now) for kind, payload in cases]
    assert in_browser(cases, now) == expected
    assert expected[0] and expected[4] is None  # the comparison really covers both outcomes
