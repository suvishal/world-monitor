"""Signals: what we keep, what we leave out, and what happens when a source fails."""
import gzip
import io
import json
import urllib.request
from datetime import timedelta

import pytest

from collector.readings import to_text
from collector.signals import KEEP_FOR, collect, download_cells, find_cells, find_lora, find_masts, find_wifi, is_inside
from collector.storage import ROOT

INDIA = json.loads((ROOT / "collector" / "india.json").read_text())


def test_the_outline_separates_india_from_its_neighbours():
    for lon, lat in [(77.2, 28.6), (80.27, 13.08), (91.7, 26.1), (74.8, 34.1)]:  # Delhi, Chennai, Guwahati, Srinagar
        assert is_inside(lon, lat, INDIA)
    for lon, lat in [(90.4, 23.8), (85.3, 27.7), (74.3, 31.5), (79.86, 6.93)]:  # Dhaka, Kathmandu, Lahore, Colombo
        assert not is_inside(lon, lat, INDIA)


def test_masts_are_points_or_centres_and_never_repeated():
    answer = {"elements": [{"lat": 19.1, "lon": 72.8}, {"lat": 19.1, "lon": 72.8}, {"center": {"lat": 18.5, "lon": 73.8}}]}
    assert find_masts(lambda *_: answer) == [(72.8, 19.1), (73.8, 18.5)]


def test_wifi_keeps_only_named_public_places():
    def place(lon, **tags):
        return {"lat": 19.0, "lon": lon, "tags": tags}
    answer = {"elements": [
        place(72.1, amenity="fast_food", name="Cafe"), place(72.2, building="house", name="Our home"),
        place(72.3, amenity="cafe"), place(72.5, tourism="apartment", name="Flat"), place(72.6, office="company", name="Firm"), place(72.4, amenity="library", name="Members", access="private")]}
    assert find_wifi(lambda *_: answer) == [[72.1, 19.0, "Cafe", "fast food"]]


def test_lora_is_rounded_counted_and_recent(now):
    def gateway(lat, lon, days):
        return {"location": {"latitude": lat, "longitude": lon}, "updatedAt": (now - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%S.123456Z")}
    gateways = [gateway(18.52041, 73.85674, 1), gateway(18.5212, 73.8571, 2), gateway(18.6, 73.8, 90), gateway(23.8, 90.4, 1), {}]
    assert find_lora(now, INDIA, lambda *_: gateways) == [[73.86, 18.52, 2]]


def cell(radio, lon, lat):
    return f"{radio},404,10,1,2,,{lon},{lat},1000,5,1,1700000000,1790000000,0"


def test_cells_are_counted_in_squares_with_the_newest_generation():
    files = {404: ["radio,mcc,net", cell("GSM", 77.201, 28.601), cell("LTE", 77.199, 28.599), cell("LTE", 90.4, 23.8)],
             405: [cell("NR", 80.28, 13.08)]}
    assert find_cells("key", INDIA, lambda _, code: files[code]) == [[77.2, 28.6, 2, 4], [80.28, 13.08, 1, 5]]


def test_a_cell_file_is_unpacked_and_a_refusal_never_shows_the_key(monkeypatch):
    replies = [gzip.compress(b"LTE,404\n"), b'{"status":"error","message":"INVALID_TOKEN"}']
    monkeypatch.setattr(urllib.request, "urlopen", lambda *_, **__: io.BytesIO(replies.pop(0)))
    assert download_cells("my-key", 404).read() == "LTE,404\n"
    with pytest.raises(ValueError) as problem:
        download_cells("my-key", 404)
    assert "refused" in str(problem.value) and "my-key" not in str(problem.value)


def test_a_cut_short_answer_is_an_error():
    with pytest.raises(ValueError):
        find_masts(lambda *_: {"elements": [], "remark": "runtime error: Query timed out"})


def test_a_failure_keeps_the_last_list_and_waits_before_trying_again(tmp_path, now):
    calls = []

    def broken():
        calls.append(1)
        raise OSError("down")
    collect(tmp_path, now, {"masts": lambda: [(72.8, 19.1)]})
    later = now + KEEP_FOR + timedelta(hours=1)
    index = collect(tmp_path, later, {"masts": broken})
    assert index["masts"]["count"] == 1 and index["masts"]["updated_at"] == to_text(now) and index["masts"]["error"] == "down"
    assert json.loads((tmp_path / "signals" / "masts.json").read_text()) == [[72.8, 19.1]]
    collect(tmp_path, later + timedelta(hours=1), {"masts": broken})
    assert len(calls) == 1
