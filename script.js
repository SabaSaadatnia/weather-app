"use strict";

(() => {
  const missingValue = "—";
  const number = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat("fa-IR", { style: "percent" });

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

  // Map the assignment's weather codes to a Persian description and symbol.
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

  // Keep the view independent of upstream field names.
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

    // Request current readings in metric units for the selected city.
    async forecast({ latitude, longitude }) {
      return await requestJson("https://api.open-meteo.com/v1/forecast", {
        latitude,
        longitude,
        current: "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code",
        timezone: "auto",
        temperature_unit: "celsius",
        wind_speed_unit: "kmh",
      });
    },
  };

  // Normalize the readings returned for the selected city.
  function toWeather(data) {
    const { current } = data ?? {};
    if (!current) throw new Error("Incomplete forecast response");
    return {
      current: {
        temperature: current.temperature_2m,
        feelsLike: current.apparent_temperature,
        humidity: current.relative_humidity_2m,
        wind: current.wind_speed_10m,
        code: current.weather_code,
      },
    };
  }

  // Normalize the live forecast before handing it to the controller.
  async function lookupForecast(city) {
    return toWeather(await api.forecast(city));
  }

  // Format metric values independently from DOM rendering.
  function numericText(value, suffix) {
    return Number.isFinite(value) ? `${number.format(value)} ${suffix}` : missingValue;
  }

  // Keep percentage punctuation and digits in the Persian locale.
  function percentText(value) {
    return Number.isFinite(value) ? percent.format(value / 100) : missingValue;
  }

  // Build plain text nodes for localized values and untrusted service labels.
  function element(tag, value) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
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
    const status = page.querySelector("#status");
    const matches = page.querySelector("#matches");
    const matchesList = page.querySelector("#matches-list");
    const currentCard = page.querySelector("#current-card");
    const cityName = page.querySelector("#weather-city");
    const icon = page.querySelector("#current-icon");
    const description = page.querySelector("#current-description");
    const temperature = page.querySelector("#current-temperature");
    const details = page.querySelector("#current-details");

    return {
      // Use native form submission for both Enter and button activation.
      onSearch(search) {
        form.addEventListener("submit", (event) => {
          // Preserve the page and hand the trimmed input to the controller.
          event.preventDefault();
          void search(input.value.trim());
        });
      },

      // Place request and validation feedback in the live page region.
      message(text, kind = "info") {
        status.textContent = text;
        status.dataset.kind = kind;
      },

      // Prevent repeated activation while an API call is pending.
      setBusy(busy) {
        searchButton.disabled = busy;
        for (const button of page.querySelectorAll("#matches-list button")) {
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

      // Clear the previous city's cards while a valid new lookup runs.
      hideWeather() {
        currentCard.hidden = true;
      },

      // Render the selected city and its current weather.
      showWeather(city, weather) {
        const { current } = weather;
        const condition = conditionFor(current.code);
        setLocationText(cityName, [city.name, city.country]);
        icon.textContent = condition.icon;
        description.textContent = condition.text;
        temperature.textContent = numericText(current.temperature, "°C");
        details.replaceChildren(
          metric("دمای احساسی", numericText(current.feelsLike, "°C"), "ltr"),
          metric("رطوبت", percentText(current.humidity)),
          metric("سرعت باد", numericText(current.wind, "کیلومتر بر ساعت")),
        );
        currentCard.hidden = false;
      },

      // Restore keyboard context after a selected city button disappears.
      focusWeather() {
        cityName.focus();
      },
    };
  }

  // Coordinate the two requests while keeping their data and DOM behind narrow interfaces.
  function startWeatherApp(view, searchCities, lookupForecast) {
    let busy = false;

    // Keep form and city interactions locked for the whole search or selection.
    function setBusy(value) {
      busy = value;
      view.setBusy(value);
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
      view.showWeather(city, result);
      view.message("");
      return true;
    }

    // Start a city selection independently after a multi-result search.
    async function selectCity(city) {
      if (busy) return;
      setBusy(true);
      view.hideWeather();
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
      view.hideWeather();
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
  }

  startWeatherApp(makeView(document), api.search, lookupForecast);
})();
