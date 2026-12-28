"""Parsing, validation and the unusual-reading rules."""

from datetime import timedelta

import pytest

from collector.readings import InvalidReading, find_flags, is_old, parse

AIR_VALUES = {"pm2_5": 24.4, "pm10": 27.9, "us_aqi": 89, "ozone": 70.0, "nitrogen_dioxide": 12.7}


def test_parses_air_sample(samples, now):
    reading = parse("air", "hyderabad", samples["air_quality"], now)
    assert reading["values"] == AIR_VALUES
    assert reading["source_time"] == "2026-12-28T17:00:00Z"
    assert reading["collected_at"] == "2026-12-28T17:40:00Z"


def test_parses_heat_sample(samples, now):
    reading = parse("heat", "hyderabad", samples["weather"], now)
    assert reading["values"] == {
        "temperature": 22.4, "feels_like": 23.6, "humidity": 68, "wind": 6.5}
    assert reading["source_time"] == "2026-12-28T17:30:00Z"


@pytest.mark.parametrize("bad", [None, "27", True, -1, 99999, float("nan")])
def test_rejects_bad_values(samples, now, bad):
    samples["air_quality"]["current"]["pm2_5"] = bad
    with pytest.raises(InvalidReading):
        parse("air", "hyderabad", samples["air_quality"], now)


@pytest.mark.parametrize("payload", [None, [], {}, {"current": None}])
def test_rejects_unexpected_shapes(now, payload):
    with pytest.raises(InvalidReading):
        parse("air", "hyderabad", payload, now)


@pytest.mark.parametrize("bad_time", [None, "2026-12-28T14:00", 10**20, 1798477200 + 86400])
def test_rejects_bad_times(samples, now, bad_time):
    samples["air_quality"]["current"]["time"] = bad_time
    with pytest.raises(InvalidReading):
        parse("air", "hyderabad", samples["air_quality"], now)


def test_reading_is_old_after_three_hours(samples, now):
    reading = parse("air", "hyderabad", samples["air_quality"], now)  # source time 17:00
    assert not is_old(reading, now)
    assert is_old(reading, now + timedelta(hours=3))


def air(pm2_5, us_aqi=100):
    return {"kind": "air", "values": {"pm2_5": pm2_5, "pm10": 50, "us_aqi": us_aqi}}


def heat(feels_like):
    return {"kind": "heat", "values": {"temperature": 35, "feels_like": feels_like}}


def test_flags_high_aqi_and_heat_at_their_limits():
    assert find_flags(air(10, us_aqi=200), []) == []
    assert len(find_flags(air(10, us_aqi=201), [])) == 1
    assert find_flags(heat(40.9), []) == []
    assert len(find_flags(heat(41), [])) == 1


@pytest.mark.parametrize("median, value, history_size, flagged", [
    (40, 80, 48, True),    # double, and 40 above
    (40, 79, 48, False),   # not quite double
    (10, 30, 48, False),   # triple, but only 20 above
    (40, 80, 47, False),   # not enough history yet
])
def test_pm25_spike_rule(median, value, history_size, flagged):
    history = [air(median)] * history_size
    assert bool(find_flags(air(value), history)) is flagged


def test_adds_up_rainfall(samples, now):
    samples["weather"]["daily"]["precipitation_sum"] = [1, 1, 1, 1, 1, 1, 1.5, 20, 0, 70, 5]
    reading = parse("water", "hyderabad", samples["weather"], now)
    assert reading["values"] == {
        "rain_today": 20, "rain_past_7_days": 7.5, "rain_next_3_days": 75, "wettest_next_day": 70}
    assert find_flags(reading, []) == ["Heavy rain forecast (70 mm in one day)"]


@pytest.mark.parametrize("days", [None, [], [0] * 10, [0] * 10 + [None], [0] * 10 + [-1]])
def test_rejects_bad_rainfall(samples, now, days):
    samples["weather"]["daily"]["precipitation_sum"] = days
    with pytest.raises(InvalidReading):
        parse("water", "hyderabad", samples["weather"], now)
