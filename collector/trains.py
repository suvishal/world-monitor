"""Turns the all-India train timetable into small files for the map. Run by hand: python -m collector.trains

The timetable is a community copy of the railways' public one, in GTFS form (a zip of CSV files). It changes
a few times a year, so we run this when a new copy appears, not every hour.

  site/data/trains/cities/<city>.json  trains that call at a city: loaded when a visitor asks for trains
  site/data/trains/runs/<12>.json      every stop of the trains whose number starts with 12: loaded for one train
"""

import csv
import io
import math
import shutil
import urllib.request
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from collector.storage import CITIES_FILE, DATA_DIR, read_json, write_json

URL = "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/india/indian-railways.zip"
STATION_KM = 15       # a station this close to the centre serves the city
BETTER_NAMES = {"CSMT": "Mumbai CSMT", "LTT": "Mumbai Lokmanya Tilak"}  # the timetable has "C SHIVAJI MAH T"
DAY = 24 * 60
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


def days_later(days, count):
    """Days are bits: Monday 1, Tuesday 2 ... Sunday 64. A Sunday train reaches a later city on Monday."""
    for _ in range(count % 7):
        days = (days << 1 | days >> 6) & 127
    return days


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


def city_board(city, stations, trains):
    """One row for each train: number, name, first and last station, arrival, departure, days, dates, station here."""
    near = {code for code, (_, lon, lat) in stations.items() if distance_km(city, {"lon": lon, "lat": lat}) <= STATION_KM}
    rows = []
    for number, train in trains.items():
        calls = train["calls"]
        here = [i for i, call in enumerate(calls) if call[0] in near]
        if not here or len(here) == len(calls):  # does not call here, or never leaves the city
            continue
        # A train may stop several times in one city. Show its main stop: the first, the last or the longest.
        ends = [i for i in here if i in (0, len(calls) - 1)]
        main = ends[0] if ends else max(here, key=lambda i: calls[i][2] - calls[i][1])
        code, arrive, leave = calls[main]
        starts, finishes = main == 0, main == len(calls) - 1
        day = (leave if starts else arrive) // DAY
        rows.append([number, train["name"], stations[calls[0][0]][0], stations[calls[-1][0]][0],
                     None if starts else arrive % DAY, None if finishes else leave % DAY,
                     days_later(train["days"], day), train["from_date"], train["to_date"], stations[code][0]])
    return sorted(rows, key=lambda row: row[5] if row[4] is None else row[4])


def write_files(folder, cities, stations, trains):
    shutil.rmtree(folder, ignore_errors=True)  # so that no withdrawn train is left behind
    for city in cities:
        write_json(folder / "cities" / f"{city['id']}.json", city_board(city, stations, trains))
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
    write_files(DATA_DIR / "trains", read_json(CITIES_FILE, []), stations, trains)
    print(f"{len(trains)} trains")


if __name__ == "__main__":
    main()
