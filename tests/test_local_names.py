"""Every big city needs its local name, written in the script its state uses."""
import json
import re
import unicodedata
from pathlib import Path

ROOT = Path(__file__).parent.parent
CITIES = json.loads((ROOT / "collector" / "cities.json").read_text())
SOURCE = (ROOT / "site" / "local-names.js").read_text()
NAMES = json.loads(re.search(r"= (\{.*\});", SOURCE, re.DOTALL)[1])

SCRIPTS = {
    "hi": "DEVANAGARI", "mr": "DEVANAGARI", "ta": "TAMIL", "te": "TELUGU", "kn": "KANNADA", "ml": "MALAYALAM",
    "gu": "GUJARATI", "bn": "BENGALI", "as": "BENGALI", "pa": "GURMUKHI", "or": "ORIYA", "ur": "ARABIC",
    "ne": "DEVANAGARI", "kok": "DEVANAGARI",
}
STATE_LANGUAGES = {
    "Maharashtra": "mr", "Tamil Nadu": "ta", "Puducherry": "ta", "Telangana": "te", "Andhra Pradesh": "te",
    "Karnataka": "kn", "Kerala": "ml", "Gujarat": "gu", "West Bengal": "bn", "Assam": "as", "Punjab": "pa", "Odisha": "or",
}


def test_every_city_has_a_local_name():
    # Tier 3 may lack one: some states write local names in Latin letters.
    assert {city["id"] for city in CITIES if city["tier"] < 3} <= set(NAMES) <= {city["id"] for city in CITIES}


def test_names_use_the_script_of_their_language():
    for city_id, (language, name) in NAMES.items():
        letters = [char for char in name if char not in " -"]
        assert all(unicodedata.name(char).startswith(SCRIPTS[language]) for char in letters), (city_id, name)


def test_language_matches_the_state():
    for city in CITIES:
        if city["id"] not in NAMES:
            continue
        expected = STATE_LANGUAGES.get(city["state"], NAMES[city["id"]][0])
        assert NAMES[city["id"]][0] == expected, city["id"]
