// Add Gate probes to the frozen management journey in an isolated source copy.
// Only the test harness is extended. The built UI and Core stay unchanged.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

assert(!existsSync(".git"), "Run in the isolated source copy");
const original = readFileSync("scripts/faq-management-core.mjs", "utf8");
const digest = createHash("sha256").update(original).digest("hex");
assert.equal(
  digest,
  "83341ea97f7e3b8e4809090c52b6fb16c2c7e8d640825189ff92e0ddd948bbca",
);

function insertBefore(source, marker, content) {
  assert.equal(
    source.split(marker).length,
    2,
    `Expected one marker: ${marker}`,
  );
  return source.replace(marker, content + "\n" + marker);
}

let journey = original
  .replace(
    'adminSourcesMode ? "P5-T004-admin" : "P5-T003-core"',
    '"P5-EXIT-admin"',
  )
  .replace('"P5-T003-core-report.json"', '"P5-EXIT-admin-report.json"');

journey = insertBefore(
  journey,
  '  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);\n  await page.getByRole("button", { name: "连接并加载", exact: true }).click();\n  await page.getByText("尚无 FAQ", { exact: true }).waitFor();',
  `
  // Hold the first authenticated list request, then fail transport once.
  const listUrl = /\\/api\\/v1\\/projects\\/[^/]+\\/faqs(?:\\?|$)/;
  let releaseList;
  const listGate = new Promise((release) => { releaseList = release; });
  const interruptList = async (route) => {
    await listGate;
    await route.abort("failed");
  };
  await page.route(listUrl, interruptList, { times: 1 });
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.getByLabel("正在加载 FAQ…", { exact: true }).waitFor();
  await screenshot("loading");
  releaseList();
  await page.getByText("无法加载 FAQ 列表", { exact: true }).waitFor();
  await screenshot("error");
  await page.getByRole("button", { name: "重试加载", exact: true }).click();
  markPass("FAQ loading held in flight, transport error surfaced, retry uses real Core.");
  // The stock journey now checks the resulting genuine empty state.
`,
);
// Replace the stock submit since the probe already connected and retried.
journey = journey.replace(
  '  // The stock journey now checks the resulting genuine empty state.\n\n  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);\n  await page.getByRole("button", { name: "连接并加载", exact: true }).click();',
  "  // The stock journey now checks the resulting genuine empty state.",
);

journey = insertBefore(
  journey,
  "  // ---- 4. 编辑 + 真实 WorkingCopy 保存 + 刷新持久 ----",
  `
  const draftUrl = /\\/api\\/v1\\/faqs\\/[^/]+\\/draft(?:\\?|$)/;
  const localQuestion = "保留本地冲突验证";
  const remoteQuestion = "并发会话已保存";
  const compete = async (route) => {
    const request = route.request();
    const competing = await contractFetch(request.url(), {
      method: "PUT",
      headers: Object.fromEntries(
        Object.entries(await request.allHeaders()).filter(([key]) =>
          ["authorization", "if-match", "content-type", "accept"].includes(key),
        ),
      ),
      body: JSON.stringify({ ...request.postDataJSON(), question: remoteQuestion }),
    });
    assert.equal(competing.status, 200, await competing.text());
    await route.continue();
  };
  await page.route(draftUrl, compete, { times: 1 });
  const rejected = page.waitForResponse((response) =>
    draftUrl.test(response.url()) && response.request().method() === "PUT" && response.status() === 412,
  );
  const question = page.getByLabel("FAQ 问题");
  await question.fill(localQuestion);
  const problem = await (await rejected).json();
  assert.equal(problem.code, "FAQ_CONFLICT");
  const dialog = page.getByRole("dialog", { name: "保存冲突" });
  await dialog.getByText("Q: " + remoteQuestion, { exact: true }).waitFor();
  assert.equal(await question.inputValue(), localQuestion);
  await screenshot("save-conflict");
  const recovered = page.waitForResponse((response) =>
    draftUrl.test(response.url()) && response.request().method() === "PUT" && response.status() === 200,
  );
  await dialog.getByRole("button", { name: "保留本地（覆盖服务器草稿）" }).click();
  assert.equal((await (await recovered).json()).question, localQuestion);
  await dialog.waitFor({ state: "hidden" });
  markPass("A competing real save caused 412 FAQ_CONFLICT; dialog kept local text and saved it with the current ETag.");
`,
);

const temporary = resolve("scripts/.p5-exit-admin-journey.mjs");
writeFileSync(temporary, journey, { flag: "wx" });
try {
  const result = spawnSync(process.execPath, [temporary], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  unlinkSync(temporary);
}
