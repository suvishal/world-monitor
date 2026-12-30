"""Whole runs: partial failure, stale data and duplicates."""

import copy
import json
from datetime import timedelta

import pytest

from collector.fetch import SOURCES, FetchError, RateLimited
from collector.main import GIVE_UP_AFTER, collect, is_fresh
from collector.readings import to_text
from collector.storage import CITIES_FILE


def city(city_id):
    return {"id": city_id, "name": city_id.title(), "state": "Test", "tier": 1,
            "lat": 17.385, "lon": 78.4867, "also": []}


CITIES = [city("hyderabad"), city("visakhapatnam")]


@pytest.fixture
def good_fetch(samples):
    return lambda source, city: copy.deepcopy(samples[source])


def latest(data_dir):
    cities = json.loads((data_dir / "latest.json").read_text())["cities"]
    return {city["id"]: city for city in cities}


def history(data_dir, city_id="hyderabad"):
    return json.loads((data_dir / "history" / f"{city_id}.json").read_text())


def test_successful_run(tmp_path, now, good_fetch):
    status = collect(CITIES, tmp_path, now, good_fetch)
    assert status["overall"] == "ok"
    for kind in ("air", "heat", "water"):
        assert latest(tmp_path)["hyderabad"][kind]["stale"] is False
        assert len(history(tmp_path)[kind]) == 1


def test_one_failed_city_does_not_stop_the_rest(tmp_path, now, good_fetch):
    def fetch(source, city):
        if city["id"] == "hyderabad" and source == "air_quality":
            raise FetchError("timed out")
        return good_fetch(source, city)

    status = collect(CITIES, tmp_path, now, fetch)
    cities = latest(tmp_path)
    assert status["overall"] == "degraded"
    assert status["kinds"]["air"]["errors"] == {"hyderabad": "timed out"}
    assert cities["hyderabad"]["air"]["values"] is None  # nothing invented
    assert cities["hyderabad"]["air"]["stale"] is True
    assert cities["hyderabad"]["heat"]["stale"] is False
    assert cities["visakhapatnam"]["air"]["stale"] is False


def test_bad_rainfall_does_not_spoil_heat_from_the_same_answer(tmp_path, now, good_fetch, samples):
    samples["weather"]["daily"] = None
    status = collect(CITIES, tmp_path, now, good_fetch)
    assert status["kinds"]["water"]["failed"] == 2
    assert status["kinds"]["heat"]["failed"] == 0


def test_total_failure_keeps_old_values_but_marks_them_stale(tmp_path, now, good_fetch):
    collect(CITIES, tmp_path, now, good_fetch)
    before, history_before = latest(tmp_path)["hyderabad"]["air"], history(tmp_path)

    status = collect(CITIES, tmp_path, now + timedelta(hours=1), good_fetch,
                     simulate_failure="all")
    after = latest(tmp_path)["hyderabad"]["air"]
    assert status["overall"] == "down"
    assert status["kinds"]["air"]["last_success_at"] == "2026-12-28T17:40:00Z"
    assert after["stale"] is True and after["stale_reason"] == "simulated failure"
    assert after["values"] == before["values"]
    assert after["source_time"] == before["source_time"]
    assert history(tmp_path) == history_before  # a failure adds no readings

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
    assert latest(tmp_path)["hyderabad"]["air"]["collected_at"] == "2026-12-28T17:40:00Z"


def test_history_drops_readings_older_than_eight_days(tmp_path, now, good_fetch, samples):
    collect(CITIES, tmp_path, now, good_fetch)
    samples["air_quality"]["current"]["time"] += 9 * 86400
    collect(CITIES, tmp_path, now + timedelta(days=9), good_fetch)
    assert [r["source_time"][:10] for r in history(tmp_path)["air"]] == ["2027-01-06"]


def test_rate_limit_stops_asking_that_source_only(tmp_path, now, good_fetch):
    calls = []

    def fetch(source, city):
        calls.append(source)
        if source == "weather":
            raise RateLimited("HTTP 429")
        return good_fetch(source, city)

    status = collect(CITIES, tmp_path, now, fetch)
    assert calls == ["air_quality", "air_quality", "weather"]
    assert status["kinds"]["heat"]["failed"] == 2
    assert status["kinds"]["air"]["failed"] == 0


def test_gives_up_on_a_source_after_repeated_failures(tmp_path, now):
    calls = []

    def fetch(source, city):
        calls.append(source)
        raise FetchError("timed out")

    cities = [city(f"city-{number}") for number in range(GIVE_UP_AFTER + 3)]
    status = collect(cities, tmp_path, now, fetch)
    assert calls.count("air_quality") == GIVE_UP_AFTER
    assert status["kinds"]["air"]["failed"] == len(cities)


def test_damaged_history_is_not_overwritten(tmp_path, now, good_fetch):
    path = tmp_path / "history" / "hyderabad.json"
    path.parent.mkdir()
    path.write_text("{ broken")
    with pytest.raises(ValueError):
        collect(CITIES, tmp_path, now, good_fetch)
    assert path.read_text() == "{ broken"


def test_city_list():
    cities = json.loads(CITIES_FILE.read_text())
    ids = {city["id"] for city in cities}
    assert len(cities) == len(ids) == 192
    assert sum(city["tier"] == 1 for city in cities) == 8
    assert {"hyderabad", "visakhapatnam"} <= ids
    assert all(6 < c["lat"] < 37 and 68 < c["lon"] < 98 for c in cities)


def test_every_state_and_territory_has_a_place():
    assert len({city["state"] for city in json.loads(CITIES_FILE.read_text())}) == 36


def test_a_day_of_collecting_stays_inside_the_free_limit():
    cities = json.loads(CITIES_FILE.read_text())
    small = sum(city["tier"] == 3 for city in cities)
    rounds = 24 * 60 / 52  # the Clock waits 52 minutes
    assert ((len(cities) - small) * rounds + small * rounds / 2) * len(SOURCES) < 9000  # of 10,000


def test_tier_3_places_rest_every_second_round(tmp_path, now, good_fetch):
    asked = []
    def fetch(source, city):
        asked.append(city["id"])
        return good_fetch(source, city)
    places = [city("hyderabad"), {**city("leh"), "tier": 3}]
    collect(places, tmp_path, now, fetch)
    asked.clear()
    status = collect(places, tmp_path, now + timedelta(minutes=52), fetch)
    assert set(asked) == {"hyderabad"}
    assert latest(tmp_path)["leh"]["air"]["values"]  # still shown
    assert status["overall"] == "ok"
    asked.clear()
    collect(places, tmp_path, now + timedelta(minutes=104), fetch)
    assert set(asked) == {"hyderabad", "leh"}


def test_a_failed_tier_3_place_does_not_rest(tmp_path, now, good_fetch):
    def broken(source, city):
        raise FetchError("timed out")
    places = [{**city("leh"), "tier": 3}]
    collect(places, tmp_path, now, broken)
    status = collect(places, tmp_path, now + timedelta(minutes=52), good_fetch)
    assert status["kinds"]["air"]["succeeded"] == 1


def test_a_recent_complete_round_is_fresh(now):
    assert is_fresh({"overall": "ok", "checked_at": to_text(now - timedelta(minutes=20))}, now)


def test_old_incomplete_or_missing_rounds_are_not_fresh(now):
    assert not is_fresh({"overall": "ok", "checked_at": to_text(now - timedelta(minutes=55))}, now)
    assert not is_fresh({"overall": "degraded", "checked_at": to_text(now)}, now)
    assert not is_fresh({}, now)
