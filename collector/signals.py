"""Finds radio equipment that people have openly put on a map. Run with: python -m collector.signals

Four kinds, refreshed once a week because they change slowly:
  masts  mobile and other telecom masts, from OpenStreetMap
  wifi   public places that offer Wi-Fi, from OpenStreetMap
  lora   LoRaWAN gateways whose owners share their location, from Packet Broker
  cells  mobile cells that volunteers' phones have seen, from OpenCelliD (needs a free key)

We only list equipment and public places. We never scan, and never list home networks or devices.
"""

import csv
import gzip
import io
import json
import os
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from collector.readings import from_text, to_text
from collector.storage import DATA_DIR, ROOT, read_json, write_json

OVERPASS = "https://overpass-api.de/api/interpreter"
GATEWAYS = "https://mapper.packetbroker.net/api/v2/gateways"
CELLS = "https://opencellid.org/ocid/downloads?token={}&type=mcc&file={}.csv.gz"
INDIA_CODES = (404, 405)  # the country codes at the start of every Indian SIM's number
GENERATIONS = {"GSM": 2, "CDMA": 2, "UMTS": 3, "LTE": 4, "NR": 5}
TIMEOUT_SECONDS = 100
KEEP_FOR = timedelta(days=7)
TRY_AGAIN_AFTER = timedelta(hours=12)  # after a failure; OpenCelliD allows each file twice a day
SEEN_WITHIN = timedelta(days=30)      # a gateway silent for longer is probably gone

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


def download_cells(key, code):
    """Return one country code's file as text. No message here may contain the key: it is part of the address."""
    request = urllib.request.Request(CELLS.format(key, code), headers={"User-Agent": "world-monitor"})
    with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        content = response.read()
    if not content.startswith(b"\x1f\x8b"):  # how every gzip file starts; a refusal is plain text
        raise ValueError(f"OpenCelliD refused file {code}: wrong key, or downloaded twice today already")
    return io.TextIOWrapper(gzip.open(io.BytesIO(content)), encoding="utf-8")


def find_cells(key, outline, download=download_cells):
    """Count cells in squares of about 2 km. Positions are estimates, so exact dots would mislead.

    Each entry is [longitude, latitude, number of cells, newest generation seen].
    """
    squares = {}
    for code in INDIA_CODES:
        for row in csv.reader(download(key, code)):
            if row[0] == "radio":  # a header, if there is one
                continue
            square = round(float(row[6]) * 50), round(float(row[7]) * 50)
            count, newest = squares.get(square, (0, 0))
            squares[square] = count + 1, max(newest, GENERATIONS.get(row[0], 0))
    return [[x / 50, y / 50, count, newest] for (x, y), (count, newest) in sorted(squares.items())
            if is_inside(x / 50, y / 50, outline)]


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
            index[kind] = {"count": sum(p[2] for p in points) if kind in ("lora", "cells") else len(points),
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
        finders["cells"] = lambda: find_cells(key, outline)
    collect(DATA_DIR, now, finders)


if __name__ == "__main__":
    main()
