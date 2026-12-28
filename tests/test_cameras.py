"""The camera list is edited by hand, so check it for typing mistakes."""

import json
import re

from collector.storage import CITIES_FILE

CAMERAS = json.loads((CITIES_FILE.parent.parent / "site" / "cameras.json").read_text(encoding="utf-8"))


def test_every_camera_belongs_to_a_known_city():
    city_ids = {city["id"] for city in json.loads(CITIES_FILE.read_text(encoding="utf-8"))}
    assert {camera["city"] for camera in CAMERAS} <= city_ids


def test_every_camera_names_its_owner_and_has_valid_links():
    for camera in CAMERAS:
        assert camera["place"] and camera["owner"]
        assert re.fullmatch(r"[\w-]{11}", camera["video"]), camera
        assert re.fullmatch(r"https://www\.youtube\.com/@[\w.-]+", camera["channel"]), camera


def test_no_camera_is_listed_twice():
    videos = [camera["video"] for camera in CAMERAS]
    assert len(videos) == len(set(videos))
