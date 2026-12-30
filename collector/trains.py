"""Turns the all-India train timetable into small files for the map. Run by hand: python -m collector.trains

The timetable is a community copy of the railways' public one, in GTFS form (a zip of CSV files). It changes
a few times a year, so we run this when a new copy appears, not every hour.

  site/data/trains/squares/<18_73>.json  trains that call in one square of the map: loaded when a visitor asks for trains
  site/data/trains/runs/<12>.json        every stop of the trains whose number starts with 12: loaded for one train
"""

import csv
import io
import math
import shutil
import urllib.request
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from collector.storage import DATA_DIR, write_json

URL = "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/india/indian-railways.zip"
BETTER_NAMES = {"CSMT": "Mumbai CSMT", "LTT": "Mumbai Lokmanya Tilak"}  # the timetable has "C SHIVAJI MAH T"
DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def distance_km(a, b):
    """Good enough for a few dozen kilometres."""
    east = (b["lon"] - a["lon"]) * math.cos(math.radians(a["lat"]))
    return 111.32 * math.hypot(b["lat"] - a["lat"], east)


def minutes(clock):
    """'26:55:00' is 02:55 on the second day. Counted from midnight of the day the train starts."""
    hours, mins, _ = clock.split(":")
    return int(hours) * 60 + int(mins)


def tidy(name):
    """'AMB  ANDAURA' becomes 'Amb Andaura'."""
    return " ".join(name.split()).title()


def read_trains(tables, today):
    """Return stations and the passenger trains that still run, with their stops in order."""
    stations = {s["stop_id"]: [BETTER_NAMES.get(s["stop_id"]) or tidy(s["stop_name"]), round(float(s["stop_lon"]), 4), round(float(s["stop_lat"]), 4)]
                for s in tables["stops"]}
    names = {r["route_id"]: (r["route_short_name"], " ".join(r["route_long_name"].split())) for r in tables["routes"]}
    calendar = {c["service_id"]: c for c in tables["calendar"]}
    stops = defaultdict(list)
    for s in tables["stop_times"]:
        stops[s["trip_id"]].append((int(s["stop_sequence"]), s["stop_id"], minutes(s["arrival_time"]), minutes(s["departure_time"])))

    trains = {}
    for trip in tables["trips"]:
        number, name = names[trip["route_id"]]
        service = calendar[trip["service_id"]]
        calls = [[code, arrive, leave] for _, code, arrive, leave in sorted(stops[trip["trip_id"]])]
        is_freight = number.startswith("00") or "CARGO" in name or "PARCEL" in name
        if is_freight or service["end_date"] < today or len(calls) < 2:
            continue
        trains[number] = {
            "name": name, "calls": calls, "days": sum(1 << i for i, day in enumerate(DAYS) if service[day] == "1"),
            "from_date": int(service["start_date"]), "to_date": int(service["end_date"]),
        }
    return stations, trains


def make_squares(stations, trains):
    """Sort the calls into squares of the map, one degree (about 110 km) wide, named after their south-west corner.

    A square holds: stations {code: [name, lon, lat]},
    trains {number: [name, first station, last station, days, from date, to date, number of stops]} and
    calls {station code: [[number, arrives or null, leaves or null], ...]}.
    """
    squares = defaultdict(lambda: {"stations": {}, "trains": {}, "calls": defaultdict(list)})
    for number, train in trains.items():
        calls = train["calls"]
        about = [train["name"], stations[calls[0][0]][0], stations[calls[-1][0]][0],
                 train["days"], train["from_date"], train["to_date"], len(calls)]
        for i, (code, arrive, leave) in enumerate(calls):
            _, lon, lat = stations[code]
            square = squares[f"{math.floor(lat)}_{math.floor(lon)}"]
            square["stations"][code] = stations[code]
            square["trains"][number] = about
            square["calls"][code].append([number, arrive if i else None, leave if i < len(calls) - 1 else None])
    return squares


def write_files(folder, stations, trains):
    shutil.rmtree(folder, ignore_errors=True)  # so that no withdrawn train is left behind
    squares = make_squares(stations, trains)
    write_json(folder / "squares.json", sorted(squares))  # so the page never asks for an empty square
    for name, square in squares.items():
        write_json(folder / "squares" / f"{name}.json", square)
    groups = defaultdict(dict)
    for number, train in trains.items():
        groups[number[:2]][number] = [train["days"], train["from_date"], train["to_date"], train["calls"]]
    for start, group in groups.items():
        codes = sorted({call[0] for _, _, _, calls in group.values() for call in calls})
        write_json(folder / "runs" / f"{start}.json", {"stations": {code: stations[code] for code in codes}, "trains": group})


def main():
    with urllib.request.urlopen(URL, timeout=60) as response:
        archive = zipfile.ZipFile(io.BytesIO(response.read()))
    tables = {}
    for name in ("stops", "routes", "calendar", "trips", "stop_times"):
        with archive.open(f"{name}.txt") as file:
            tables[name] = list(csv.DictReader(io.TextIOWrapper(file, "utf-8-sig")))
    today = datetime.now(timezone(timedelta(hours=5, minutes=30))).strftime("%Y%m%d")
    stations, trains = read_trains(tables, today)
    write_files(DATA_DIR / "trains", stations, trains)
    print(f"{len(trains)} trains")


if __name__ == "__main__":
    main()
