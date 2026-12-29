"""The camera list is edited by hand, so check it for typing mistakes."""

import json
import re

from collector.storage import CITIES_FILE

CAMERAS = json.loads((CITIES_FILE.parent.parent / "site" / "cameras.json").read_text(encoding="utf-8"))


def test_every_camera_belongs_to_a_known_city_or_names_its_area():
    city_ids = {city["id"] for city in json.loads(CITIES_FILE.read_text(encoding="utf-8"))}
    for camera in CAMERAS:
        assert camera["city"] in city_ids if "city" in camera else camera["area"], camera


def test_every_camera_has_a_valid_source():
    for camera in CAMERAS:
        assert camera["place"]
        if "windy" in camera:
            assert re.fullmatch(r"\d+", camera["windy"]) and isinstance(camera["live"], bool), camera
        else:
            assert camera["owner"]
            assert re.fullmatch(r"[\w-]{11}", camera["video"]), camera
            assert re.fullmatch(r"https://www\.youtube\.com/@[\w.-]+", camera["channel"]), camera


def test_no_camera_is_listed_twice():
    sources = [camera.get("windy") or camera["video"] for camera in CAMERAS]
    assert len(sources) == len(set(sources))
