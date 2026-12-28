"use strict";
// Everything that differs between the Air, Heat and Water views.
// A level applies up to and including "max". Text on it is black unless "ink" is set.

const KINDS = {
  air: {
    title: "Air",
    scale: "US AQI",
    main: "us_aqi",
    show: (value) => String(Math.round(value)),
    fields: {
      us_aqi: ["US AQI", ""], pm2_5: ["PM2.5", " µg/m³"], pm10: ["PM10", " µg/m³"],
      ozone: ["Ozone", " µg/m³"], nitrogen_dioxide: ["NO₂", " µg/m³"],
    },
    levels: [
      { max: 50, name: "Good", color: "#00e400", advice: "Air is clean. Enjoy the outdoors." },
      { max: 100, name: "Moderate", color: "#ffff00", advice: "Fine for most people. If you are unusually sensitive, take it easier outside." },
      { max: 150, name: "Unhealthy for sensitive groups", color: "#ff7e00", advice: "Children, older adults and people with heart or lung conditions should cut back on long outdoor activity." },
      { max: 200, name: "Unhealthy", color: "#ff0000", advice: "Everyone should cut back on long or heavy outdoor activity." },
      { max: 300, name: "Very unhealthy", color: "#8f3f97", ink: "#fff", advice: "Avoid long or heavy outdoor activity. Sensitive groups should stay indoors." },
      { max: Infinity, name: "Hazardous", color: "#7e0023", ink: "#fff", advice: "Avoid outdoor activity." },
    ],
    charts: [["us_aqi"], ["pm2_5", "pm10"]],
    note: "AQI uses the US scale, not India's. It also covers gases such as ozone, and may not match the PM values shown for the same hour.",
  },
  heat: {
    title: "Heat",
    scale: "Feels like, °C",
    main: "feels_like",
    show: (value) => `${Math.round(value)}°`,
    fields: {
      feels_like: ["Feels like", "°C"], temperature: ["Temperature", "°C"],
      humidity: ["Humidity", "%"], wind: ["Wind", " km/h"],
    },
    levels: [
      { max: 26.9, name: "Below caution level", color: "#fdebdc", advice: "No heat risk expected." },
      { max: 31.9, name: "Caution", color: "#fdbe85", advice: "Long activity in the heat can be tiring. Drink water." },
      { max: 40.9, name: "Extreme caution", color: "#fd8d3c", advice: "Heat cramps and exhaustion are possible. Rest in the shade and drink water." },
      { max: 53.9, name: "Danger", color: "#d94801", advice: "Heat exhaustion is likely with long activity. Avoid the midday sun." },
      { max: Infinity, name: "Extreme danger", color: "#7f2704", ink: "#fff", advice: "Heat stroke is a serious risk. Stay somewhere cool." },
    ],
    charts: [["feels_like", "temperature"]],
    note: "Levels follow the US heat index bands, applied to the model's feels-like temperature.",
  },
  water: {
    title: "Water",
    scale: "Rain today, mm",
    main: "rain_today",
    show: (value) => String(Math.round(value)),
    fields: {
      rain_today: ["Rain today", " mm"], rain_past_7_days: ["Past 7 days", " mm"],
      rain_next_3_days: ["Next 3 days", " mm"], wettest_next_day: ["Wettest day ahead", " mm"],
    },
    levels: [
      { max: 0.09, name: "No rain", color: "#eef3f8", advice: "No rain expected today." },
      { max: 64.4, name: "Light to moderate rain", color: "#9dc8f7", advice: "Some rain today." },
      { max: 115.5, name: "Heavy rain", color: "#519ced", advice: "Waterlogging is possible. Allow extra travel time." },
      { max: 204.4, name: "Very heavy rain", color: "#1b64be", ink: "#fff", advice: "Flooding is possible in low areas. Follow local warnings." },
      { max: Infinity, name: "Extremely heavy rain", color: "#0a2f61", ink: "#fff", advice: "Flooding is likely. Follow official warnings." },
    ],
    charts: [["rain_past_7_days"]],
    note: "This is rainfall, not reservoir or river level: we do not have a level source connected yet. Rain today covers the whole day, including hours still to come. Bands follow India Meteorological Department categories.",
  },
};
