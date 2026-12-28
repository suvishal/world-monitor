"""Talks to Open-Meteo. Knows about HTTP, and nothing about cities or files."""

import json
import time
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT_SECONDS = 6
MAX_ATTEMPTS = 3  # the first try plus two retries

# Each source is one API request per city. "kinds" lists the readings we make
# from its answer: the weather answer gives both heat and water (rainfall).
SOURCES = {
    "air_quality": {
        "url": "https://air-quality-api.open-meteo.com/v1/air-quality",
        "kinds": ["air"],
        "ask_for": {"current": "pm2_5,pm10,us_aqi,ozone,nitrogen_dioxide"},
    },
    "weather": {
        "url": "https://api.open-meteo.com/v1/forecast",
        "kinds": ["heat", "water"],
        "ask_for": {
            "current": "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m",
            "daily": "precipitation_sum",
            "past_days": 7,       # 7 full days before today...
            "forecast_days": 4,   # ...then today and the next 3
            "timezone": "Asia/Kolkata",  # so that a "day" is an Indian day
        },
    },
}


class FetchError(Exception):
    """This request failed. The next city may still work."""


class RateLimited(FetchError):
    """The API is refusing us altogether, so asking for more cities is pointless."""


def build_url(source_name, city):
    source = SOURCES[source_name]
    query = urllib.parse.urlencode({
        "latitude": city["lat"],
        "longitude": city["lon"],
        **source["ask_for"],
        "timeformat": "unixtime",  # seconds since 1970 in UTC: no time zone confusion
    }, safe=",/")
    return f"{source['url']}?{query}"


def fetch(source_name, city):
    """Return the API's JSON as a dict, or raise FetchError.

    Only temporary problems (timeouts, dropped connections, 5xx) are retried.
    A 4xx means the request itself was refused, so repeating it cannot help.
    """
    request = urllib.request.Request(
        build_url(source_name, city), headers={"User-Agent": "world-monitor"}
    )
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            message = f"HTTP {error.code}: {_reason(error)}"
            if error.code == 429:
                raise RateLimited(message) from error
            if error.code < 500:
                raise FetchError(message) from error
        except ValueError:
            message = "response was not valid JSON"
        except OSError as error:  # timeouts, DNS failures and dropped connections
            message = f"network error: {error}"

        if attempt < MAX_ATTEMPTS:
            time.sleep(attempt)  # wait 1s, then 2s
    raise FetchError(f"{message} (after {MAX_ATTEMPTS} attempts)")


def _reason(error):
    """Open-Meteo explains errors as {"error": true, "reason": "..."}."""
    try:
        return json.load(error)["reason"]
    except (ValueError, KeyError, TypeError, OSError):
        return error.reason
