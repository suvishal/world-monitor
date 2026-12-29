"use strict";
// Shown while live readings load. Each fact was checked against the source it links to.

const FACTS = [
  ["Cherrapunji got 2,493 mm of rain in two days in June 1995. No place on record has had more in 48 hours.", "Guinness World Records", "https://www.guinnessworldrecords.com/world-records/510335-greatest-rainfall-in-48-hours"],
  ["Mawsynram in Meghalaya gets about 12 metres of rain in an average year. It is often called the wettest place on Earth.", "BBC Science Focus", "https://www.sciencefocus.com/planet-earth/where-is-the-rainiest-place-on-earth"],
  ["India's highest recorded temperature is 51.0°C, in Phalodi, Rajasthan, on 19 May 2016.", "World Weather Attribution", "https://www.worldweatherattribution.org/india-heat-wave-2016/"],
  ["A human hair is about 30 times wider than the largest PM2.5 particle.", "US EPA", "https://www.epa.gov/pm-pollution/particulate-matter-pm-basics"],
  ["Raindrops are not shaped like tears. Bigger ones look more like the top of a burger bun.", "USGS", "https://www.usgs.gov/water-science-school/science/are-raindrops-shaped-teardrops"],
  ["The smell of rain got its name, petrichor, in 1964. Indian perfumers were already bottling it as matti ka attar.", "CSIRO", "https://www.csiro.au/en/news/all/articles/2015/march/the-smell-of-rain-how-our-scientists-invented-a-new-word"],
  ["On 26 July 2005, Mumbai got 944 mm of rain in 24 hours, a record for the city.", "NOAA", "https://www.ncei.noaa.gov/sotc/hazards/200507"],
  ["Lightning can heat the air around it to about 28,000°C. That is around five times hotter than the surface of the Sun.", "US National Weather Service", "https://www.weather.gov/safety/lightning-temperature"],
  ["About three quarters of India's yearly rain falls in just four months, from June to September.", "Ministry of Earth Sciences", "https://pib.gov.in/PressReleasePage.aspx?PRID=2131731"],
  ["The Chenab rail bridge stands 359 metres above the river. That is 35 metres higher than the Eiffel Tower.", "Business Today", "https://www.businesstoday.in/india/story/higher-than-the-eiffel-tower-built-at-rs-1486-crore-cost-worlds-highest-railway-bridge-over-chenab-inaugurated-479310-2025-06-06"],
  ["Only about 3% of the water on Earth is fresh, and most of that is frozen in glaciers.", "USGS", "https://www.usgs.gov/water-science-school/science/freshwater-lakes-and-rivers-and-water-cycle"],
  ["In Meghalaya, people grow bridges. They guide the roots of living rubber fig trees across rivers.", "UNESCO", "https://whc.unesco.org/en/tentativelists/6606/"],
].map(([text, source, link]) => ({ text, source, link }));
