"""The way of a train, bus or flight: following lines on the map, and how far along it something is."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")


def run(expression):
    script = "".join((ROOT / "site" / name).read_text() for name in ("paths.js", "routes.js"))
    result = subprocess.run(["node", "-e", f"{script};console.log(JSON.stringify({expression}))"],
                            capture_output=True, text=True, check=True, timeout=30)
    return json.loads(result.stdout)


def way(lines, start, end, limit=10000):
    lines = [{"points": points, "weight": weight} for points, weight in lines]
    return run(f"shortestPath(buildNetwork({json.dumps(lines)}, {json.dumps([start, end])}, {{join: 5, snap: 50}}), 0, 1, {limit})")


def test_the_way_follows_the_line_and_not_the_crow():
    line = [[0, 0], [0, 300], [300, 300]]
    assert way([(line, 1)], [10, 0], [300, 310]) == [[0, 0], [0, 300], [300, 300]]


def test_lines_that_almost_meet_are_joined():
    found = way([([[0, 0], [200, 0]], 1), ([[203, 2], [400, 0]], 1)], [0, 0], [400, 0])
    assert found[0] == [0, 0] and found[-1] == [400, 0]


def test_a_side_line_can_join_in_the_middle_of_another():
    found = way([([[0, 0], [400, 0]], 1), ([[200, 3], [200, 300]], 1)], [0, 0], [200, 300])
    assert [200, 0] in found


def test_a_gap_or_a_long_detour_gives_no_way():
    assert way([([[0, 0], [100, 0]], 1), ([[300, 0], [400, 0]], 1)], [0, 0], [400, 0]) is None
    assert way([([[0, 0], [0, 900], [100, 900], [100, 0]], 1)], [0, 0], [100, 0], limit=500) is None


def test_buses_prefer_the_big_road():
    small, big = [[0, 0], [400, 0]], [[0, 0], [0, 100], [400, 100], [400, 0]]
    assert [0, 100] in way([(small, 3), (big, 1)], [0, 0], [400, 0])


def test_lines_are_cut_at_the_edge_of_their_tile():
    assert run("clipLine([[-100, 50], [100, 50]], 2, 0, 4096)") == [[[8192, 50], [8292, 50]]]
    assert run("clipLine([[-100, 50], [-10, 50]], 2, 0, 4096)") == []


def test_units_and_degrees_agree():
    lon, lat = run("toLonLat(toUnits([73.86, 18.52], 9), 9)")
    assert (round(lon, 6), round(lat, 6)) == (73.86, 18.52)


def test_short_text_gives_the_line_back():
    line = [[73.8567, 18.5204], [72.8777, 19.076], [-0.1276, 51.5072], [-70.0, -33.45]]
    for before, after in zip(line, run(f"decodeLine(encodeLine({json.dumps(line)}))"), strict=True):
        assert after == pytest.approx(before)


def test_cutting_a_line_and_finding_the_place_again():
    line = [[70, 0], [71, 0], [71, 1]]
    before, after = run(f"cutLine({json.dumps(line)}, 111.32 * 1.5)")
    assert before[-1] == after[0] == pytest.approx([71, 0.5], abs=0.001)
    near = run(f"nearestOnLine({json.dumps(line)}, [71.01, 0.5])")
    assert near["km"] == pytest.approx(167, abs=0.5) and near["away"] == pytest.approx(1.11, abs=0.02)
    assert near["heading"] == 0  # north


def test_a_train_can_use_a_track_backwards_and_missing_tracks_stay_straight():
    stations = {"A": ["Alpha", 70, 10], "B": ["Beta", 71, 10], "C": ["Gamma", 72, 10]}
    calls = [["C", 0, 0], ["B", 10, 10], ["A", 20, 20]]
    legs = run(f"trainLegs({json.dumps(calls)}, {json.dumps(stations)}, {{'A B': encodeLine([[70, 10], [70.5, 10.2], [71, 10]])}})")
    assert legs == [[[72, 10], [71, 10]], [[71, 10], [70.5, 10.2], [70, 10]]]


DELHI = {"name": "Delhi", "lat": 28.57, "lon": 77.1}
MUMBAI = {"name": "Mumbai", "lat": 19.09, "lon": 72.87}
GOA = {"name": "Goa", "lat": 15.38, "lon": 73.83}


def leg(airports, **plane):
    found = run(f"findFlightLeg({json.dumps(airports)}, {json.dumps(plane)})")
    return found and (found["from"]["name"], found["to"]["name"])


def test_the_part_of_a_flight_with_a_stop():
    assert leg([DELHI, MUMBAI, GOA], lat=24.0, lon=75.0, track=205) == ("Delhi", "Mumbai")
    assert leg([DELHI, MUMBAI, GOA], lat=17.2, lon=73.4, track=165) == ("Mumbai", "Goa")


def test_near_a_stop_the_climb_decides():
    assert leg([DELHI, MUMBAI, GOA], lat=19.3, lon=73.0, track=200, climb=-900) == ("Delhi", "Mumbai")
    assert leg([DELHI, MUMBAI, GOA], lat=18.9, lon=72.9, track=170, climb=1500) == ("Mumbai", "Goa")


def test_a_listed_route_that_does_not_fit_is_not_shown():
    assert leg([DELHI, MUMBAI], lat=13.0, lon=80.2, track=205) is None   # over Chennai
    assert leg([DELHI, MUMBAI], lat=24.0, lon=75.0, track=25) is None    # flying the other way
    assert leg([], lat=24.0, lon=75.0, track=25) is None


def test_the_way_over_the_globe():
    line = run(f"globeLine({json.dumps(DELHI)}, {{lat: 37.6, lon: -122.4}})")
    assert max(lat for _, lat in line) > 75                              # Delhi to San Francisco passes near the pole
    assert all(abs(a[0] - b[0]) < 180 for a, b in zip(line, line[1:]))   # and never jumps across the map


def test_a_bus_is_on_the_direction_it_is_heading():
    stops = [{"lon": 72.80, "lat": 19}, {"lon": 72.90, "lat": 19}]
    directions = [{"towards": "East", "stops": stops}, {"towards": "West", "stops": stops[::-1]}]
    assert run(f"findDirection({json.dumps(directions)}, {{lon: 72.85, lat: 19.001, bearing: 265}}).towards") == "West"


def test_a_stop_in_the_wrong_place_is_left_out():
    def kept(*lats):
        return run(f"withoutLostStops({json.dumps([{'at': [72.9, lat]} for lat in lats])}).map((stop) => stop.at[1])")
    assert kept(19.0, 19.01, 19.2, 19.015, 19.02) == [19.0, 19.01, 19.015, 19.02]
    assert kept(19.0, 19.3, 19.6) == [19.0, 19.3, 19.6]      # far apart, but on the way


def test_nearly_every_train_follows_real_tracks():
    traced = pairs = 0
    for path in (ROOT / "site" / "data" / "trains" / "runs").glob("*.json"):
        tracks = json.loads((path.parent.parent / "tracks" / path.name).read_text())
        for _, _, _, calls in json.loads(path.read_text())["trains"].values():
            for (a, *_), (b, *_) in zip(calls, calls[1:]):
                pairs += 1
                traced += " ".join(sorted((a, b))) in tracks
    assert traced / pairs > 0.99
