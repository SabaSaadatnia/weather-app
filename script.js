"use strict";

(() => {
  // Resolve the fixed markup once and expose the operations used by the controller.
  function makeView(page) {
    const form = page.querySelector("#city-form");
    const input = page.querySelector("#city-input");
    const status = page.querySelector("#status");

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

      // Highlight missing input and return keyboard focus to the field.
      setInvalid(invalid) {
        if (invalid) {
          input.setAttribute("aria-invalid", "true");
          input.focus();
        } else {
          input.removeAttribute("aria-invalid");
        }
      },
    };
  }

  // Connect form validation to the page feedback.
  function startWeatherApp(view) {
    // Print the non-blank name and explain how to correct an empty submission.
    function search(name) {
      view.setInvalid(!name);
      view.message(name || "نام شهر را وارد کنید.", name ? "info" : "error");
    }

    view.onSearch(search);
  }

  startWeatherApp(makeView(document));
})();
