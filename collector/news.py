"""Finds recent local headlines for each city. Run with: python -m collector.news

GDELT, a free and open news index, publishes a file every 15 minutes listing the
articles it has just seen and the places each one mentions. We download the files
published since our last run and keep the articles that are about our cities.
"""

import html
import io
import math
import re
import urllib.error
import urllib.request
import zipfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from collector.readings import from_text, to_text
from collector.storage import CITIES_FILE, DATA_DIR, read_json, write_json

URL = "https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/{:%Y%m%d%H%M%S}.gkg.csv.zip"
TIMEOUT_SECONDS = 20
DOWNLOADS_AT_ONCE = 8
STEP = timedelta(minutes=15)
PUBLISH_DELAY = timedelta(minutes=15)   # a file appears a few minutes after its time
LOOK_BACK = timedelta(days=3)           # on the first run, or after a long break
KEEP_FOR = timedelta(days=7)
KEEP_PER_CITY = 12
MOST_CITIES = 3                         # a headline naming more is a list, such as gold prices

# Columns of GDELT's file, which has no header row.
SOURCE, LINK, PLACES, EXTRAS = 3, 4, 10, 26

# Real Indian newsrooms. Without this list, most matches are websites that repost
# agency stories under names such as "Zimbabwe Star".
PUBLISHERS = set("""
asianage.com barandbench.com business-standard.com businesstoday.in chennaionline.com coastaldigest.com
dailyexcelsior.com dailypioneer.com deccanchronicle.com deccanherald.com dnaindia.com economictimes.com
financialexpress.com firstpost.com freepressjournal.in heraldgoa.in hindustantimes.com ianslive.in
indianexpress.com indiatimes.com indiatoday.in kashmirlife.net kashmirreader.com greaterkashmir.com livelaw.in livemint.com
mangalorean.com mid-day.com moneycontrol.com morungexpress.com navhindtimes.in ndtv.com news18.com newindianexpress.com
newsx.com nyoooz.com oneindia.com orissadiary.com orissapost.com outlookindia.com punemirror.com rediff.com
sakshipost.com sentinelassam.com siasat.com starofmysore.com telanganatoday.com telegraphindia.com
thehansindia.com thehindu.com thehindubusinessline.com thehitavada.com thenewsminute.com thenorthlines.com
theprint.in thequint.com theshillongtimes.com thestatesman.com thewire.in timesofindia.com tribuneindia.com
udaipurkiran.com wionews.com zeenews.com
""".split())

# A headline with one of these words also appears first in that view.
TOPICS = {
    "air": r"air quality|air pollution|polluted|pollution|aqi|smog|haze|pm ?2\.5|toxic air|stubble",
    "heat": r"heat ?waves?|cold ?waves?|heat|temperatures?|mercury|hottest|coldest|celsius",
    "water": r"water|reservoirs?|dams?|floods?|flooding|flooded|waterlogging|rains?|rainfall|lakes?|river|cyclone",
}


class NewsError(Exception):
    pass


def update_news(old, cities, now, download=None):
    """Return fresh news data. If downloads fail, the earlier headlines stay."""
    download = download or download_file
    checked_until = from_text(old["checked_until"]) if old.get("checked_until") else now - LOOK_BACK
    times = file_times(max(checked_until, now - LOOK_BACK), now)
    if not times:
        return old

    def get(time):
        try:
            return time, download(time), None
        except NewsError as error:
            return time, [], str(error)

    articles = list(old.get("articles", []))
    problem = None
    with ThreadPoolExecutor(DOWNLOADS_AT_ONCE) as pool:
        for time, rows, error in pool.map(get, times):  # results arrive in time order
            problem = problem or error
            articles += [a for a in (make_article(row, time, cities) for row in rows) if a]
            if problem is None:
                checked_until = time  # the next run starts again at the first failure
    return {
        "checked_until": to_text(checked_until),
        "last_success_at": to_text(now) if problem is None else old.get("last_success_at"),
        "error": problem,
        "articles": tidy(articles, now),
    }


def file_times(after, now):
    """The quarter hours after one time, up to the newest file that should exist."""
    time = after.replace(minute=after.minute // 15 * 15, second=0, microsecond=0) + STEP
    times = []
    while time <= now - PUBLISH_DELAY:
        times.append(time)
        time += STEP
    return times


def download_file(time):
    """Return one file's rows that mention a place in India."""
    request = urllib.request.Request(URL.format(time), headers={"User-Agent": "world-monitor"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            archive = zipfile.ZipFile(io.BytesIO(response.read()))
        with archive.open(archive.namelist()[0]) as lines:
            return [line.decode("utf-8", "replace").rstrip("\n").split("\t")
                    for line in lines if b"#IN#" in line]
    except urllib.error.HTTPError as error:
        if error.code == 404:  # GDELT sometimes skips a file for good
            return []
        raise NewsError(f"HTTP {error.code}") from error
    except zipfile.BadZipFile as error:
        raise NewsError("damaged file") from error
    except OSError as error:
        raise NewsError(f"network error: {error}") from error


def make_article(row, seen, cities):
    """Return a clean article, or None if it is unusable or not about our cities."""
    if len(row) <= EXTRAS or row[SOURCE] not in PUBLISHERS:
        return None
    found = re.search(r"<PAGE_TITLE>(.*?)</PAGE_TITLE>", row[EXTRAS])
    if not found or not row[LINK].startswith(("https://", "http://")):  # never publish a javascript: link
        return None
    title = clean_title(found[1], row[SOURCE])
    about = sorted(set(cities_in(title, cities)) | set(main_city(row[PLACES], cities)))
    if not about or len(about) > MOST_CITIES or len(title) < 15:
        return None
    topics = [topic for topic, words in TOPICS.items() if re.search(rf"\b(?:{words})\b", title, re.IGNORECASE)]
    return {"cities": about, "topics": topics, "title": title, "url": row[LINK],
            "source": row[SOURCE], "seen_at": to_text(seen)}


def clean_title(title, source):
    """Tidy spaces and drop an ending such as " | The Hindu"."""
    title = " ".join(html.unescape(html.unescape(title)).split())
    title = re.sub(r"\s+([,.:;!?%])", r"\1", title)
    parts = re.split(r"\s+[|–-]\s+", title)
    while len(parts) > 1 and re.sub(r"\W", "", parts[-1]).lower().removesuffix("com") in source.replace("-", ""):
        title = title[:title.rindex(parts.pop())].rstrip(" |–-")
    return title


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


def main_city(places, cities):
    """Return the city an article mentions most, as a list of one id or none.

    Each mention looks like "4#Pune, Maharashtra, India#IN#IN16#...#18.52#73.85#...".
    A place mentioned once or twice is often only where the reporter sat, so we
    want at least three mentions, and more than all other places together.
    """
    mentions = Counter()
    for place in places.split(";"):
        parts = place.split("#")
        if len(parts) > 7 and parts[0] in ("3", "4"):  # 3 and 4 are towns and cities
            mentions[parts[1], parts[2], parts[5], parts[6]] += 1
    if not mentions:
        return []
    (name, country, lat, lon), count = mentions.most_common(1)[0]
    if country != "IN" or count < 3 or count * 2 <= mentions.total():
        return []
    first_part = name.split(",")[0].lower()
    for city in cities:
        same_name = first_part in [n.lower() for n in (city["name"], *city["also"])]
        if same_name and _is_near(city, lat, lon):  # there are several towns called Hamirpur
            return [city["id"]]
    return []


def _is_near(city, lat, lon):
    try:
        return math.dist((city["lat"], city["lon"]), (float(lat), float(lon))) < 0.5  # about 50 km
    except ValueError:
        return False


def tidy(articles, now):
    """Newest first, without repeats or old items, and only the newest few per city."""
    kept, seen, per_city = [], set(), Counter()
    for article in sorted(articles, key=lambda a: a["seen_at"], reverse=True):
        # The same story appears on many sites with small changes to the end of
        # the headline, so compare how headlines start, not links.
        key = re.sub(r"\W+", "", article["title"].lower())[:25]
        if key in seen or now - from_text(article["seen_at"]) > KEEP_FOR:
            continue
        seen.add(key)
        # Keep it if any of its cities still has room, or if it is about air, heat or water.
        if not article["topics"] and all(per_city[c] >= KEEP_PER_CITY for c in article["cities"]):
            continue
        per_city.update(article["cities"])
        kept.append(article)
    return kept


def main():
    path = DATA_DIR / "news.json"
    old = read_json(path, {})
    news = update_news(old, read_json(CITIES_FILE, []), datetime.now(timezone.utc))
    write_json(path, news)
    covered = {city for article in news["articles"] for city in article["cities"]}
    print(f"{len(news['articles'])} headlines for {len(covered)} cities. Problem: {news['error'] or 'none'}")


if __name__ == "__main__":
    main()
