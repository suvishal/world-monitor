"""Finds radio equipment that people have openly put on a map. Run with: python -m collector.signals

Four kinds, refreshed once a week because they change slowly:
  masts  mobile and other telecom masts, from OpenStreetMap
  wifi   public places that offer Wi-Fi, from OpenStreetMap
  lora   LoRaWAN gateways whose owners share their location, from Packet Broker
  cells  how many mobile cells volunteers' phones have recorded at each city's centre, from OpenCelliD (needs a free key)

We only list equipment and public places. We never scan, and never list home networks or devices.
"""

import json
import math
import os
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from collector.readings import from_text, to_text
from collector.storage import CITIES_FILE, DATA_DIR, ROOT, read_json, write_json

OVERPASS = "https://overpass-api.de/api/interpreter"
GATEWAYS = "https://mapper.packetbroker.net/api/v2/gateways"
CELL_COUNT = "https://opencellid.org/cell/getInAreaSize"  # 1,000 free questions a day; we ask 124 a week
TIMEOUT_SECONDS = 100
KEEP_FOR = timedelta(days=7)
TRY_AGAIN_AFTER = timedelta(hours=12)  # after a failure; more often could use up OpenCelliD's daily limit
SEEN_WITHIN = timedelta(days=30)      # a gateway silent for longer is probably gone

COUNT_AT = {"lora": 2, "cells": 3}   # where an entry holds a number of things

ASK = '[out:json][timeout:90];area["ISO3166-1"="IN"][admin_level=2]->.india;({});out center tags qt;'
MASTS = ('nwr["man_made"~"^(mast|tower)$"]["tower:type"="communication"](area.india);'
         'nwr["man_made"="communications_tower"](area.india);'
         'nwr["communication:mobile_phone"="yes"](area.india);')
WIFI = 'nwr["internet_access"="wlan"](area.india);'
PUBLIC_TAGS = ("amenity", "tourism", "shop", "railway", "aeroway", "public_transport", "leisure", "healthcare")
NOT_PUBLIC = {"apartment"}  # could be someone's home


def download(url, form=None):
    data = urllib.parse.urlencode(form).encode() if form else None
    request = urllib.request.Request(url, data=data, headers={"User-Agent": "world-monitor"})
    with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        return json.load(response)


def positions(answer):
    """Yield (longitude, latitude, tags) for everything in an Overpass answer."""
    if "remark" in answer:  # how Overpass reports that it ran out of time or memory
        raise ValueError(f"OpenStreetMap search was cut short: {answer['remark']}")
    for item in answer["elements"]:
        place = item.get("center", item)  # buildings have a centre; points are their own
        if "lat" in place and "lon" in place:
            yield round(place["lon"], 5), round(place["lat"], 5), item.get("tags", {})


def find_masts(download=download):
    return sorted({(lon, lat) for lon, lat, _ in positions(download(OVERPASS, {"data": ASK.format(MASTS)}))})


def find_wifi(download=download):
    """Only named public places: a home or an unnamed building is left out."""
    found = {}
    for lon, lat, tags in positions(download(OVERPASS, {"data": ASK.format(WIFI)})):
        kind = next((tags[tag] for tag in PUBLIC_TAGS if tag in tags), None)
        if kind and kind not in NOT_PUBLIC and tags.get("name") and tags.get("access") != "private":
            found[lon, lat] = [lon, lat, tags.get("name:en") or tags["name"], "place" if kind in ("fixme", "yes") else kind.replace("_", " ")]
    return [found[key] for key in sorted(found)]


def find_lora(now, outline, download=download):
    """Gateways seen lately, rounded to about 1 km because some stand in people's homes."""
    counts = {}
    for gateway in download(GATEWAYS):
        place = gateway.get("location") or {}
        lon, lat = place.get("longitude"), place.get("latitude")
        if lon is None or lat is None or not gateway.get("updatedAt") or not is_inside(lon, lat, outline):
            continue
        if now - from_text(gateway["updatedAt"][:19] + "+00:00") > SEEN_WITHIN:
            continue
        spot = round(lon, 2), round(lat, 2)
        counts[spot] = counts.get(spot, 0) + 1
    return [[lon, lat, count] for (lon, lat), count in sorted(counts.items())]


def cell_square(city):
    """The largest square OpenCelliD accepts, about 2 km wide, around the city's centre."""
    up = 0.98 / 111.32  # km to degrees
    across = up / math.cos(math.radians(city["lat"]))
    lat, lon = city["lat"], city["lon"]
    return f"{lat - up:.5f},{lon - across:.5f},{lat + up:.5f},{lon + across:.5f}"


def count_cells(key, city, download=download):
    """Ask for one count. No message here may contain the key: it is part of the address."""
    question = {"key": key, "BBOX": cell_square(city), "format": "json"}
    for attempt in (1, 2):
        try:
            answer = download(f"{CELL_COUNT}?{urllib.parse.urlencode(question)}")
            break
        except OSError:
            if attempt == 2:
                raise
    if "count" not in answer:
        raise ValueError(f"OpenCelliD said: {answer.get('error')}")
    return int(answer["count"])


def find_cells(key, cities, count=count_cells):
    """Count the cells recorded at each city's centre: [longitude, latitude, city, count].

    We do not split them into 4G and 5G. OpenCelliD documents a "radio" filter for that, but on
    29 December 2026 it was ignored: every city got the same number with and without it.
    """
    def ask(city):
        return [city["lon"], city["lat"], city["name"], count(key, city)]
    with ThreadPoolExecutor(4) as workers:
        return list(workers.map(ask, cities))


def is_inside(lon, lat, outline):
    """Draw a line east from the point: inside a shape, it crosses the edge an odd number of times."""
    for ring in outline:
        inside = False
        for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
            if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
                inside = not inside
        if inside:
            return True
    return False


def collect(data_dir, now, finders):
    """Refresh what is due. A failure keeps the last list and is written down."""
    index_file = data_dir / "signals" / "index.json"
    index = read_json(index_file, {})
    for kind, find in finders.items():
        old = index.get(kind, {})
        updated, tried = old.get("updated_at"), old.get("tried_at")
        if updated and now - from_text(updated) < KEEP_FOR:
            continue
        if old.get("error") and tried and now - from_text(tried) < TRY_AGAIN_AFTER:
            continue
        try:
            points = find()
            if not points:
                raise ValueError("the answer was empty")
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as problem:
            index[kind] = {"count": 0, "updated_at": None, **old, "tried_at": to_text(now), "error": str(problem)[:200]}
        else:
            write_json(data_dir / "signals" / f"{kind}.json", points)
            index[kind] = {"count": sum(p[COUNT_AT[kind]] for p in points) if kind in COUNT_AT else len(points),
                           "updated_at": to_text(now), "tried_at": to_text(now), "error": None}
        print(kind, index[kind])
    write_json(index_file, index)
    return index


def main():
    now = datetime.now(timezone.utc)
    outline = read_json(ROOT / "collector" / "india.json", [])
    finders = {"masts": find_masts, "wifi": find_wifi, "lora": lambda: find_lora(now, outline)}
    key = os.environ.get("OPENCELLID_KEY", "").strip()
    if key:
        finders["cells"] = lambda: find_cells(key, read_json(CITIES_FILE, []))
    collect(DATA_DIR, now, finders)


if __name__ == "__main__":
    main()
