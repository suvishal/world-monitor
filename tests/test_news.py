"""Matching headlines to cities, and what happens when downloads fail. No network."""

import json
from datetime import timedelta

import pytest

from collector.news import (KEEP_FOR, KEEP_PER_CITY, LOOK_BACK, NewsError, cities_in, clean_title,
                            file_times, main_city, make_article, tidy, update_news)
from collector.readings import from_text, to_text
from collector.storage import CITIES_FILE

CITIES = json.loads(CITIES_FILE.read_text())
PUNE = "4#Pune, Maharashtra, India#IN#IN16#17#18.5333#73.8667#-1#10"
MUMBAI = "4#Mumbai, Maharashtra, India#IN#IN16#17#18.975#72.8258#-1#10"


def row(title, source="thehindu.com", link="https://news.example/1", places=""):
    """One line of GDELT's file, with only the columns we use filled in."""
    columns = [""] * 27
    columns[3], columns[4], columns[10] = source, link, places
    columns[26] = f"<PAGE_TITLE>{title}</PAGE_TITLE>"
    return columns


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


@pytest.mark.parametrize("places, expected", [
    (";".join([PUNE] * 3), ["pune"]),
    (";".join([PUNE] * 2), []),                           # too few mentions
    (";".join([PUNE] * 3 + [MUMBAI] * 3), []),            # not mainly about either
    (";".join(["4#Pune, Somewhere#US#X#1#40.0#-80.0#-1#1"] * 3), []),
    (";".join(["4#Hamirpur, Uttar Pradesh, India#IN#IN36#1#5.0#75.0#-1#1"] * 3), []),  # far from ours
    ("", []), ("4#Pune", []),
])
def test_main_city_needs_most_of_the_mentions(places, expected):
    assert main_city(places, CITIES) == expected


def test_makes_a_clean_article(now):
    article = make_article(row("Delhi  AQI at 300 , says board | The Hindu"), now, CITIES)
    assert article["title"] == "Delhi AQI at 300, says board"
    assert article["cities"] == ["delhi"] and article["topics"] == ["air"]
    assert article["seen_at"] == to_text(now)


def test_keeps_general_local_news(now):
    article = make_article(row("Metro bridge opens to traffic", places=";".join([PUNE] * 3)), now, CITIES)
    assert article["cities"] == ["pune"] and article["topics"] == []


@pytest.mark.parametrize("bad", [
    row("Delhi AQI rises again today", source="zimbabwestar.com"),       # a repost site
    row("Delhi AQI rises again today", link="javascript:alert(1)"),      # unsafe link
    row("Gold prices in Delhi, Mumbai, Chennai and Pune"),               # a list, not local news
    row("India wins the cricket final"),                                 # names no city
    ["too", "short"],
])
def test_drops_unusable_articles(bad, now):
    assert make_article(bad, now, CITIES) is None


@pytest.mark.parametrize("title, expected", [
    ("Rain in Pune - Hindustan Times", "Rain in Pune"),
    ("Nashik - Pune highway opens", "Nashik - Pune highway opens"),
    ("R&amp;D centre opens in Pune", "R&D centre opens in Pune"),
])
def test_clean_title(title, expected):
    assert clean_title(title, "hindustantimes.com") == expected


def test_asks_only_for_files_since_the_last_run(now):
    asked = []
    first = update_news({}, CITIES, now, download=lambda time: asked.append(time) or [])
    assert len(asked) == LOOK_BACK / timedelta(minutes=15) - 1
    asked.clear()
    update_news(first, CITIES, now + timedelta(hours=1), download=lambda time: asked.append(time) or [])
    assert len(asked) == 4
    assert file_times(now, now) == []


def test_a_failed_download_keeps_old_news_and_is_tried_again(now):
    good = update_news({}, CITIES, now, download=lambda time: [row("Pune metro line opens")])
    later = now + timedelta(hours=1)

    def broken(time):
        raise NewsError("HTTP 503")

    failed = update_news(good, CITIES, later, download=broken)
    assert failed["articles"] == good["articles"]
    assert failed["error"] == "HTTP 503" and failed["last_success_at"] == good["last_success_at"]
    assert failed["checked_until"] == good["checked_until"]  # so nothing is skipped
    fixed = update_news(failed, CITIES, later, download=lambda time: [])
    assert fixed["error"] is None and from_text(fixed["checked_until"]) > from_text(good["checked_until"])


def test_tidy_removes_repeats_old_items_and_extras(now):
    def article(title, topics=(), age=timedelta(0)):
        return {"cities": ["pune"], "topics": list(topics), "title": title, "seen_at": to_text(now - age)}

    many = [article(f"Story {n}", age=timedelta(minutes=n)) for n in range(KEEP_PER_CITY + 5)]
    kept = tidy([*many, article("STORY 1!"), article("Old", age=KEEP_FOR * 2),
                 article("Pune smog", ["air"], timedelta(hours=9))], now)
    titles = [a["title"] for a in kept]
    assert len(kept) == KEEP_PER_CITY + 1
    assert "Pune smog" in titles and "Old" not in titles and titles.count("Story 1") + titles.count("STORY 1!") == 1


def test_tidy_treats_reworded_endings_as_one_story(now):
    base = {"cities": ["pune"], "topics": [], "seen_at": to_text(now)}
    kept = tidy([{**base, "title": "Pune Grand Tour Upgraded To UCI 2.1, World No. 1 Team To Compete"},
                 {**base, "title": "Pune Grand Tour Upgraded To UCI 2.1, To Feature UAE Team"}], now)
    assert len(kept) == 1
