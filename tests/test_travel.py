"""Trains, buses and flights: the sums behind the board and the moving dots."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

SITE = Path(__file__).parent.parent / "site"
WEDNESDAY_0030 = 1798570800000 + 0  # 30 December 2026, 00:30 in India
EVERY_DAY = 127

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")


def run(expression):
    script = (SITE / "travel.js").read_text() + f";console.log(JSON.stringify({expression}))"
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True, timeout=30)
    return json.loads(result.stdout)


def train(number, arrives, leaves, days=EVERY_DAY, start=20260101, end=20271231):
    return [number, "EXP", "Here", "There", arrives, leaves, days, start, end, "Main"]


def next_trains(board, way="out"):
    return [(t["number"], t["wait"]) for t in run(f"nextTrains({json.dumps(board)}, '{way}', {WEDNESDAY_0030})")]


def test_the_clock_in_india():
    now = run(f"indiaNow({WEDNESDAY_0030})")
    assert now == {"minutes": 30, "weekday": 2, "date": 20261230}


def test_trains_are_sorted_by_how_soon_they_come():
    board = [train("1", 15, 20), train("2", 600, 610), train("3", 35, 40)]
    assert next_trains(board) == [("3", 10), ("2", 580), ("1", 1430)]


def test_only_trains_that_run_on_that_day():
    wednesday, thursday = 4, 8
    assert next_trains([train("1", 60, 60, days=thursday)]) == []
    assert next_trains([train("2", 10, 10, days=thursday)]) == [("2", 1420)]  # after midnight it is Thursday
    assert next_trains([train("3", 60, 60, days=wednesday)]) == [("3", 30)]


def test_first_and_last_stops_and_ended_trains_are_left_out():
    assert next_trains([train("1", None, 60)], "in") == []
    assert next_trains([train("2", 60, None)]) == []
    assert next_trains([train("3", 60, 60, end=20261229)]) == []


STATIONS = {"A": ["Alpha", 70, 10], "B": ["Beta", 72, 20], "C": ["Gamma", 74, 20]}


def on_the_way(calls, days=EVERY_DAY):
    way = {"stopKm": [0, 100, 300]}
    return run(f"trainsOnTheWay({json.dumps([days, 20260101, 20271231, calls])}, {json.dumps(STATIONS)}, {WEDNESDAY_0030}, {json.dumps(way)})")


def test_a_train_is_placed_between_two_stations():
    assert on_the_way([["A", 0, 0], ["B", 60, 70], ["C", 100, 100]]) == [
        {"next": 1, "km": 50, "words": "between Alpha and Beta, due there at 01:00"}]


def test_a_train_waiting_at_a_station():
    assert on_the_way([["A", 0, 0], ["B", 25, 35], ["C", 100, 100]]) == [{"next": 1, "km": 100, "words": "at Beta"}]


def test_yesterdays_train_is_still_on_the_way():
    calls = [["A", 1380, 1380], ["B", 1500, 1500]]  # leaves 23:00, arrives 01:00
    tuesday, wednesday = 2, 4
    assert len(on_the_way(calls, tuesday)) == 1
    assert on_the_way(calls, wednesday) == []


def plane(**changes):
    return {"flight": "IGO123 ", "lat": 19.1, "lon": 72.9, "alt_baro": 5000, "baro_rate": -800, "gs": 200, "seen_pos": 1, **changes}


def flights(*planes):
    return run(f"readFlights({json.dumps({'ac': planes})}, {{}}, () => 20)")


def test_flights_are_judged_by_height_and_climb():
    planes = [plane(), plane(baro_rate=900), plane(alt_baro=36000, baro_rate=0), plane(alt_baro="ground", baro_rate=None)]
    assert [f["status"] for f in flights(*planes)] == ["Arriving", "Leaving", "Passing over", "On the ground"]
    assert flights(plane())[0]["airline"] == "IndiGo"


def test_private_and_silent_aircraft_are_left_out():
    assert flights(plane(flight="VTABC"), plane(flight=""), plane(seen_pos=300), plane(lat=None)) == []


def test_parked_buses_are_left_out():
    answers = [{"buses": [{"bus": "1", "fix_age_s": 20}, {"bus": "2", "fix_age_s": 5000}]}, {}]
    assert [bus["bus"] for bus in run(f"readBuses({json.dumps(answers)})")] == ["1"]


def test_route_names_with_and_without_a_suffix():
    assert run('[isSameRoute("341", "341 AS"), isSameRoute("34", "341 AS"), isSameRoute("KIA-8", "kia-8")]') == [True, False, True]
