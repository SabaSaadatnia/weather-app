"use strict";

(() => {
  const dayCount = 7;
  const cacheLifetime = 30 * 60 * 1000;
  const minute = 60 * 1000;
  const recentLimit = 5;
  const recentKey = "weather.recent.v1";
  const unitKey = "weather.unit.v1";
  const missingValue = "—";
  const number = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat("fa-IR", { style: "percent" });
  const weekday = new Intl.DateTimeFormat("fa-IR", { weekday: "long", timeZone: "UTC" });

  const conditions = [
    { codes: [0], text: "صاف", icon: "☀️" },
    { codes: [1, 2], text: "کمی ابری", icon: "🌤️" },
    { codes: [3], text: "ابری", icon: "☁️" },
    { codes: [45, 48], text: "مه", icon: "🌫️" },
    { codes: [51, 53, 55, 56, 57], text: "نم‌نم باران", icon: "🌦️" },
    { codes: [61, 63, 65, 66, 67], text: "باران", icon: "🌧️" },
    { codes: [71, 73, 75, 77], text: "برف", icon: "❄️" },
    { codes: [80, 81, 82], text: "رگبار باران", icon: "🌧️" },
    { codes: [85, 86], text: "رگبار برف", icon: "🌨️" },
    { codes: [95, 96, 99], text: "رعد و برق", icon: "⛈️" },
  ];

  // Share the assignment's weather code mapping across both weather views.
  function conditionFor(code) {
    return conditions.find((condition) => condition.codes.includes(code))
      ?? { text: "نامشخص", icon: "❔" };
  }

  // Honor the HTTP status before reading an Open-Meteo JSON response.
  async function requestJson(endpoint, params) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams(params).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  }

  // Keep the shared view and cache independent of upstream field names.
  function toCity(result) {
    const { name, admin1, country, latitude, longitude } = result ?? {};
    if (typeof name !== "string" || !name.trim()) return null;
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90) return null;
    if (!Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
    return {
      name,
      region: typeof admin1 === "string" && admin1.trim() ? admin1 : "استان نامشخص",
      country: typeof country === "string" && country.trim() ? country : "کشور نامشخص",
      latitude,
      longitude,
    };
  }

  const api = {
    // Search up to five Persian-localized matches, including English queries.
    async search(name) {
      const data = await requestJson("https://geocoding-api.open-meteo.com/v1/search", {
        name,
        count: 5,
        language: "fa",
      });
      if (data?.results === undefined && data && !data.error) return [];
      if (!Array.isArray(data?.results)) throw new Error("Invalid city response");
      return data.results.slice(0, 5).map(toCity).filter(Boolean);
    },

    // Request metric units and a full week in the selected city's timezone.
    async forecast({ latitude, longitude }) {
      return await requestJson("https://api.open-meteo.com/v1/forecast", {
        latitude,
        longitude,
        current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day",
        daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
        timezone: "auto",
        forecast_days: dayCount,
        temperature_unit: "celsius",
        wind_speed_unit: "kmh",
      });
    },
  };

  // Convert aligned daily arrays to records and reject structurally incomplete forecasts.
  function toWeather(data) {
    const { current, daily } = data ?? {};
    const dailyFields = ["time", "weather_code", "temperature_2m_max", "temperature_2m_min",
      "precipitation_probability_max"];
    if (!current || ![0, 1].includes(current.is_day) || !daily
        || !dailyFields.every((field) => Array.isArray(daily[field]) && daily[field].length === dayCount)) {
      throw new Error("Incomplete forecast response");
    }
    return {
      current: {
        temperature: current.temperature_2m,
        feelsLike: current.apparent_temperature,
        humidity: current.relative_humidity_2m,
        wind: current.wind_speed_10m,
        code: current.weather_code,
        isNight: current.is_day === 0,
      },
      days: daily.time.map((date, index) => {
        // Interpret the city’s calendar date without shifting it into the visitor’s timezone.
        if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          throw new Error("Invalid forecast date");
        }
        const utcDate = new Date(`${date}T00:00:00Z`);
        if (!Number.isFinite(utcDate.getTime()) || utcDate.toISOString().slice(0, 10) !== date) {
          throw new Error("Invalid forecast date");
        }
        return {
          date,
          label: index === 0 ? "امروز" : weekday.format(utcDate),
          code: daily.weather_code[index],
          high: daily.temperature_2m_max[index],
          low: daily.temperature_2m_min[index],
          precipitation: daily.precipitation_probability_max[index],
        };
      }),
    };
  }

  // Persist JSON opportunistically so denied or full browser storage cannot prevent lookup.
  const storage = {
    // Treat unreadable or malformed saved JSON as absent.
    read(key) {
      try {
        return JSON.parse(window.localStorage.getItem(key));
      } catch {
        return null;
      }
    },

    // Leave working in-memory data available even when a write fails.
    write(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // Storage can be disabled or exceed quota.
      }
    },
  };

  // Use exact geocoded coordinates to share forecasts between spellings.
  function cityKey({ latitude, longitude }) {
    return `${latitude},${longitude}`;
  }

  // Store display preferences independently from forecast freshness.
  function makePreferences(store) {
    return {
      // Use Celsius until the user saves a Fahrenheit preference.
      readUnit() {
        return store.read(unitKey) === "fahrenheit" ? "fahrenheit" : "celsius";
      },

      // Persist the display unit without changing any weather data.
      saveUnit(unit) {
        store.write(unitKey, unit);
      },

      // Recover valid city records from the bounded recent list.
      readRecent() {
        const saved = store.read(recentKey);
        if (!Array.isArray(saved)) return [];
        return saved.slice(0, recentLimit).map((city) => toCity({ ...city, admin1: city?.region })).filter(Boolean);
      },

      // Keep one entry per location with the latest viewed city at the front.
      remember(cities, city) {
        const others = cities.filter((previous) => cityKey(previous) !== cityKey(city));
        const updated = [city, ...others].slice(0, recentLimit);
        store.write(recentKey, updated);
        return updated;
      },
    };
  }

  // Validate persisted cache content before it can reach the view.
  function readForecastCache(store, key, now) {
    const entry = store.read(key);
    if (!Number.isFinite(entry?.receivedAt) || entry.receivedAt > now) return null;
    try {
      return { weather: toWeather(entry.data), age: now - entry.receivedAt };
    } catch {
      return null;
    }
  }

  // Compose the forecast transport, cache and clock behind one lookup.
  function makeForecastLookup(client, store, now) {
    return async (city) => {
      // A fresh cache hit skips only the forecast request.
      const key = `weather.forecast.v1:${cityKey(city)}`;
      const cached = readForecastCache(store, key, now());
      if (cached && cached.age < cacheLifetime) return { ...cached, source: "cache" };

      try {
        const data = await client.forecast(city);
        const receivedAt = now();
        const weather = toWeather(data);
        store.write(key, { receivedAt, data });
        return { weather, source: "live" };
      } catch (error) {
        if (cached) return { ...cached, source: "stale" };
        throw error;
      }
    };
  }

  // Format metric values independently from DOM rendering.
  function numericText(value, suffix) {
    return Number.isFinite(value) ? `${number.format(value)} ${suffix}` : missingValue;
  }

  // Convert Celsius only for display so switching units preserves source precision.
  function temperatureText(celsius, unit) {
    if (!Number.isFinite(celsius)) return missingValue;
    return unit === "fahrenheit" ? numericText(celsius * 9 / 5 + 32, "°F") : numericText(celsius, "°C");
  }

  // Keep percentage punctuation and digits in the Persian locale.
  function percentText(value) {
    return Number.isFinite(value) ? percent.format(value / 100) : missingValue;
  }

  // Build plain text nodes for localized values and untrusted service labels.
  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  // Isolate mixed-direction city names and measurement text.
  function isolated(value, direction = "auto") {
    const node = element("bdi", value);
    node.dir = direction;
    return node;
  }

  // Use one punctuation pattern for location fields throughout the interface.
  function setLocationText(node, parts) {
    node.replaceChildren();
    for (const part of parts) {
      if (node.childNodes.length) node.append("، ");
      node.append(isolated(part));
    }
  }

  // Build a semantic label/value pair for a definition list.
  function metric(label, value, direction) {
    const group = element("div");
    const description = element("dd");
    description.append(isolated(value, direction));
    group.append(element("dt", label), description);
    return group;
  }

  // Build one dated daily card from the normalized forecast record.
  function forecastCard(day, unit) {
    const card = element("li");
    const heading = element("h3");
    const date = element("time", day.label);
    date.dateTime = day.date;
    heading.append(date);

    const condition = conditionFor(day.code);
    const conditionLabel = element("p", undefined, "condition");
    const icon = element("span", condition.icon, "weather-icon");
    icon.setAttribute("aria-hidden", "true");
    conditionLabel.append(icon, element("span", condition.text));

    const details = element("dl");
    details.append(
      metric("بیشینه", temperatureText(day.high, unit), "ltr"),
      metric("کمینه", temperatureText(day.low, unit), "ltr"),
      metric("بارش", percentText(day.precipitation)),
    );
    card.append(heading, conditionLabel, details);
    return card;
  }

  // Bind a location button without exposing geocoding or forecast logic to the DOM.
  function cityButton(city, parts, select, disabled) {
    const item = element("li");
    const button = element("button");
    button.type = "button";
    button.disabled = disabled;
    setLocationText(button, parts);
    button.addEventListener("click", () => {
      // Send the full city record, including its original coordinates.
      void select(city);
    });
    item.append(button);
    return item;
  }

  // Resolve the fixed markup once and expose the operations used by the controller.
  function makeView(page) {
    const form = page.querySelector("#city-form");
    const input = page.querySelector("#city-input");
    const searchButton = page.querySelector("#search-button");
    const unitButton = page.querySelector("#unit-button");
    const status = page.querySelector("#status");
    const recent = page.querySelector("#recent");
    const recentList = page.querySelector("#recent-list");
    const matches = page.querySelector("#matches");
    const matchesList = page.querySelector("#matches-list");
    const currentCard = page.querySelector("#current-card");
    const cityName = page.querySelector("#weather-city");
    const icon = page.querySelector("#current-icon");
    const description = page.querySelector("#current-description");
    const temperature = page.querySelector("#current-temperature");
    const details = page.querySelector("#current-details");
    const weatherSource = page.querySelector("#weather-source");
    const forecast = page.querySelector("#forecast");
    const forecastList = page.querySelector("#forecast-list");

    return {
      // Use native form submission for both Enter and button activation.
      onSearch(search) {
        form.addEventListener("submit", (event) => {
          // Preserve the page and hand the trimmed input to the controller.
          event.preventDefault();
          void search(input.value.trim());
        });
      },

      // Relay the unit button's native click or keyboard activation.
      onUnitChange(change) {
        unitButton.addEventListener("click", change);
      },

      // Show the saved unit through the native toggle state and CSS.
      setUnit(unit) {
        unitButton.setAttribute("aria-pressed", String(unit === "fahrenheit"));
      },

      // Place request and validation feedback in the live page region.
      message(text, kind = "info") {
        status.textContent = text;
        status.dataset.kind = kind;
      },

      // Keep cache information attached to the forecast it describes.
      showSource(text, kind = "info") {
        weatherSource.textContent = text;
        weatherSource.dataset.kind = kind;
      },

      // Prevent repeated activation while an API call is pending.
      setBusy(busy) {
        searchButton.disabled = busy;
        for (const button of page.querySelectorAll("#matches-list button, #recent-list button")) {
          button.disabled = busy;
        }
      },

      // Highlight missing input and return keyboard focus to the field.
      setInvalid(invalid) {
        if (invalid) {
          input.setAttribute("aria-invalid", "true");
          input.focus();
        } else {
          input.removeAttribute("aria-invalid");
        }
      },

      // Show a native button for each valid city when selection is required.
      showMatches(cities, select) {
        const rows = cities.map((city) =>
          cityButton(city, [city.name, city.region, city.country], select, searchButton.disabled));
        matchesList.replaceChildren(...rows);
        matches.hidden = rows.length === 0;
      },

      // Add a province and country when recent entries share a name.
      showRecent(cities, select) {
        const rows = cities.map((city) => {
          const sharedName = cities.some((other) => other !== city && other.name === city.name);
          const parts = sharedName ? [city.name, city.region, city.country] : [city.name];
          return cityButton(city, parts, select, searchButton.disabled);
        });
        recentList.replaceChildren(...rows);
        recent.hidden = rows.length === 0;
      },

      // Clear the previous city's cards while a valid new lookup runs.
      hideWeather() {
        currentCard.hidden = true;
        forecast.hidden = true;
      },

      // Render a city and its complete forecast using the shared condition mapping.
      showWeather(city, weather, unit) {
        const { current, days } = weather;
        const condition = conditionFor(current.code);
        setLocationText(cityName, [city.name, city.country]);
        icon.textContent = current.isNight && current.code === 0 ? "🌙" : condition.icon;
        description.textContent = condition.text;
        temperature.textContent = temperatureText(current.temperature, unit);
        details.replaceChildren(
          metric("دمای احساسی", temperatureText(current.feelsLike, unit), "ltr"),
          metric("رطوبت", percentText(current.humidity)),
          metric("سرعت باد", numericText(current.wind, "کیلومتر بر ساعت")),
        );
        forecastList.replaceChildren(...days.map((day) => forecastCard(day, unit)));
        currentCard.classList.toggle("is-night", current.isNight);
        currentCard.hidden = false;
        forecast.hidden = false;
      },

      // Restore keyboard context after a selected city button disappears.
      focusWeather() {
        cityName.focus();
      },
    };
  }

  // Coordinate the two requests while keeping their data and DOM behind narrow interfaces.
  function startWeatherApp(view, searchCities, lookupForecast, preferences) {
    let busy = false;
    let displayed = null;
    let unit = preferences.readUnit();
    let recentCities = preferences.readRecent();

    // Keep form and city interactions locked for the whole search or selection.
    function setBusy(value) {
      busy = value;
      view.setBusy(value);
    }

    // Clear the displayed city before starting a different lookup.
    function clearWeather() {
      displayed = null;
      view.hideWeather();
    }

    // Repaint the visible data when the user changes units, with no requests.
    function changeUnit() {
      unit = unit === "celsius" ? "fahrenheit" : "celsius";
      preferences.saveUnit(unit);
      view.setUnit(unit);
      if (displayed) view.showWeather(displayed.city, displayed.weather, unit);
    }

    // Explain the age of saved data and call out a failed live refresh.
    function reportSource({ source, age }) {
      view.message("");
      if (source === "live") {
        view.showSource("");
        return;
      }
      const minutes = number.format(Math.floor(age / minute));
      if (source === "stale") {
        view.showSource(`دادهٔ قدیمی (${minutes} دقیقه پیش). دریافت وضعیت تازهٔ هوا انجام نشد.`, "warning");
      } else {
        view.showSource(`داده از حافظهٔ موقت آمده و ${minutes} دقیقه پیش دریافت شده است.`);
      }
    }

    // Load a forecast within an interaction that already holds the busy state.
    async function showCity(city) {
      view.message("در حال دریافت وضعیت هوا…");
      let result;
      try {
        result = await lookupForecast(city);
      } catch {
        view.message("دریافت وضعیت هوا انجام نشد. دوباره تلاش کنید.", "error");
        return false;
      }
      displayed = { city, weather: result.weather };
      view.showWeather(city, result.weather, unit);
      reportSource(result);
      recentCities = preferences.remember(recentCities, city);
      view.showRecent(recentCities, selectCity);
      return true;
    }

    // Start a city selection independently after a multi-result search.
    async function selectCity(city) {
      if (busy) return;
      setBusy(true);
      clearWeather();
      try {
        if (await showCity(city)) {
          view.showMatches([]);
          view.focusWeather();
        }
      } finally {
        setBusy(false);
      }
    }

    // Handle validation, city disambiguation and single-result weather lookup.
    async function search(name) {
      if (busy) return;
      view.showMatches([]);
      view.setInvalid(!name);
      if (!name) {
        view.message("نام شهر را وارد کنید.", "error");
        return;
      }

      setBusy(true);
      clearWeather();
      view.message("در حال جست‌وجوی شهر…");
      try {
        const cities = await searchCities(name);
        if (cities.length === 0) {
          view.message("شهری با این نام پیدا نشد.", "error");
        } else if (cities.length === 1) {
          await showCity(cities[0]);
        } else {
          view.showMatches(cities, selectCity);
          view.message("");
        }
      } catch {
        view.message("جست‌وجوی شهر انجام نشد. دوباره تلاش کنید.", "error");
      } finally {
        setBusy(false);
      }
    }

    view.onSearch(search);
    view.onUnitChange(changeUnit);
    view.setUnit(unit);
    view.showRecent(recentCities, selectCity);
  }

  startWeatherApp(makeView(document), api.search, makeForecastLookup(api, storage, Date.now), makePreferences(storage));
})();
