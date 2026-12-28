"""Turns an API response into a trusted reading, and flags unusual ones.

Everything here is a plain function of its inputs: no network and no files.
"""

import statistics
from datetime import datetime, timedelta, timezone

# Our field name -> (API field name, lowest believable value, highest believable value).
# The limits only catch broken data. They do not decide what is unhealthy.
# Water is missing here because it is added up from daily rainfall: see _rainfall.
FIELDS = {
    "air": {
        "pm2_5": ("pm2_5", 0, 2000),
        "pm10": ("pm10", 0, 5000),
        "us_aqi": ("us_aqi", 0, 1000),
        "ozone": ("ozone", 0, 2000),
        "nitrogen_dioxide": ("nitrogen_dioxide", 0, 5000),
    },
    "heat": {
        "temperature": ("temperature_2m", -40, 60),
        "feels_like": ("apparent_temperature", -50, 80),
        "humidity": ("relative_humidity_2m", 0, 100),
        "wind": ("wind_speed_10m", 0, 400),
    },
}

STALE_AFTER = timedelta(hours=3)
MAX_FUTURE = timedelta(hours=1)

HIGH_AQI = 200          # above this, the US scale says "Very unhealthy"
HIGH_FEELS_LIKE = 41    # deg C; the US heat index calls this level "Danger"
SPIKE_RATIO = 2         # PM2.5 at least double the city's recent median...
SPIKE_MIN_RISE = 35     # ...and at least this many ug/m3 above it
SPIKE_MIN_HISTORY = 48  # readings needed before the median means anything
HEAVY_RAIN = 64.5       # mm in one day; India's weather department calls this "heavy"

PAST_DAYS = 7
NEXT_DAYS = 3
MAX_DAILY_RAIN = 2000   # mm; above the world record for one day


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

    if kind == "water":
        values = _rainfall(payload)
    else:
        values = {
            name: _number(current.get(api_name), api_name, low, high)
            for name, (api_name, low, high) in FIELDS[kind].items()
        }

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


def _number(value, name, low, high):
    # bool is checked because Python treats True as the number 1.
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise InvalidReading(f"{name} is missing or not a number")
    if not low <= value <= high:
        raise InvalidReading(f"{name}={value} is outside {low} to {high}")
    return value


def _rainfall(payload):
    """Add up daily rainfall. The API returns 7 past days, today, then 3 more."""
    daily = payload.get("daily")
    days = daily.get("precipitation_sum") if isinstance(daily, dict) else None
    if not isinstance(days, list) or len(days) != PAST_DAYS + 1 + NEXT_DAYS:
        raise InvalidReading("daily rainfall is missing or has the wrong number of days")
    days = [_number(day, "precipitation_sum", 0, MAX_DAILY_RAIN) for day in days]
    past, today, coming = days[:PAST_DAYS], days[PAST_DAYS], days[PAST_DAYS + 1:]
    return {
        "rain_today": today,
        "rain_past_7_days": round(sum(past), 1),
        "rain_next_3_days": round(sum(coming), 1),
        "wettest_next_day": max(coming),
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
    if reading["kind"] == "water":
        flags = []
        if values["rain_today"] >= HEAVY_RAIN:
            flags.append(f"Heavy rain today ({values['rain_today']:g} mm)")
        if values["wettest_next_day"] >= HEAVY_RAIN:
            flags.append(f"Heavy rain forecast ({values['wettest_next_day']:g} mm in one day)")
        return flags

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
