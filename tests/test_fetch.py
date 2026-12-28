"""Retries and error handling. No test here touches the network."""

import io
import urllib.error

import pytest

from collector import fetch as fetch_module
from collector.fetch import MAX_ATTEMPTS, FetchError, RateLimited, build_url, fetch
from tests.conftest import SAMPLES

CITY = {"id": "hyderabad", "lat": 17.385, "lon": 78.4867}


@pytest.fixture
def fake_api(monkeypatch):
    """Queue up answers for urlopen, and record how often it was called."""
    calls, answers = [], []

    def urlopen(request, timeout):
        calls.append(timeout)
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return io.BytesIO(answer)

    monkeypatch.setattr(fetch_module.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(fetch_module.time, "sleep", lambda seconds: None)
    return calls, answers


def http_error(code, body=b"{}"):
    return urllib.error.HTTPError("https://example.test", code, "error", {}, io.BytesIO(body))


def test_url_asks_for_the_right_place_and_fields():
    url = build_url("air_quality", CITY)
    assert "latitude=17.385" in url and "longitude=78.4867" in url
    assert "current=pm2_5,pm10,us_aqi,ozone,nitrogen_dioxide" in url


def test_retries_temporary_failures_then_succeeds(fake_api):
    calls, answers = fake_api
    answers += [TimeoutError("slow"), http_error(503), b'{"current": {}}']
    assert fetch("air_quality", CITY) == {"current": {}}
    assert len(calls) == 3
    assert all(timeout is not None for timeout in calls)


def test_gives_up_after_the_last_attempt(fake_api):
    calls, answers = fake_api
    answers += [b"<html>not json</html>"] * MAX_ATTEMPTS
    with pytest.raises(FetchError, match="not valid JSON"):
        fetch("air_quality", CITY)
    assert len(calls) == MAX_ATTEMPTS


def test_bad_request_is_not_retried(fake_api):
    calls, answers = fake_api
    answers.append(http_error(400, b'{"error": true, "reason": "bad latitude"}'))
    with pytest.raises(FetchError, match="bad latitude"):
        fetch("air_quality", CITY)
    assert len(calls) == 1


def test_rate_limit_is_reported_and_not_retried(fake_api):
    calls, answers = fake_api
    answers.append(http_error(429, (SAMPLES / "rate_limited.json").read_bytes()))
    with pytest.raises(RateLimited, match="Daily API request limit exceeded"):
        fetch("weather", CITY)
    assert len(calls) == 1
