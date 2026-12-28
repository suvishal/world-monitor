"""Finds recent headlines for each city. Run with: python -m collector.news

GDELT, a free news index, allows very few requests. So we make one broad search
per topic and sort the headlines into cities ourselves, instead of making a
separate search for every city.

This runs apart from the readings, so slow news can never delay them.
"""

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from collector.readings import from_text, to_text
from collector.storage import CITIES_FILE, DATA_DIR, read_json, write_json

URL = "https://api.gdeltproject.org/api/v2/doc/doc"
TIMEOUT_SECONDS = 30
PAUSE_SECONDS = 60                        # between searches, to respect GDELT's limit
REFRESH_AFTER = timedelta(hours=3, minutes=45)  # hourly runs, so this means every 4 hours
KEEP_FOR = timedelta(days=7)
KEEP_NATIONAL = 10                        # headlines per topic that name no city

# "search" is what we ask GDELT. "words" must appear in the headline itself,
# because GDELT also returns articles that only mention the topic in passing.
TOPICS = {
    "air": {
        "search": '("air quality" OR "air pollution" OR AQI OR smog)',
        "words": r"air quality|air pollution|polluted|pollution|aqi|smog|pm ?2\.5|toxic air",
    },
    "heat": {
        "search": '(heatwave OR "heat wave" OR "cold wave" OR "maximum temperature" OR "minimum temperature")',
        "words": r"heat ?waves?|cold ?waves?|heat|temperatures?|mercury|hottest|coldest|chill|celsius",
    },
    "water": {
        "search": '("water level" OR reservoir OR "water supply" OR flood OR "water crisis" OR "heavy rain")',
        "words": r"water|reservoirs?|dams?|floods?|flooding|flooded|waterlogging|rains?|rainfall|lakes?|river",
    },
}


class NewsError(Exception):
    pass


def update_news(old, cities, now, search=None, pause=time.sleep):
    """Return fresh news data. Topics refreshed under 4 hours ago are left alone.

    A failed topic keeps its earlier headlines and is tried again by the next
    hourly run. Retrying at once does not help: GDELT limits each machine, and
    GitHub's are shared, so what helps is time and a different machine.
    """
    search = search or search_gdelt
    topics = {topic: dict(old.get("topics", {}).get(topic, {})) for topic in TOPICS}
    articles = list(old.get("articles", []))
    due = [topic for topic in TOPICS if _is_due(topics[topic], now)]
    due.sort(key=lambda topic: topics[topic].get("last_success_at") or "")  # most overdue first
    for number, topic in enumerate(due):
        if number > 0:
            pause(PAUSE_SECONDS)
        try:
            found = [make_article(topic, item, cities) for item in search(topic)]
        except NewsError as error:
            topics[topic]["error"] = str(error)
            continue
        articles += [article for article in found if article]
        topics[topic] = {"last_success_at": to_text(now), "error": None}
    return {"topics": topics, "articles": tidy(articles, now)}


def _is_due(topic_state, now):
    last = topic_state.get("last_success_at")
    return last is None or now - from_text(last) >= REFRESH_AFTER


def search_gdelt(topic):
    query = urllib.parse.urlencode({
        "query": f"{TOPICS[topic]['search']} sourcecountry:IN sourcelang:english",
        "mode": "artlist", "format": "json", "sort": "datedesc",
        "timespan": "3d", "maxrecords": 250,
    })
    request = urllib.request.Request(f"{URL}?{query}", headers={"User-Agent": "world-monitor"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            return json.load(response).get("articles", [])
    except urllib.error.HTTPError as error:
        raise NewsError(f"HTTP {error.code}") from error
    except (ValueError, AttributeError) as error:  # GDELT reports some errors as plain text
        raise NewsError("response was not valid JSON") from error
    except OSError as error:
        raise NewsError(f"network error: {error}") from error


def make_article(topic, item, cities):
    """Return a clean article, or None if it is unusable or off topic."""
    try:
        title = re.sub(r"\s+([,.:;!?%])", r"\1", " ".join(item["title"].split()))
        url, source = item["url"], item["domain"]
        seen = datetime.strptime(item["seendate"], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    except (KeyError, TypeError, ValueError, AttributeError):
        return None
    if not url.startswith(("https://", "http://")):  # never publish a javascript: link
        return None
    if not re.search(rf"\b(?:{TOPICS[topic]['words']})\b", title, re.IGNORECASE):
        return None
    return {"topic": topic, "cities": cities_in(title, cities), "title": title,
            "url": url, "source": source, "seen_at": to_text(seen)}


def cities_in(title, cities):
    """Return the ids of the cities named in a headline.

    Longer names are tried first, so "Navi Mumbai" is not also counted as "Mumbai".
    "news_as" replaces a name that is too common, such as Anand, also a first name.
    """
    ids = {
        name.lower(): city["id"]
        for city in cities
        for name in city.get("news_as", [city["name"], *city["also"]])
    }
    names = sorted(ids, key=len, reverse=True)
    pattern = rf"\b(?:{'|'.join(map(re.escape, names))})\b"
    found = [ids[match.lower()] for match in re.findall(pattern, title, re.IGNORECASE)]
    return sorted(set(found))


def tidy(articles, now):
    """Newest first, without repeats, old items or too many national ones."""
    kept, seen, national = [], set(), dict.fromkeys(TOPICS, 0)
    for article in sorted(articles, key=lambda a: a["seen_at"], reverse=True):
        # The same agency story appears on many sites, so compare headlines, not links.
        key = article["topic"], re.sub(r"\W+", "", article["title"].lower())
        if key in seen or now - from_text(article["seen_at"]) > KEEP_FOR:
            continue
        seen.add(key)
        if not article["cities"]:
            national[article["topic"]] += 1
            if national[article["topic"]] > KEEP_NATIONAL:
                continue
        kept.append(article)
    return kept


def main():
    path = DATA_DIR / "news.json"
    old = read_json(path, {})
    now = datetime.now(timezone.utc)
    if not any(_is_due(old.get("topics", {}).get(topic, {}), now) for topic in TOPICS):
        print("news is less than 4 hours old, nothing to do")
        return
    news = update_news(old, read_json(CITIES_FILE, []), now)
    write_json(path, news)
    print(f"{len(news['articles'])} headlines")
    for topic, state in news["topics"].items():
        print(f"  {topic}: {state.get('error') or 'ok'}")


if __name__ == "__main__":
    main()
