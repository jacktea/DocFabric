import "./setup-dom.ts";
import test from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { act } from "react";
import {
  CONSOLE_THEMES,
  CONSOLE_THEME_ORDER,
  CONSOLE_THEME_STORAGE_KEY,
  DEFAULT_CONSOLE_THEME,
  ThemeProvider,
  applyConsoleTheme,
  isConsoleThemeId,
  isConsoleThemePreference,
  loadConsoleThemePreference,
  resolveConsoleTheme,
  saveConsoleThemePreference,
  useConsoleTheme,
  type ConsoleThemeTokens,
} from "../dist/theme/index.js";
import { mountInDom } from "./dom-harness.ts";

test("consoleThemes: four themes preserve channels and complete semantic status tokens", () => {
  assert.equal(DEFAULT_CONSOLE_THEME, "pine");
  assert.deepEqual(CONSOLE_THEME_ORDER, ["pine", "slate", "warm", "midnight"]);
  assert.equal(CONSOLE_THEMES.pine.appearance, "light");
  assert.equal(CONSOLE_THEMES.midnight.appearance, "dark");

  const tokenKeys: Array<keyof ConsoleThemeTokens> = [
    "surfaceChannels",
    "canvasChannels",
    "sidebarChannels",
    "hoverChannels",
    "lineChannels",
    "controlLineChannels",
    "inkChannels",
    "secondaryChannels",
    "mutedChannels",
    "accentChannels",
    "accentStrongChannels",
    "onAccentChannels",
    "selectedChannels",
    "selectionLineChannels",
  ];

  for (const id of CONSOLE_THEME_ORDER) {
    const theme = CONSOLE_THEMES[id];
    for (const key of tokenKeys) {
      assert.match(theme.tokens[key], /^\d{1,3} \d{1,3} \d{1,3}$/);
    }
    assert.ok(theme.semantic.destructive);
    assert.ok(theme.semantic.success);
    assert.ok(theme.semantic.warning);
    assert.ok(theme.semantic.info);
  }

  assert.equal(isConsoleThemeId("pine"), true);
  assert.equal(isConsoleThemeId("system"), false);
  assert.equal(isConsoleThemePreference("system"), true);
  assert.equal(resolveConsoleTheme("system", false).id, "pine");
  assert.equal(resolveConsoleTheme("system", true).id, "midnight");
});

test("ThemeProvider switches themes, updates :root attributes/tokens, and persists preference", async () => {
  function ThemeProbe() {
    const { preference, resolvedTheme, setPreference } = useConsoleTheme();
    return React.createElement(
      "div",
      null,
      React.createElement(
        "span",
        { "data-testid": "probe-theme" },
        `${preference}:${resolvedTheme.id}:${resolvedTheme.appearance}`,
      ),
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": "set-midnight",
          onClick: () => setPreference("midnight"),
        },
        "Midnight",
      ),
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": "set-warm",
          onClick: () => setPreference("warm"),
        },
        "Warm",
      ),
    );
  }

  const dom = await mountInDom(
    React.createElement(ThemeProvider, null, React.createElement(ThemeProbe)),
  );
  try {
    const probe = () =>
      dom.document.querySelector('[data-testid="probe-theme"]')?.textContent;

    assert.equal(probe(), "pine:pine:light");
    assert.equal(
      dom.document.documentElement.getAttribute("data-console-theme"),
      "pine",
    );
    assert.equal(
      dom.document.documentElement.getAttribute("data-console-appearance"),
      "light",
    );

    const midnightBtn = dom.document.querySelector(
      '[data-testid="set-midnight"]',
    ) as HTMLButtonElement;
    await act(async () => {
      midnightBtn.click();
    });

    assert.equal(probe(), "midnight:midnight:dark");
    assert.equal(
      dom.document.documentElement.getAttribute("data-console-theme"),
      "midnight",
    );
    assert.equal(
      dom.document.documentElement.getAttribute("data-console-appearance"),
      "dark",
    );
    assert.equal(
      dom.window.localStorage.getItem(CONSOLE_THEME_STORAGE_KEY),
      "midnight",
    );
    assert.equal(loadConsoleThemePreference(), "midnight");

    const warmBtn = dom.document.querySelector(
      '[data-testid="set-warm"]',
    ) as HTMLButtonElement;
    await act(async () => {
      warmBtn.click();
    });
    assert.equal(probe(), "warm:warm:light");
    saveConsoleThemePreference("slate");
    assert.equal(loadConsoleThemePreference(), "slate");

    applyConsoleTheme(CONSOLE_THEMES.midnight, dom.container);
    assert.equal(dom.container.getAttribute("data-console-theme"), "midnight");
    assert.equal(
      dom.container.style.getPropertyValue("--success-surface"),
      CONSOLE_THEMES.midnight.semantic.successSurface,
    );
  } finally {
    await dom.cleanup();
  }
});
