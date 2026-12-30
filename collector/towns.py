"""Builds the list of every town in India for the map. Run by hand: python -m collector.towns

The towns come from GeoNames (CC BY 4.0), the same list that our search uses, so the ids match.
GeoNames itself is a big download. Two packages carry the parts we need:
  geonamescache  ids, positions and populations
  cities.json    the names of states and districts

  site/data/towns.json  loaded when a visitor zooms in, searches, picks a state or shares a location
"""

import io
import json
import tarfile
import unicodedata
import urllib.request
import zipfile

from collector.storage import CITIES_FILE, DATA_DIR, read_json, write_json
from collector.trains import distance_km

TOWNS_URL = ("https://files.pythonhosted.org/packages/48/c2/52f1b29de8839b4b55cd2641dfd722a6a94953d74fa82514e26084a92318/"
             "geonamescache-3.0.2-py3-none-any.whl")
AREAS_URL = "https://registry.npmjs.org/cities.json/-/cities.json-1.1.67.tgz"
SAME_PLACE_KM = 15   # a town this close with the same name is one of our own cities


def plain(name):
    """'Pūnch' becomes 'Punch', and 'Kalimpong, Крукети' becomes 'Kalimpong'."""
    letters = unicodedata.normalize("NFD", name.split(",")[0])
    return "".join(char for char in letters if not unicodedata.combining(char)).strip()


def is_ours(town, cities):
    """Our own cities are drawn from latest.json, so they must not appear twice."""
    names = {plain(town["name"]), *town["alternatenames"]}
    here = {"lat": town["latitude"], "lon": town["longitude"]}
    return any(names & {city["name"], *city["also"]} and distance_km(city, here) < SAME_PLACE_KM for city in cities)


def make_list(towns, places, states, districts, cities):
    """Return {"states", "districts", "towns"}. A town is [id, name, state, district, lat, lon], biggest first.

    States and districts are stored once and pointed at by number, which halves the file.
    """
    def spot(name, lat, lon):
        return name, round(float(lat), 3), round(float(lon), 3)

    district_codes = {spot(p["name"], p["lat"], p["lng"]): f"{p['admin1']}.{p['admin2']}" for p in places}
    state_names = sorted(states.values())
    district_names, rows = [], []
    for town in sorted(towns, key=lambda town: -town["population"]):
        if town["admin1code"] not in states or is_ours(town, cities):
            continue
        code = district_codes.get(spot(town["name"], town["latitude"], town["longitude"]))
        district = plain(districts.get(code, "")).removesuffix(" District").removesuffix(" Division")
        if district not in district_names:
            district_names.append(district)
        rows.append([town["geonameid"], plain(town["name"]), state_names.index(states[town["admin1code"]]),
                     district_names.index(district), round(town["latitude"], 4), round(town["longitude"], 4)])
    return {"states": state_names, "districts": district_names, "towns": rows}


def download(url):
    with urllib.request.urlopen(url, timeout=120) as response:
        return io.BytesIO(response.read())


def main():
    with zipfile.ZipFile(download(TOWNS_URL)) as archive:
        towns = json.loads(archive.read("geonamescache/data/cities500.json")).values()
    with tarfile.open(fileobj=download(AREAS_URL)) as archive:
        places, states, districts = (
            json.load(archive.extractfile(f"package/{name}.json")) for name in ("cities", "admin1", "admin2"))

    def in_india(areas):
        return {area["code"].removeprefix("IN."): area["name"] for area in areas if area["code"].startswith("IN.")}

    result = make_list([t for t in towns if t["countrycode"] == "IN"], [p for p in places if p["country"] == "IN"],
                       in_india(states), in_india(districts), read_json(CITIES_FILE, []))
    write_json(DATA_DIR / "towns.json", result)
    print(f"{len(result['towns'])} towns, {len(result['districts'])} districts, {len(result['states'])} states and territories")


if __name__ == "__main__":
    main()
