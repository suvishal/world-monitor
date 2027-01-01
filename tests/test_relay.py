"""The flight relay (relay/worker.js), run in Node with a pretend adsb.lol."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

WORKER = Path(__file__).parent.parent / "relay" / "worker.js"
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")

SETUP = """
const asked = [];
let source = () => Response.json({ ac: [
  { flight: "IGO2433 ", lat: 17.6, lon: 78.6, alt_baro: 10700, seen_pos: 2, ownOp: "someone" },
  { flight: "VTABC", lat: 17.5, lon: 78.4 }, { flight: "AIC5", alt_baro: 100 }, { lat: 17, lon: 78 }] });
let keySent, env = {};
globalThis.fetch = async (url, { headers }) => { asked.push(url); keySent = headers["x-api-key"] ?? null; return source(); };
const { default: worker } = await import(WORKER);
const SITE = "https://suvishal.github.io";
const ask = async (query, origin = SITE, method = "GET") => {
  const response = await worker.fetch(new Request(`https://relay.example${query}`, { method, headers: origin ? { Origin: origin } : {} }), env);
  return { status: response.status, allowed: response.headers.get("Access-Control-Allow-Origin"), body: await response.json() };
};
const show = (value) => console.log(JSON.stringify(value));
let now = 1000000;
Date.now = () => now;
"""


def run(code):
    script = f"const WORKER = {json.dumps(WORKER.as_uri())};{SETUP}{code}"
    result = subprocess.run(["node", "--no-warnings", "--input-type=module", "-e", script],
                            capture_output=True, text=True, check=True, timeout=30)
    return json.loads(result.stdout)


def test_only_airline_flights_and_only_the_needed_fields_pass():
    answer = run('show(await ask("/flights?lat=17.385&lon=78.487"));')
    assert answer["status"] == 200 and answer["allowed"] == "https://suvishal.github.io"
    assert answer["body"]["ac"] == [{"flight": "IGO2433", "lat": 17.6, "lon": 78.6, "alt_baro": 10700, "seen_pos": 2}]


def test_neighbours_share_one_request_and_positions_grow_older():
    asked, age = run("""
      await ask("/flights?lat=17.385&lon=78.487");
      await ask("/flights?lat=17.41&lon=78.52");
      now += 20000;
      const later = await ask("/flights?lat=17.385&lon=78.487");
      show([asked, later.body.ac[0].seen_pos]);""")
    assert asked == ["https://api.adsb.lol/v2/point/17.4/78.5/100"]
    assert age == 22


def test_it_asks_again_after_25_seconds():
    assert run('await ask("/flights?lat=17.4&lon=78.5"); now += 26000; await ask("/flights?lat=17.4&lon=78.5"); show(asked.length);') == 2


def test_other_websites_and_other_places_are_refused():
    answers = run("""show([await ask("/flights?lat=17.4&lon=78.5", "https://example.com"), await ask("/flights?lat=51.5&lon=0"),
      await ask("/flights?lat=&lon=78"), await ask("/flights?lat=a/../b&lon=78"), await ask("/other"), await ask("/flights?lat=17&lon=78", SITE, "POST"), asked.length]);""")
    assert [answer["status"] for answer in answers[:-1]] == [403, 400, 400, 400, 404, 404]
    assert answers[0]["allowed"] is None and answers[-1] == 0


def test_after_too_many_requests_it_rests():
    first, second, asked, third = run("""
      source = () => new Response("", { status: 429, headers: { "Retry-After": "60" } });
      const first = await ask("/flights?lat=17.4&lon=78.5");
      const second = await ask("/flights?lat=19.1&lon=72.9");
      const before = asked.length;
      now += 61000;
      source = () => Response.json({ ac: [] });
      show([first.status, second.status, before, (await ask("/flights?lat=17.4&lon=78.5")).status]);""")
    assert (first, second, asked, third) == (429, 429, 1, 200)


def test_a_failure_is_reported_and_not_remembered():
    assert run("""
      source = () => new Response("", { status: 503 });
      const first = await ask("/flights?lat=17.4&lon=78.5");
      source = () => Response.json({ ac: [] });
      show([first.status, (await ask("/flights?lat=17.4&lon=78.5")).status]);""") == [502, 200]


def test_the_key_goes_to_adsb_lol_and_nowhere_else():
    before, after, body = run("""
      await ask("/flights?lat=17.4&lon=78.5");
      const before = keySent;
      env = { ADSBLOL_KEY: "pretend-key" };
      const answer = await ask("/flights?lat=19.1&lon=72.9");
      show([before, keySent, JSON.stringify(answer)]);""")
    assert before is None and after == "pretend-key"
    assert json.loads(body)["body"]["hasKey"] is True
    assert "pretend-key" not in body
