// Browser helpers for the P3-T069 S12 console pass: Chromium launch, real
// password login through the production admin bundle, hash navigation, request
// capture, responsive overflow probing and axe scans for pine/midnight themes.
import assert from "node:assert/strict";

import {
  assertAxeZero,
  attachPageDiagnostics,
  measureHorizontalOverflow,
  wait,
} from "../../../../scripts/acceptance-harness.mjs";

export const THEME_STORAGE_KEY = "docfabric:console-theme";

/** @param {{headless?: boolean}} [options] */
export async function launchBrowser(options = {}) {
  const { chromium } = await import("playwright");
  return chromium.launch({ headless: options.headless ?? true });
}

/**
 * Create a context with a fixed console theme and optional viewport.
 * @param {any} browser
 * @param {{theme?: string, viewport?: {width:number,height:number}}} [options]
 */
export async function newContext(browser, options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  await context.addInitScript(
    ({ key, theme }) => {
      try {
        if (window.localStorage.getItem(key) === null)
          window.localStorage.setItem(key, theme);
      } catch {
        // Storage can be unavailable in hardened contexts; the default theme
        // still renders and the probe records the actual document attribute.
      }
    },
    { key: THEME_STORAGE_KEY, theme: options.theme ?? "pine" },
  );
  return context;
}

/**
 * Log in through the real console form. The caller must already have cleared
 * `must_change_password` in the database.
 * @param {any} page
 * @param {string} coreOrigin
 * @param {string} identifier
 * @param {string} password
 */
export async function loginViaUi(page, coreOrigin, identifier, password) {
  await page.goto(`${coreOrigin}/admin/#/login`);
  await page.locator("#login-identifier").waitFor({ state: "visible" });
  await page.locator("#login-identifier").fill(identifier);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.waitForFunction(
    () => !window.location.hash.includes("/login") && window.location.hash.length > 1,
    undefined,
    { timeout: 30000 },
  );
}

/**
 * Navigate to an application hash route after login.
 * @param {any} page
 * @param {string} coreOrigin
 * @param {string} hashPath e.g. "/org/notifications"
 */
export async function gotoHash(page, coreOrigin, hashPath) {
  await page.goto(`${coreOrigin}/admin/#${hashPath}`);
}

/**
 * Record every request the page makes; used to prove a member 403 view never
 * touches subscription/SMTP/delivery endpoints.
 * @param {any} page
 */
export function recordRequests(page) {
  /** @type {{url: string, method: string, headers: Record<string,string>, at: string}[]} */
  const entries = [];
  page.on("request", (request) => {
    entries.push({
      url: request.url(),
      method: request.method(),
      headers: request.headers(),
      at: new Date().toISOString(),
    });
  });
  return entries;
}

/**
 * Attach the shared diagnostics collector and return a page-error ledger.
 * @param {any} page
 * @param {string} scene
 * @param {(entry: {scene: string, kind: string, text: string, source?: string}) => void} sink
 */
export function diagnosePage(page, scene, sink) {
  return attachPageDiagnostics(page, {
    sceneName: () => scene,
    // Two anonymous reads are part of the real console boot: /auth/session
    // answers 401 before login, and an Organization without an OIDC provider
    // answers 404 for /identity-provider. They are expected absences, not
    // product failures, and are recorded by the harness instead of failing.
    expectedAbsences: [
      { status: 401, pattern: /\/auth\/session$/ },
      { status: 404, pattern: /\/identity-provider$/ },
      { status: 403, pattern: /\/identity-provider$/, scene: "S12-member" },
      // The intentional 412 conflict scene: the console surfaces it as an
      // inline conflict panel, and Chromium still logs the failed fetch.
      { status: 412, pattern: /\/webhook-subscriptions\//, scene: "S12-admin" },
    ],
    onError: sink,
  });
}

/**
 * Probe one already-rendered page across 1440x900 / 390x844 and pine/midnight.
 * Each combination re-applies the theme through localStorage, reloads, and
 * waits for the caller-supplied readiness predicate before measuring.
 * @param {any} page
 * @param {{
 *   label: string,
 *   AxeBuilder: any,
 *   ready: () => Promise<void>,
 *   viewports?: {name:string,width:number,height:number}[],
 *   themes?: string[],
 *   rootSelector?: string|null
 * }} options
 */
export async function probeResponsiveAxe(page, options) {
  const viewports = options.viewports ?? [
    { name: "desktop", width: 1440, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ];
  const themes = options.themes ?? ["pine", "midnight"];
  const results = [];
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const theme of themes) {
      await page.evaluate(
        ({ key, value }) => {
          window.localStorage.setItem(key, value);
        },
        { key: THEME_STORAGE_KEY, value: theme },
      );
      await page.reload({ waitUntil: "domcontentloaded" });
      await options.ready();
      await wait(250);
      const appliedTheme = await page.evaluate(
        () => document.documentElement.getAttribute("data-console-theme"),
      );
      assert.equal(appliedTheme, theme, `${options.label}: theme ${theme} not applied`);
      const overflow = await measureHorizontalOverflow(
        page,
        options.rootSelector ?? null,
      );
      assert.equal(
        overflow.documentOverflowPx,
        0,
        `${options.label} (${viewport.name}/${theme}) horizontal overflow: ${JSON.stringify(overflow)}`,
      );
      assert.equal(
        overflow.rootOverflowPx,
        0,
        `${options.label} (${viewport.name}/${theme}) root overflow: ${JSON.stringify(overflow)}`,
      );
      const axe = await assertAxeZero(
        page,
        `${options.label} (${viewport.name}/${theme})`,
        { AxeBuilder: options.AxeBuilder },
      );
      results.push({ viewport: viewport.name, theme, overflow, axe });
    }
  }
  return results;
}

/**
 * Press Tab until the active element satisfies `predicate` (bounded loop).
 * @param {any} page
 * @param {(element: {tag: string, text: string, ariaLabel: string}) => boolean} predicate
 * @param {number} [limit]
 */
export async function tabUntil(page, predicate, limit = 80) {
  for (let index = 0; index < limit; index += 1) {
    await page.keyboard.press("Tab");
    await wait(30);
    const element = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        tag: active?.tagName.toLowerCase() ?? "",
        text: (active?.textContent ?? "").trim().slice(0, 80),
        ariaLabel: active?.getAttribute("aria-label") ?? "",
        role: active?.getAttribute("role") ?? "",
      };
    });
    if (predicate(element)) return element;
  }
  throw new Error("Tab traversal did not reach the expected control");
}

/**
 * @param {any} page
 * @param {string} selector
 */
export async function waitVisible(page, selector, timeout = 30000) {
  await page.locator(selector).first().waitFor({ state: "visible", timeout });
}
