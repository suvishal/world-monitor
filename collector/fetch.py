"""Talks to Open-Meteo. Knows about HTTP, and nothing about cities or files."""

import json
import time
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT_SECONDS = 6
MAX_ATTEMPTS = 3  # the first try plus two retries

# "air" and "heat" are the two kinds of reading. Each comes from its own API.
SOURCES = {
    "air": {
        "url": "https://air-quality-api.open-meteo.com/v1/air-quality",
        "current": "pm2_5,pm10,us_aqi",
    },
    "heat": {
        "url": "https://api.open-meteo.com/v1/forecast",
        "current": "temperature_2m,apparent_temperature",
    },
}


class FetchError(Exception):
    """This request failed. The next city may still work."""


class RateLimited(FetchError):
    """The API is refusing us altogether, so asking for more cities is pointless."""


def build_url(kind, city):
    source = SOURCES[kind]
    query = urllib.parse.urlencode({
        "latitude": city["lat"],
        "longitude": city["lon"],
        "current": source["current"],
        "timeformat": "unixtime",  # seconds since 1970 in UTC: no time zone confusion
    }, safe=",")
    return f"{source['url']}?{query}"


def fetch(kind, city):
    """Return the API's JSON as a dict, or raise FetchError.

    Only temporary problems (timeouts, dropped connections, 5xx) are retried.
    A 4xx means the request itself was refused, so repeating it cannot help.
    """
    request = urllib.request.Request(
        build_url(kind, city), headers={"User-Agent": "world-monitor"}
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
