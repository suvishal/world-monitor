"""The week ahead: what the page says about seven days of numbers."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

SITE = Path(__file__).parent.parent / "site"
START = 1798482600  # midnight in India, 29 December 2026 (a Tuesday)
DAY = 86400

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")


def forecast(**changes):
    daily = {
        "time": [START + i * DAY for i in range(7)],
        "temperature_2m_max": [30] * 7, "temperature_2m_min": [18] * 7, "apparent_temperature_max": [31] * 7,
        "precipitation_sum": [0] * 7, "precipitation_probability_max": [5] * 7,
        "wind_speed_10m_max": [10] * 7, "et0_fao_evapotranspiration": [5] * 7,
    }
    return {"daily": {**daily, **changes}}


def run(weather, air=None):
    """Return {days, everyday, farming}, or {error}."""
    script = (SITE / "live.js").read_text() + (SITE / "week.js").read_text().replace('"use strict";', "") + """
      const { weather, air } = JSON.parse(require("fs").readFileSync(0, "utf8"));
      let answer;
      try {
        const days = parseWeek(weather, air);
        const headlines = (advice) => advice.map(([, headline]) => headline);
        answer = { days, everyday: headlines(everydayAdvice(days)), farming: headlines(farmingAdvice(days)) };
      } catch (error) { answer = { error: error.message }; }
      console.log(JSON.stringify(answer));"""
    result = subprocess.run(["node", "-e", script], input=json.dumps({"weather": weather, "air": air}),
                            capture_output=True, text=True, check=True, timeout=30)
    return json.loads(result.stdout)


def test_a_dry_week():
    answer = run(forecast())
    assert answer["everyday"] == ["A dry week"]
    assert answer["farming"][:2] == ["Rain falls about 35 mm short", "No rainy days ahead"]


def test_rain_heat_cold_and_wind_name_the_right_days():
    answer = run(forecast(
        precipitation_sum=[0, 3, 70, 0, 0, 0, 0], precipitation_probability_max=[5, 60, 90, 5, 5, 5, 5],
        apparent_temperature_max=[31, 31, 31, 44, 31, 31, 31], temperature_2m_max=[30, 30, 30, 41, 30, 30, 30],
        temperature_2m_min=[18, 18, 18, 18, 18, 18, 3], wind_speed_10m_max=[10, 10, 35, 10, 10, 10, 10]))
    assert answer["everyday"] == ["Rain possible tomorrow and Thursday", "Hottest Friday", "Cold night Monday"]
    assert answer["farming"] == [
        "Heavy rain Thursday", "Rain may cover the week's water use", "Rainy days: tomorrow and Thursday",
        "Windiest Thursday", "40° or more Friday", "4° or less Monday"]


def test_air_is_a_daily_average_and_missing_days_stay_empty():
    hours = [START + i * 3600 for i in range(7 * 24)]
    values = [80] * 24 + [160] * 24 + [90] * 10 + [None] * (7 * 24 - 58)  # the third day has only 10 hours
    answer = run(forecast(), {"hourly": {"time": hours, "us_aqi": values}})
    assert [day["air"] for day in answer["days"]] == [80, 160, None, None, None, None, None]
    assert "Cleanest air today" in answer["everyday"]


@pytest.mark.parametrize("bad", [
    {"precipitation_sum": [0] * 6 + [None]}, {"temperature_2m_max": [30] * 6 + [99]}, {"time": [START]}])
def test_a_broken_forecast_is_refused(bad):
    assert "error" in run(forecast(**bad))
