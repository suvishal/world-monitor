"""Parsing, validation and the unusual-reading rules."""

from datetime import timedelta

import pytest

from collector.readings import InvalidReading, find_flags, is_old, parse


def test_parses_air_sample(samples, now):
    reading = parse("air", "hyderabad", samples["air"], now)
    assert reading["values"] == {"pm2_5": 27.0, "pm10": 29.5, "us_aqi": 94}
    assert reading["source_time"] == "2026-12-28T14:00:00Z"
    assert reading["collected_at"] == "2026-12-28T14:50:00Z"


def test_parses_heat_sample(samples, now):
    reading = parse("heat", "hyderabad", samples["heat"], now)
    assert reading["values"] == {"temperature": 24.1, "feels_like": 25.3}
    assert reading["source_time"] == "2026-12-28T14:30:00Z"


@pytest.mark.parametrize("bad", [None, "27", True, -1, 99999, float("nan")])
def test_rejects_bad_values(samples, now, bad):
    samples["air"]["current"]["pm2_5"] = bad
    with pytest.raises(InvalidReading):
        parse("air", "hyderabad", samples["air"], now)


@pytest.mark.parametrize("payload", [None, [], {}, {"current": None}])
def test_rejects_unexpected_shapes(now, payload):
    with pytest.raises(InvalidReading):
        parse("air", "hyderabad", payload, now)


@pytest.mark.parametrize("bad_time", [None, "2026-12-28T14:00", 10**20, 1798466400 + 86400])
def test_rejects_bad_times(samples, now, bad_time):
    samples["air"]["current"]["time"] = bad_time
    with pytest.raises(InvalidReading):
        parse("air", "hyderabad", samples["air"], now)


def test_reading_is_old_after_three_hours(samples, now):
    reading = parse("air", "hyderabad", samples["air"], now)  # source time 14:00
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
