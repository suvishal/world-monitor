"""The list of every town in India."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from collector.towns import make_list, plain

STATES = {"16": "Maharashtra"}
PUNE = {"id": "pune", "name": "Pune", "also": [], "lat": 18.52, "lon": 73.86}


def town(number, name, lat, population, also=()):
    return {"geonameid": number, "name": name, "latitude": lat, "longitude": 74.0, "admin1code": "16",
            "population": population, "alternatenames": list(also)}


def test_plain_names():
    assert plain("Pūnch") == "Punch"
    assert plain("Kalimpong, Крукети") == "Kalimpong"


def test_biggest_first_and_without_our_own_cities():
    towns = [town(1, "Bārāmati", 18.1517, 51000), town(2, "Satara", 17.7, 120000), town(3, "Poona", 18.52, 3000000, ["Pune"])]
    places = [{"name": "Bārāmati", "lat": "18.1517", "lng": "74.0", "admin1": "16", "admin2": "521"}]
    result = make_list(towns, places, STATES, {"16.521": "Pune District"}, [PUNE])
    assert result["towns"] == [[2, "Satara", 0, 0, 17.7, 74.0], [1, "Baramati", 0, 1, 18.1517, 74.0]]
    assert result["districts"] == ["", "Pune"]


def test_the_published_list_covers_the_country():
    data = json.loads((Path(__file__).parent.parent / "site" / "data" / "towns.json").read_text())
    assert len(data["states"]) == 36
    assert len(data["towns"]) > 6500 and len({row[0] for row in data["towns"]}) == len(data["towns"])
    assert all(6 < lat < 38 and 68 < lon < 98 for *_, lat, lon in data["towns"])


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_finding_towns_by_state_and_first_letters():
    source = (Path(__file__).parent.parent / "site" / "towns.js").read_text()
    towns = [{"name": "Satara", "area": "Maharashtra"}, {"name": "Satna", "area": "Madhya Pradesh"}, {"name": "Karad", "area": "Maharashtra"}]
    script = f"""{source};const names = (area, words) => findTowns({json.dumps(towns)}, area, words).map((town) => town.name);
        console.log(JSON.stringify([names("", " sat"), names("Maharashtra", ""), names("Maharashtra", "SAT"), names("Goa", "")]))"""
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True, timeout=30)
    assert json.loads(result.stdout) == [["Satara", "Satna"], ["Satara", "Karad"], ["Satara"], []]
