"use strict";
// The week ahead for one place. The top half only works on numbers, so tests can run it alone.

const RAINY_DAY = 2.5;   // mm; India's weather department counts a rainy day from here
const VERY_HOT = 40;     // deg C; its lowest limit for a heat wave in the plains
const VERY_COLD = 4;     // deg C; its limit for a cold wave in the plains
const LIKELY = 50;       // % chance of rain
const KEEP_WEEK_FOR = 60 * 60 * 1000;

// One entry per day, or an error if the answer cannot be trusted.
function parseWeek(weather, air) {
  const daily = weather.daily;
  const number = (list, i, low, high) => believable(list[i], low, high); // from live.js
  const days = daily.time.map((time, i) => ({
    time: time * 1000,
    high: number(daily.temperature_2m_max, i, -40, 60),
    low: number(daily.temperature_2m_min, i, -50, 50),
    feels: number(daily.apparent_temperature_max, i, -50, 80),
    rain: number(daily.precipitation_sum, i, 0, 2000),
    chance: number(daily.precipitation_probability_max, i, 0, 100),
    wind: number(daily.wind_speed_10m_max, i, 0, 400),
    thirst: number(daily.et0_fao_evapotranspiration, i, 0, 30), // water a field of grass would use, mm
    air: null,
  }));
  if (days.length !== 7) throw new Error("wrong number of days");
  // Air comes hour by hour and stops after about five days. A day needs most of its hours to count.
  if (air) {
    for (const day of days) {
      const hours = air.hourly.us_aqi.filter((value, i) => typeof value === "number" && value >= 0 && value <= 1000 &&
        air.hourly.time[i] * 1000 >= day.time && air.hourly.time[i] * 1000 < day.time + 24 * 3600 * 1000);
      if (hours.length >= 18) day.air = Math.round(hours.reduce((sum, value) => sum + value, 0) / hours.length);
    }
  }
  return days;
}

const isWet = (day) => day.rain >= RAINY_DAY;
const total = (days, field) => Math.round(days.reduce((sum, day) => sum + day[field], 0));
const extreme = (days, field, sign = 1) => days.reduce((best, day) => (sign * day[field] > sign * best[field] ? day : best));

const dayFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "long" });
const dayName = (day, days) => (day === days[0] ? "today" : day === days[1] ? "tomorrow" : dayFormat.format(day.time));
function listDays(some, days) {
  const names = some.map((day) => dayName(day, days));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// The longest run of days without real rain.
function drySpell(days) {
  let longest = 0;
  let run = 0;
  for (const day of days) {
    run = isWet(day) ? 0 : run + 1;
    longest = Math.max(longest, run);
  }
  return longest;
}

// Plain sentences. Each is [icon, headline, explanation].
function everydayAdvice(days) {
  const wet = days.filter((day) => isWet(day) || day.chance >= LIKELY && day.rain > 0);
  const advice = [wet.length
    ? ["droplets", wet.length === 7 ? "Rain possible every day" : `Rain possible ${listDays(wet, days)}`, `About ${total(days, "rain")} mm over the week. Carry an umbrella.`]
    : ["sun", "A dry week", "No real rain is forecast. Good for travel and drying clothes."]];
  const hottest = extreme(days, "feels");
  if (hottest.feels >= 32) advice.push(["thermometer", `Hottest ${dayName(hottest, days)}`, `It could feel like ${Math.round(hottest.feels)}°. Keep heavy work and long walks for the morning or evening.`]);
  const coldest = extreme(days, "low", -1);
  if (coldest.low <= 10) advice.push(["thermometer", `Cold night ${dayName(coldest, days)}`, `Down to ${Math.round(coldest.low)}°. Keep children and older people warm.`]);
  const withAir = days.filter((day) => day.air !== null);
  if (withAir.length) {
    const cleanest = extreme(withAir, "air", -1);
    const worst = extreme(withAir, "air");
    if (worst.air <= 100) advice.push(["wind", "Air stays fair", `The highest daily average is ${worst.air} (US AQI).`]);
    else advice.push(["wind", `Cleanest air ${dayName(cleanest, days)}`, `Average ${cleanest.air}, against ${worst.air} ${dayName(worst, days)} (US AQI).`]);
  }
  return advice;
}

function farmingAdvice(days) {
  const rain = total(days, "rain");
  const thirst = total(days, "thirst");
  const wet = days.filter(isWet);
  const spell = drySpell(days);
  const windiest = extreme(days, "wind");
  const hot = days.filter((day) => day.high >= VERY_HOT);
  const cold = days.filter((day) => day.low <= VERY_COLD);
  const heavy = days.filter((day) => day.rain >= 64.5); // "heavy" for India's weather department
  const advice = [
    ["droplets", rain >= thirst ? "Rain may cover the week's water use" : `Rain falls about ${thirst - rain} mm short`,
      `Forecast rain is ${rain} mm. A field of grass would use about ${thirst} mm. Your crop, soil and stage change this.`],
    ["sun", wet.length ? `Rainy days: ${listDays(wet, days)}` : "No rainy days ahead",
      wet.length ? `The longest dry spell is ${spell} ${spell === 1 ? "day" : "days"}.` : `All 7 days stay under ${RAINY_DAY} mm.`],
    ["wind", `Windiest ${dayName(windiest, days)}`, `Up to ${Math.round(windiest.wind)} km/h. Before spraying, check the product label for its wind and rain limits.`],
  ];
  if (heavy.length) advice.unshift(["triangle-alert", `Heavy rain ${listDays(heavy, days)}`, "Waterlogging is possible. Check drains and protect harvested crops."]);
  if (hot.length) advice.push(["thermometer", `40° or more ${listDays(hot, days)}`, "Crops, animals and field workers are at risk from heat."]);
  if (cold.length) advice.push(["thermometer", `4° or less ${listDays(cold, days)}`, "Cold can damage tender crops and seedlings."]);
  return advice;
}

// ---------- loading and drawing ----------

const WEEK_VIEWS = { everyday: "Everyday", farming: "Farming" };
const weeks = {}; // { placeId: { at, days: a promise } }

function weekOf(place) {
  const known = weeks[place.id];
  if (known && Date.now() - known.at < KEEP_WEEK_FOR) return known.days;
  const where = `latitude=${place.lat}&longitude=${place.lon}&forecast_days=7&timezone=Asia/Kolkata&timeformat=unixtime`;
  const ask = async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(response.status === 429 ? "Open-Meteo's free limit is used up on this connection" : `HTTP ${response.status}`);
    return response.json();
  };
  const days = Promise.all([
    ask(`${LIVE_SOURCES.weather.url}?${where}&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,et0_fao_evapotranspiration`),
    ask(`${LIVE_SOURCES.air_quality.url}?${where}&hourly=us_aqi`).catch(() => null), // the week is still useful without air
  ]).then(([weather, air]) => parseWeek(weather, air));
  weeks[place.id] = { at: Date.now(), days };
  // After a failure, wait a little before asking again.
  days.catch(() => { weeks[place.id].at = Date.now() - KEEP_WEEK_FOR + ASK_AGAIN_AFTER; });
  return days;
}

function savedWeekView() {
  try { return localStorage.getItem("week-view") === "farming" ? "farming" : "everyday"; } catch { return "everyday"; }
}

function weekAhead(place) {
  const body = el("div", {}, el("p", { className: "muted", textContent: "Loading the forecast…" }));
  const box = el("section", { className: "week" }, el("h3", { textContent: "The week ahead" }), body);
  whenNear(box, async () => {
    try {
      drawWeek(body, await weekOf(place), savedWeekView());
    } catch (error) {
      body.replaceChildren(el("p", { textContent: `The forecast could not be loaded (${error.message}). Open this place again in a few minutes.` }));
    }
  });
  return box;
}

function drawWeek(body, days, view) {
  const tabs = el("div", { className: "tabs" }, ...Object.entries(WEEK_VIEWS).map(([name, title]) => {
    const node = button({ onclick: () => {
      try { localStorage.setItem("week-view", name); } catch { /* it still works, just without remembering */ }
      drawWeek(body, days, name);
    } }, title);
    node.setAttribute("aria-pressed", String(name === view));
    return node;
  }));
  const advice = (view === "farming" ? farmingAdvice : everydayAdvice)(days);
  const parts = [tabs,
    el("ul", { className: "advice-list" }, ...advice.map(([picture, headline, text]) =>
      el("li", {}, icon(picture), el("div", {}, el("strong", { textContent: headline }), el("p", { textContent: text }))))),
    weekTable(days, view)];
  if (view === "farming") {
    parts.push(el("a", { className: "call", href: "tel:18001801551" }, icon("phone"),
      el("span", {}, "Kisan Call Centre: 1800-180-1551", el("small", { textContent: "Free government advice on your crop, 6 am to 10 pm, in 22 languages" }))));
  }
  parts.push(el("p", { className: "muted", textContent: view === "farming"
    ? "A computer forecast, not crop advice. Later days are less certain. Water use is the FAO reference for grass."
    : "A computer forecast. Later days are less certain, and air is forecast for about five days." }));
  body.replaceChildren(...parts);
}

function weekTable(days, view) {
  const swatch = (kind, value) => {
    const mark = el("i");
    mark.style.background = levelOf(kind, value).color;
    return mark;
  };
  const rain = (day) => el("td", {}, swatch("water", day.rain), KINDS.water.show(day.rain), el("small", { textContent: `${day.chance}%` }));
  const heat = (day) => el("td", {}, swatch("heat", day.feels), `${Math.round(day.high)}°`, el("small", { textContent: `${Math.round(day.low)}°` }));
  const columns = view === "farming"
    ? [["Rain, mm", rain], ["High, low", heat], ["Wind, km/h", (day) => el("td", { textContent: Math.round(day.wind) })],
      ["Water use, mm", (day) => el("td", { textContent: day.thirst.toFixed(1) })]]
    : [["Rain, mm", rain], ["High, low", heat], ["Air", (day) => (day.air === null ? el("td", { textContent: "–" }) : el("td", {}, swatch("air", day.air), String(day.air)))]];
  const short = (day) => (day === days[0] ? "Today" : dayFormat.format(day.time).slice(0, 3));
  return el("table", { className: "days" },
    el("tr", {}, el("th", { textContent: "Day" }), ...columns.map(([name]) => el("th", { textContent: name }))),
    ...days.map((day) => el("tr", {}, el("th", { textContent: short(day) }), ...columns.map(([, cell]) => cell(day)))));
}
