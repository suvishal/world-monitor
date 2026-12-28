"""Headline matching and the news refresh schedule. No test here touches the network."""

import json
from datetime import timedelta

import pytest

from collector.news import KEEP_NATIONAL, NewsError, cities_in, make_article, update_news
from collector.storage import CITIES_FILE

CITIES = json.loads(CITIES_FILE.read_text())


def item(title, url="https://news.example/1", seen="20261228T160000Z"):
    return {"title": title, "url": url, "domain": "news.example", "seendate": seen}


def update(old, now, search):
    return update_news(old, CITIES, now, search=search, pause=lambda seconds: None)


@pytest.mark.parametrize("title, expected", [
    ("Hyderabad air quality worsens", ["hyderabad"]),
    ("Smog in Bangalore and Vizag", ["bengaluru", "visakhapatnam"]),
    ("Navi Mumbai water cut", ["navi-mumbai"]),          # not Mumbai as well
    ("Puneet warns of smog", []),                         # Pune inside another word
    ("Anand Sharma speaks on pollution", []),             # a person, not the city
    ("Floods in Anand district", ["anand"]),
])
def test_finds_cities_in_headlines(title, expected):
    assert cities_in(title, CITIES) == expected


def test_cleans_up_a_headline():
    article = make_article("air", item("Delhi  AQI at 300 , says board"), CITIES)
    assert article["title"] == "Delhi AQI at 300, says board"
    assert article["cities"] == ["delhi"] and article["source"] == "news.example"


@pytest.mark.parametrize("bad", [
    item("Delhi wins the cricket final"),                       # off topic
    item("Delhi AQI rises", url="javascript:alert(1)"),         # unsafe link
    item("Delhi AQI rises", seen="yesterday"),
    {"title": None}, {}, None,
])
def test_drops_unusable_articles(bad):
    assert make_article("air", bad, CITIES) is None


def test_refreshes_every_four_hours(now):
    calls = []

    def search(topic):
        calls.append(topic)
        return []

    news = update({}, now, search)
    assert calls == ["air", "heat", "water"]
    update(news, now + timedelta(hours=3), search)
    assert len(calls) == 3
    update(news, now + timedelta(hours=4), search)
    assert len(calls) == 6


def test_one_failed_topic_does_not_stop_the_others(now):
    calls = []

    def search(topic):
        calls.append(topic)
        if topic == "air":
            raise NewsError("HTTP 429")
        return []

    news = update({}, now, search)
    assert calls == ["air", "heat", "water"]
    assert news["topics"]["air"]["error"] == "HTTP 429"
    assert news["topics"]["heat"]["error"] is None

    calls.clear()
    update(news, now + timedelta(hours=1), search)
    assert calls == ["air"]  # only the failed topic is tried again


def test_failed_search_keeps_old_headlines_and_is_retried_next_hour(now):
    news = update({}, now, lambda topic: [item("Delhi AQI rises")] if topic == "air" else [])

    def broken(topic):
        raise NewsError("HTTP 429")

    later = now + timedelta(hours=4)
    news = update(news, later, broken)
    assert [a["title"] for a in news["articles"]] == ["Delhi AQI rises"]
    assert news["topics"]["air"]["error"] == "HTTP 429"

    calls = []
    update(news, later + timedelta(hours=1), lambda topic: calls.append(topic) or [])
    assert "air" in calls


def test_removes_repeats_and_old_headlines(now):
    found = [item("Delhi AQI rises", url="https://a.example"),
             item("Delhi AQI rises!", url="https://b.example"),
             item("Delhi smog last week", seen="20261215T000000Z")]
    news = update({}, now, lambda topic: found if topic == "air" else [])
    assert len(news["articles"]) == 1


def test_limits_headlines_that_name_no_city(now):
    found = [item(f"India pollution story {number}") for number in range(KEEP_NATIONAL + 5)]
    news = update({}, now, lambda topic: found if topic == "air" else [])
    assert len(news["articles"]) == KEEP_NATIONAL
