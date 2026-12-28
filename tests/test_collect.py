"""Whole runs: partial failure, stale data and duplicates."""

import copy
import json
from datetime import timedelta

import pytest

from collector.fetch import FetchError, RateLimited
from collector.main import CITIES_FILE, collect

CITIES = [
    {"id": "hyderabad", "name": "Hyderabad", "lat": 17.385, "lon": 78.4867},
    {"id": "visakhapatnam", "name": "Visakhapatnam", "lat": 17.6868, "lon": 83.2185},
]


@pytest.fixture
def good_fetch(samples):
    return lambda kind, city: copy.deepcopy(samples[kind])


def latest(data_dir):
    cities = json.loads((data_dir / "latest.json").read_text())["cities"]
    return {city["id"]: city for city in cities}


def history(data_dir):
    return json.loads((data_dir / "history" / "2026-12-28.json").read_text())


def test_successful_run(tmp_path, now, good_fetch):
    status = collect(CITIES, tmp_path, now, good_fetch)
    assert status["overall"] == "ok"
    assert len(history(tmp_path)) == 4  # 2 cities x 2 kinds
    assert latest(tmp_path)["hyderabad"]["air"]["stale"] is False


def test_one_failed_city_does_not_stop_the_rest(tmp_path, now, good_fetch):
    def fetch(kind, city):
        if city["id"] == "hyderabad" and kind == "air":
            raise FetchError("timed out")
        return good_fetch(kind, city)

    status = collect(CITIES, tmp_path, now, fetch)
    cities = latest(tmp_path)
    assert status["overall"] == "degraded"
    assert status["sources"]["air"]["errors"] == {"hyderabad": "timed out"}
    assert cities["hyderabad"]["air"]["values"] is None  # nothing invented
    assert cities["hyderabad"]["air"]["stale"] is True
    assert cities["hyderabad"]["heat"]["stale"] is False
    assert cities["visakhapatnam"]["air"]["stale"] is False


def test_invalid_response_counts_as_a_failure(tmp_path, now, good_fetch, samples):
    samples["air"]["current"]["us_aqi"] = None
    status = collect(CITIES, tmp_path, now, good_fetch)
    assert status["sources"]["air"]["failed"] == 2
    assert status["sources"]["heat"]["failed"] == 0


def test_total_failure_keeps_old_values_but_marks_them_stale(tmp_path, now, good_fetch):
    collect(CITIES, tmp_path, now, good_fetch)
    before = latest(tmp_path)["hyderabad"]["air"]

    status = collect(CITIES, tmp_path, now + timedelta(hours=1), good_fetch,
                     simulate_failure="all")
    after = latest(tmp_path)["hyderabad"]["air"]
    assert status["overall"] == "down"
    assert status["sources"]["air"]["last_success_at"] == "2026-12-28T14:50:00Z"
    assert after["stale"] is True and after["stale_reason"] == "simulated failure"
    assert after["values"] == before["values"]
    assert after["source_time"] == before["source_time"]
    assert len(history(tmp_path)) == 4  # a failure adds no readings

    status = collect(CITIES, tmp_path, now, good_fetch)
    assert status["overall"] == "ok"  # and it recovers


def test_old_source_data_is_marked_stale(tmp_path, now, good_fetch):
    status = collect(CITIES, tmp_path, now + timedelta(hours=4), good_fetch)
    assert status["overall"] == "degraded"
    assert latest(tmp_path)["hyderabad"]["air"]["stale"] is True


def test_running_twice_creates_no_duplicates(tmp_path, now, good_fetch):
    collect(CITIES, tmp_path, now, good_fetch)
    first = history(tmp_path)
    collect(CITIES, tmp_path, now + timedelta(minutes=5), good_fetch)
    assert history(tmp_path) == first
    assert latest(tmp_path)["hyderabad"]["air"]["collected_at"] == "2026-12-28T14:50:00Z"


def test_rate_limit_stops_asking_that_source_only(tmp_path, now, good_fetch):
    calls = []

    def fetch(kind, city):
        calls.append(kind)
        if kind == "heat":
            raise RateLimited("HTTP 429")
        return good_fetch(kind, city)

    status = collect(CITIES, tmp_path, now, fetch)
    assert calls == ["air", "air", "heat"]
    assert status["sources"]["heat"]["failed"] == 2
    assert status["sources"]["air"]["failed"] == 0


def test_damaged_history_is_not_overwritten(tmp_path, now, good_fetch):
    path = tmp_path / "history" / "2026-12-28.json"
    path.parent.mkdir()
    path.write_text("{ broken")
    with pytest.raises(ValueError):
        collect(CITIES, tmp_path, now, good_fetch)
    assert path.read_text() == "{ broken"


def test_city_list():
    cities = json.loads(CITIES_FILE.read_text())
    ids = {city["id"] for city in cities}
    assert len(cities) == len(ids) == 20
    assert {"hyderabad", "visakhapatnam"} <= ids
    assert all(6 < c["lat"] < 37 and 68 < c["lon"] < 98 for c in cities)
