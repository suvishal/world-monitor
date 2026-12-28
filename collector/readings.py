"""Turns an API response into a trusted reading, and flags unusual ones.

Everything here is a plain function of its inputs: no network and no files.
"""

import statistics
from datetime import datetime, timedelta, timezone

# Our field name -> (API field name, lowest believable value, highest believable value).
# The limits only catch broken data. They do not decide what is unhealthy.
FIELDS = {
    "air": {
        "pm2_5": ("pm2_5", 0, 2000),
        "pm10": ("pm10", 0, 5000),
        "us_aqi": ("us_aqi", 0, 1000),
    },
    "heat": {
        "temperature": ("temperature_2m", -40, 60),
        "feels_like": ("apparent_temperature", -50, 80),
    },
}

STALE_AFTER = timedelta(hours=3)
MAX_FUTURE = timedelta(hours=1)

HIGH_AQI = 200          # above this, the US scale says "Very unhealthy"
HIGH_FEELS_LIKE = 41    # deg C; the US heat index calls this level "Danger"
SPIKE_RATIO = 2         # PM2.5 at least double the city's recent median...
SPIKE_MIN_RISE = 35     # ...and at least this many ug/m3 above it
SPIKE_MIN_HISTORY = 48  # readings needed before the median means anything


class InvalidReading(Exception):
    """The API answered, but the answer cannot be trusted."""


def parse(kind, city_id, payload, now):
    """Return a reading, or raise InvalidReading.

    All or nothing: one missing or impossible value rejects the whole reading,
    so the map never mixes values from different times.
    """
    current = payload.get("current") if isinstance(payload, dict) else None
    if not isinstance(current, dict):
        raise InvalidReading("response has no 'current' section")

    values = {}
    for name, (api_name, low, high) in FIELDS[kind].items():
        value = current.get(api_name)
        # bool is checked because Python treats True as the number 1.
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise InvalidReading(f"{api_name} is missing or not a number")
        if not low <= value <= high:
            raise InvalidReading(f"{api_name}={value} is outside {low} to {high}")
        values[name] = value

    timestamp = current.get("time")
    if isinstance(timestamp, bool) or not isinstance(timestamp, int):
        raise InvalidReading("time is missing or not a unix timestamp")
    try:
        source_time = datetime.fromtimestamp(timestamp, timezone.utc)
    except (ValueError, OverflowError, OSError):
        raise InvalidReading(f"time={timestamp} is not a real date") from None
    if source_time > now + MAX_FUTURE:
        raise InvalidReading("time is in the future")

    return {
        "city": city_id,
        "kind": kind,
        "source_time": to_text(source_time),
        "collected_at": to_text(now),
        "values": values,
        "flags": [],
    }


def find_flags(reading, history):
    """Return plain-language reasons why this reading is unusual (often none).

    history is this city's earlier readings of the same kind.
    """
    values = reading["values"]
    if reading["kind"] == "heat":
        if values["feels_like"] >= HIGH_FEELS_LIKE:
            return [f"Feels like {HIGH_FEELS_LIKE}°C or more"]
        return []

    flags = []
    if values["us_aqi"] > HIGH_AQI:
        flags.append(f"AQI above {HIGH_AQI}")
    if len(history) >= SPIKE_MIN_HISTORY:
        median = statistics.median(r["values"]["pm2_5"] for r in history)
        rise = values["pm2_5"] - median
        if values["pm2_5"] >= SPIKE_RATIO * median and rise >= SPIKE_MIN_RISE:
            flags.append(f"PM2.5 is far above this city's recent median ({median:g} µg/m³)")
    return flags


def is_old(reading, now):
    return now - from_text(reading["source_time"]) > STALE_AFTER


def to_text(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def from_text(text):
    return datetime.fromisoformat(text)
