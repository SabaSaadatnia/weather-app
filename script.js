"use strict";

(() => {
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
  };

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

      // Show the location associated with the selected coordinates.
      showWeather(city) {
        setLocationText(cityName, [city.name, city.country]);
        currentCard.hidden = false;
      },

      // Restore keyboard context after a selected city button disappears.
      focusWeather() {
        cityName.focus();
      },
    };
  }

  // Connect city lookups to the page.
  function startWeatherApp(view, searchCities) {
    let busy = false;

    // Keep form and city interactions locked for the whole search or selection.
    function setBusy(value) {
      busy = value;
      view.setBusy(value);
    }

    // Show the selected location and restore focus after a match button disappears.
    function selectCity(city) {
      if (busy) return;
      view.showWeather(city);
      view.showMatches([]);
      view.focusWeather();
    }

    // Validate input and look up matching cities.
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
          view.showWeather(cities[0]);
          view.message("");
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

  startWeatherApp(makeView(document), api.search);
})();
