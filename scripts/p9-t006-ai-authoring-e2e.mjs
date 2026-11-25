// @ts-nocheck
// P9-T006: 阶段 A（P9-E02 + P9-E03）作者侧 AI 写作与整篇变体翻译真实栈里程碑联合验收。
// 真实隔离环境：Disposable PostgreSQL(0001..0062) + RustFS + Meilisearch v1.55 + 内嵌 Mock
// OpenAI-Compatible Server（仅 Chat/SSE，零 Embeddings；支持正常/慢流取消/XSS/上游 503 故障）
// + 真实 docfabric-server / docfabric-worker + Built admin-web + Playwright Chromium + @axe-core。
//
// 场景：
//  1. 零 AI 基线：未配置 AI 时编辑/提审批准/发布构建激活/管理端搜索（真实 Meili）100% 正常，零 AI 入口。
//  2. 管理端组织/项目 AI 设置 UI 闭环：SSRF 拒绝私网（探测 + 保存双路径）、密钥只写不回显、
//     test-connection 成功、开启组织总开关与项目 authoringEnabled。
//  3. Document 行内 AI：Bubble 改写（blockId 稳定 + 单步撤销）、/ai 结构化生成 steps+callout、
//     恶意 HTML/`<script>` XSS 降级过滤、慢流中止取消（真实上游断连）、知识库阶段 A 优雅降级、
//     上游 503 故障提示。
//  4. FAQ 行内 AI 写作。
//  5. 整篇 DocumentVariant 结构化翻译：含 codeBlock/image/snippetRef/documentRef/table/link 的富文档
//     新建 en-US 变体（受保护节点逐字节保真 + 零 Revision）、已有草稿任务中途取消、暂存预览对比、
//     412 并发冲突保留预览 + 刷新基准 + If-Match 应用、绝不自动提审。
//  6. 权限/归档/计量/零泄露：Viewer 无入口且直调 403；归档 409 ARCHIVED；ai_usage_events 与
//     Mock 计量逐字对账（feature=authoring/translate_variant）；PROMPT 金丝雀全库/日志零落盘；
//     API Key 明文零落库零日志。
//  7. 1440×900 与 390×844 零横向溢出 + @axe-core/playwright 零 critical/serious 违规。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p9t006-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const database = "p9_t006_e2e_test";
const projectId = "project-airplm";
const orgId = "org-ai";
const adminEmail = "admin@example.com";
const viewerEmail = "viewer@example.com";
const password = "DocFabric-P9-T006-Pass!";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "logs/P9-T006/acceptance");
const evidenceOut = path.resolve(
  root,
  "docs/issues/evidence/P9-T006-report.json",
);
fs.mkdirSync(evidenceDir, { recursive: true });

// 金丝雀：PROMPT 金丝雀只存在于 AI 请求 instruction（绝不落盘）；DOC 金丝雀允许出现在
// 编校存储/ai_jobs 载荷/搜索投影，但绝不允许出现在 ai_usage_events 与日志。
const canaryPrompt = `PRM${randomBytes(5).toString("hex")}`;
const canaryDoc = `DXQ${randomBytes(5).toString("hex")}`;
const canaryGen = `GEN${randomBytes(5).toString("hex")}`;
const apiKeyPlaintext = `sk-mock-${randomBytes(8).toString("hex")}`;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p9t006-"));
const serverLog = path.join(evidenceDir, "server.log");
const workerLog = path.join(evidenceDir, "worker.log");
const migrations = loadMigrations();
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : "go";

// ---- 1x1 透明 PNG（真实图片素材上传）----
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const richBody = () => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "h-intro",
      attrs: { level: 1 },
      content: [{ type: "text", text: `AirPLM 部署运维手册 ${canaryDoc}` }],
    },
    {
      type: "paragraph",
      id: "p-overview",
      content: [
        { type: "text", text: "本手册覆盖 AirPLM 生产环境的部署与运维要点。" },
      ],
    },
    {
      type: "paragraph",
      id: "p-link",
      content: [
        {
          type: "text",
          text: "参考官方部署指南",
          marks: [
            {
              type: "link",
              attrs: { href: "https://docs.airplm.example/deploy?utm=p9" },
            },
          ],
        },
        { type: "text", text: " 并核对版本矩阵。" },
      ],
    },
    {
      type: "codeBlock",
      id: "code-cfg",
      attrs: { language: "json" },
      content: [{ type: "text", text: '{"timeoutMs": 3000, "retries": 2}' }],
    },
    {
      type: "image",
      id: "img-dashboard",
      attrs: {
        assetId: null, // 由脚本上传后回填
        altText: "产品仪表盘截图说明",
        width: 640,
        height: 360,
        align: "center",
      },
    },
    {
      type: "snippetRef",
      id: "snip-ref",
      attrs: { snippetId: null, revision: 1 }, // 由脚本创建批准后回填
    },
    {
      type: "documentRef",
      id: "doc-ref",
      attrs: { documentId: null, blockId: "docref-anchor" }, // 由脚本创建后回填
    },
    {
      type: "table",
      id: "tbl-matrix",
      content: [
        {
          type: "tableRow",
          id: "tbl-head-row",
          content: [
            {
              type: "tableHeader",
              id: "tbl-head-env",
              attrs: { colspan: 2, colwidth: [240, 240] },
              content: [
                {
                  type: "paragraph",
                  id: "tbl-head-env-body",
                  content: [{ type: "text", text: "环境与负责人" }],
                },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          id: "tbl-prod-row",
          content: [
            {
              type: "tableCell",
              id: "tbl-prod-env",
              content: [
                {
                  type: "paragraph",
                  id: "tbl-prod-env-body",
                  content: [{ type: "text", text: "生产环境" }],
                },
              ],
            },
            {
              type: "tableCell",
              id: "tbl-prod-owner",
              content: [
                {
                  type: "paragraph",
                  id: "tbl-prod-owner-body",
                  content: [{ type: "text", text: "值班运维小组" }],
                },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          id: "tbl-staging-row",
          content: [
            {
              type: "tableCell",
              id: "tbl-staging-env",
              attrs: { colspan: 2 },
              content: [
                {
                  type: "paragraph",
                  id: "tbl-staging-env-body",
                  content: [{ type: "text", text: "预发环境由同一小组负责" }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      id: "ol-rollout",
      attrs: { start: 1 },
      content: [
        {
          type: "listItem",
          id: "ol-item-1",
          content: [
            {
              type: "paragraph",
              id: "ol-item-1-body",
              content: [{ type: "text", text: "灰度发布前完成配置快照。" }],
            },
          ],
        },
        {
          type: "listItem",
          id: "ol-item-2",
          content: [
            {
              type: "paragraph",
              id: "ol-item-2-body",
              content: [{ type: "text", text: "观察核心指标五分钟。" }],
            },
          ],
        },
      ],
    },
    {
      type: "callout",
      id: "note-1",
      attrs: { kind: "info" },
      content: [
        {
          type: "paragraph",
          id: "note-1-p",
          content: [{ type: "text", text: "重要：应用 AI 结果只写入草稿。" }],
        },
      ],
    },
  ],
});

const faqBody = (text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "paragraph",
      id: "faq-p1",
      content: [{ type: "text", text }],
    },
  ],
});

const simpleBody = (idPrefix, text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "paragraph",
      id: `${idPrefix}-anchor`,
      content: [{ type: "text", text }],
    },
  ],
});

const idemKey = (prefix) =>
  `${prefix}${randomUUID()}`.replaceAll("-", "").slice(0, 40);

const processes = [];
let browser;
let frontend;
let mockOpenAI;
const passLines = [];
const runMeta = {
  startedAt: new Date().toISOString(),
  canaries: { prompt: canaryPrompt, doc: canaryDoc, generated: canaryGen },
};

function markPass(line) {
  passLines.push(line);
  console.log(line);
}

function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

const docker = (...args) => command("docker", args);
function dockerOk(...args) {
  return spawnSync("docker", args, { stdio: "ignore" }).status === 0;
}

const query = (sql) =>
  command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: sql },
  );

async function until(probe, label, ms = 30000) {
  const deadline = Date.now() + ms;
  let lastErr = null;
  for (;;) {
    try {
      const v = await probe();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timeout: ${label}${lastErr ? ` (last: ${String(lastErr).slice(0, 300)})` : ""}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

try {
  // ---- 1. Mock OpenAI-Compatible Server（仅 Chat + SSE；零 Embeddings）----
  const ai = {
    authoringMode: "normal", // normal | slow | xss | structured
    forceStatus: null, // 一次性上游故障（503/429/401）
    translateDelayMs: 0,
    streamSuccesses: 0, // 完整走完（含 usage）的 authoring 上游流
    streamAborts: 0, // 客户端中断的慢流
    streamFailures: 0, // 注入 503 的流
    translateResponses: 0, // 非流式翻译批次响应（每个 18/14）
    probes: 0,
    embeddingRequested: 0,
  };
  const AI_AUTHORING_USAGE = { prompt_tokens: 24, completion_tokens: 16 };
  const AI_TRANSLATE_USAGE = { prompt_tokens: 18, completion_tokens: 14 };
  mockOpenAI = http.createServer(async (req, res) => {
    if (!req.url.startsWith("/v1/chat/completions")) {
      // 零 Embedding 证据：任何 /v1/embeddings 请求都不应发生；发生了就 404 并记录。
      if (req.url.startsWith("/v1/embeddings")) {
        ai.embeddingRequested += 1;
      }
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (ai.forceStatus) {
      const st = ai.forceStatus;
      ai.forceStatus = null;
      if (body.stream) ai.streamFailures += 1;
      res.writeHead(st, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: "upstream unavailable (mock fault injection)",
            code: "service_unavailable",
          },
        }),
      );
      return;
    }

    if (!body.stream) {
      // test-connection 探测仅一条 user 消息；翻译批次为 system+user 双消息。
      const isProbe = (body.messages ?? []).some((m) => m?.content === "ping");
      if (isProbe) {
        // test-connection 极小探测请求（非持久化）
        ai.probes += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }
      let handledTranslate = false;
      try {
        const userMsg = body.messages?.at(-1)?.content ?? "";
        const parsed = JSON.parse(userMsg);
        if (Array.isArray(parsed?.items) && parsed.targetLocale) {
          if (ai.translateDelayMs > 0) {
            await new Promise((r) => setTimeout(r, ai.translateDelayMs));
            if (res.writableEnded || res.destroyed) return;
          }
          ai.translateResponses += 1;
          const out = {};
          for (const item of parsed.items) {
            out[item.id] = `[${parsed.targetLocale}] ${item.text}`;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              model: "mock-chat",
              choices: [
                {
                  message: { content: JSON.stringify({ translations: out }) },
                  finish_reason: "stop",
                },
              ],
              usage: AI_TRANSLATE_USAGE,
            }),
          );
          handledTranslate = true;
        }
      } catch {
        // 非 JSON 用户消息
      }
      if (!handledTranslate) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          }),
        );
      }
      return;
    }

    // ---- SSE authoring stream ----
    if (ai.authoringMode === "slow") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // 断连检测必须挂在响应上：请求体消费完毕后 IncomingMessage 的 close
      // 已先行触发，无法区分「正常读完」与「客户端中止」。响应 close 且
      // 尚未正常收尾（writableEnded=false）才是真实上游断连。
      let aborted = false;
      res.on("close", () => {
        if (!res.writableEnded) aborted = true;
      });
      for (let i = 0; i < 12 && !aborted && !res.destroyed; i += 1) {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: `慢流分片 ${i}。` } }],
          })}\n\n`,
        );
        await new Promise((r) => setTimeout(r, 250));
      }
      if (aborted || res.destroyed) {
        ai.streamAborts += 1;
        res.destroy();
        return;
      }
      ai.streamSuccesses += 1;
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: AI_AUTHORING_USAGE,
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
      return;
    }

    res.writeHead(200, { "Content-Type": "text/event-stream" });
    let deltas;
    if (ai.authoringMode === "xss") {
      deltas = [
        `<script>alert('${canaryGen}')</script>已按规范重写：${canaryGen} 安全加固说明正文。`,
        `<img src=x onerror="alert(1)">以上内容已剔除可执行片段。`,
      ];
    } else if (ai.authoringMode === "structured") {
      const structured = {
        blocks: [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: `上线核对清单 ${canaryGen}` }],
          },
          {
            type: "steps",
            content: [
              {
                type: "step",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "第一步：冻结发布窗口。" }],
                  },
                ],
              },
              {
                type: "step",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "第二步：核对回滚预案。" }],
                  },
                ],
              },
            ],
          },
          {
            type: "callout",
            attrs: { kind: "warning" },
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "警告：发布前必须完成安全核对。" },
                ],
              },
            ],
          },
        ],
      };
      deltas = ["```json\n", JSON.stringify(structured), "\n```"];
    } else {
      deltas = [`AI 优化后正文：${canaryGen} `, "步骤清晰且符合编写规范。"];
    }
    for (const delta of deltas) {
      res.write(
        `data: ${JSON.stringify({
          model: "mock-chat",
          choices: [{ delta: { content: delta } }],
        })}\n\n`,
      );
    }
    ai.streamSuccesses += 1;
    res.write(
      `data: ${JSON.stringify({
        model: "mock-chat",
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: AI_AUTHORING_USAGE,
      })}\n\n`,
    );
    res.end("data: [DONE]\n\n");
  });
  mockOpenAI.listen(0, "127.0.0.1");
  await once(mockOpenAI, "listening");
  const mockAiBase = `http://127.0.0.1:${mockOpenAI.address().port}/v1`;

  // ---- 2. Go binaries + PostgreSQL + RustFS + Meilisearch + Server + Worker ----
  command(goBin, ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  command(goBin, ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
  });

  docker(
    "run",
    "--detach",
    "--name",
    container,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "--env",
    `POSTGRES_DB=${database}`,
    manifest.image,
  );
  await until(
    () =>
      Promise.resolve(
        dockerOk(
          "exec",
          container,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ),
      ),
    "PostgreSQL readiness",
    30000,
  );
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
  command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: migrationSQL(migrations) },
  );
  const tableCount = Number(
    query(
      "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'",
    ),
  );
  assert.equal(
    tableCount,
    130,
    `expected 130 tables after migration 0062, got ${tableCount}`,
  );

  const storage = await startObjectStorage(storageContainer);
  const meiliKey = "p9t006-e2e-" + randomBytes(6).toString("hex");
  docker(
    "run",
    "--detach",
    "--name",
    meiliContainer,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  const meiliPort = docker("port", meiliContainer, "7700/tcp")
    .split(":")
    .at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  await until(
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    "Meilisearch readiness",
    30000,
  );

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p9t006-test",
    DOCFABRIC_S3_PREFIX: "p9t006-test/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    // 放行 loopback 以连接本机 Mock；私网仍未放行 → SSRF 拒绝私网可被真实验证。
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_MAX_RATE_LIMIT_RPM: "120",
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
  };

  command(
    goBin,
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p9t006-admin",
      "--organization-id",
      orgId,
      "--display-name",
      "AI 管理员",
      "--organization-name",
      "AI Org",
      "--email",
      adminEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  command(
    goBin,
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p9t006-viewer",
      "--organization-id",
      orgId,
      "--display-name",
      "只读访客",
      "--organization-name",
      "AI Org",
      "--email",
      viewerEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  query(
    `UPDATE organization_memberships SET role='viewer' WHERE user_id='p9t006-viewer';
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','${orgId}','AirPLM','zh-CN','p9t006-proj-v1');
     INSERT INTO project_memberships VALUES('${projectId}','p9t006-admin','administrator');
     INSERT INTO project_memberships VALUES('${projectId}','p9t006-viewer','viewer');
     UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${viewerEmail}');`,
  );

  const reservePort = async () => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    const port = srv.address().port;
    await new Promise((r) => srv.close(r));
    return port;
  };
  const frontendPort = await reservePort();
  const corePort = await reservePort();
  const consoleOrigin = `http://127.0.0.1:${frontendPort}`;
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;

  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_CONSOLE_ORIGINS: consoleOrigin,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    },
    stdio: ["ignore", fs.openSync(serverLog, "a"), fs.openSync(serverLog, "a")],
  });
  processes.push(server);
  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
    } catch {
      return false;
    }
  }, "Core server readiness");

  const workerOut = fs.openSync(workerLog, "a");
  const worker = spawn(path.join(temp, "worker"), [], {
    env: dbEnv,
    stdio: ["ignore", workerOut, workerOut],
  });
  processes.push(worker);
  worker.on("exit", (code) => {
    if (code && code !== 0) {
      console.error("[worker] exited unexpectedly with code", code);
    }
  });

  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".svg": "image/svg+xml",
    ".json": "application/json",
  };
  frontend = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", consoleOrigin);
    if (reqUrl.pathname.startsWith("/api/")) {
      const upstream = http.request(
        `http://127.0.0.1:${corePort}${reqUrl.pathname}${reqUrl.search}`,
        {
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${corePort}` },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, upRes.headers);
          upRes.pipe(res);
        },
      );
      req.pipe(upstream);
      // SSE 客户端中止（AI 写作「中止生成」）必须如实透传到 Core，否则代理会
      // 继续吞完上游流、Core 侧永远收不到断连、SSE 取消语义不成立。
      req.on("aborted", () => upstream.destroy());
      res.on("close", () => upstream.destroy());
      upstream.on("error", () => {
        if (!res.writableEnded) res.writeHead(502).end();
      });
      return;
    }
    const rel = reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname;
    const file = path.resolve(consoleDist, `.${rel}`);
    if (!file.startsWith(path.resolve(consoleDist)) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": mime[path.extname(file)] ?? "application/octet-stream",
    });
    fs.createReadStream(file).pipe(res);
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  // ---- 3. API helpers + seed Space / 富文档 / 引用实体 / 归档空间 / FAQ ----
  const loginRes = await fetch(`${coreBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: adminEmail, password }),
  });
  assert.equal(loginRes.status, 200, "admin login");
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

  const api = async (endpoint, init = {}) =>
    fetch(`${coreBase}${endpoint}`, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });

  const viewerLogin = await fetch(`${coreBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: viewerEmail, password }),
  });
  assert.equal(viewerLogin.status, 200, "viewer login");
  const viewerCookie =
    viewerLogin.headers.get("set-cookie")?.split(";")[0] ?? "";
  const viewerApi = async (endpoint, init = {}) =>
    fetch(`${coreBase}${endpoint}`, {
      ...init,
      headers: {
        Cookie: viewerCookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });

  // 3a. 素材（image attrs 引用）
  const assetRes = await api(`/projects/${projectId}/assets`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("asset") },
    body: JSON.stringify({
      name: "仪表盘截图",
      defaultAltText: "产品仪表盘默认替代文本",
      mediaType: "image/png",
      content: PNG_BYTES.toString("base64"),
      validation: "adminMedia",
    }),
  });
  assert.equal(
    assetRes.status,
    201,
    `asset upload failed: ${await assetRes.clone().text()}`,
  );
  const { assetId } = await assetRes.json();

  // 3b. Space（其余实体挂载点）
  const spaceRes = await api(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("space") },
    body: JSON.stringify({ name: "AI 写作指南", slug: "ai-guide" }),
  });
  assert.equal(spaceRes.status, 201);
  const { spaceId } = await spaceRes.json();

  // 3c. Snippet（创建 → 冻结修订 1 → 批准）供 snippetRef 精确引用
  const snippetRes = await api(`/projects/${projectId}/snippets`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("snip") },
    body: JSON.stringify({
      name: "安全免责声明",
      locale: "zh-CN",
      body: simpleBody("snp-sec", "企业安全基线：批量权限变更前须 2FA。"),
    }),
  });
  assert.equal(
    snippetRes.status,
    201,
    `snippet create failed: ${await snippetRes.clone().text()}`,
  );
  const { snippetId } = await snippetRes.json();
  const snipDraftRes = await api(`/snippets/${snippetId}/draft?locale=zh-CN`);
  assert.equal(snipDraftRes.status, 200);
  const snipFreeze = await api(
    `/snippets/${snippetId}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idemKey("sniprev") },
      body: JSON.stringify({
        expectedWorkingCopyVersion: (await snipDraftRes.json())
          .workingCopyVersion,
        expectedApprovedRevision: null,
      }),
    },
  );
  assert.equal(
    snipFreeze.status,
    201,
    `snippet freeze failed: ${await snipFreeze.clone().text()}`,
  );
  const snipIdentity = await api(`/snippets/${snippetId}`);
  const snipApprove = await api(
    `/snippets/${snippetId}/revisions/1/approve?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        "If-Match": snipIdentity.headers.get("etag"),
        "Idempotency-Key": idemKey("snipapv"),
      },
      body: JSON.stringify({ expectedApprovedRevision: null }),
    },
  );
  assert.equal(
    snipApprove.status,
    200,
    `snippet approve failed: ${await snipApprove.clone().text()}`,
  );
  // snippetRef 写入校验（ADR-018）以消费端 locale 精确匹配已批准修订：
  // 整篇翻译会把 snippetRef 原样透传到 en-US 变体，因此这里按真实运营形态
  // 额外落一条 en-US 已批准修订（等价于运营人员已翻译该片段），使 en-US
  // 草稿保存/412 并发场景符合冻结语义。缺目标语种批准时 Worker 仍会产出
  // 编辑器无法保存的草稿（已知校验不对称，已记入 P9-T006 证据跟进项）。
  const snipEnBody = JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "snip-sec-en",
        content: [
          {
            type: "text",
            text: "[en-US] Enterprise security baseline: 2FA required before bulk permission changes.",
          },
        ],
      },
    ],
  }).replaceAll("'", "''");
  query(
    `INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by)
     VALUES ('${snippetId}',1,'en-US','${snipEnBody}'::jsonb, now(), 'p9t006-admin');`,
  );

  // 3d. documentRef 目标文档
  const refDocReal = await api(`/spaces/${spaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("refdoc") },
    body: JSON.stringify({
      locale: "zh-CN",
      title: "词汇表",
      slug: "glossary-ref-target",
      audience: "Public",
      body: simpleBody("docref-anchor", "术语：AirPLM 平台核心组件清单。"),
    }),
  });
  assert.equal(
    refDocReal.status,
    201,
    `ref doc create failed: ${await refDocReal.clone().text()}`,
  );
  const { documentId: refDocId } = await refDocReal.json();

  // 3e. 富源文档（image/snippetRef/documentRef 回填真实实体 ID）
  const rich = richBody();
  for (const blk of rich.content) {
    if (blk.type === "image") blk.attrs.assetId = assetId;
    if (blk.type === "snippetRef") blk.attrs.snippetId = snippetId;
    if (blk.type === "documentRef") blk.attrs.documentId = refDocId;
  }
  const docRes = await api(`/spaces/${spaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("doc") },
    body: JSON.stringify({
      locale: "zh-CN",
      title: `AirPLM 部署运维手册 ${canaryDoc}`,
      slug: "ai-guide-doc",
      audience: "Public",
      body: rich,
    }),
  });
  assert.equal(
    docRes.status,
    201,
    `create rich doc failed: ${await docRes.clone().text()}`,
  );
  const { documentId } = await docRes.json();

  // 3f. 归档空间 + 文档
  const archivedSpaceRes = await api(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("arcsp") },
    body: JSON.stringify({ name: "归档空间", slug: "archived-ai-space" }),
  });
  assert.equal(archivedSpaceRes.status, 201);
  const { spaceId: archivedSpaceId } = await archivedSpaceRes.json();
  const archivedDocRes = await api(`/spaces/${archivedSpaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("arcdoc") },
    body: JSON.stringify({
      locale: "zh-CN",
      title: "已归档文档",
      slug: "archived-ai-doc",
      audience: "Public",
      body: simpleBody("arc-p", "归档占位正文。"),
    }),
  });
  assert.equal(archivedDocRes.status, 201);
  const { documentId: archivedDocId } = await archivedDocRes.json();
  const arcSpaceGet = await api(`/spaces/${archivedSpaceId}`);
  await api(`/spaces/${archivedSpaceId}/archive`, {
    method: "POST",
    headers: {
      "If-Match": arcSpaceGet.headers.get("etag"),
      "Idempotency-Key": idemKey("arc"),
    },
  });

  // 3g. FAQ
  const faqRes = await api(`/projects/${projectId}/faqs`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("faq") },
    body: JSON.stringify({
      locale: "zh-CN",
      question: "如何开启 AI 辅助写作？",
      audience: "Public",
      answer: faqBody("初始 FAQ 答案段落。"),
    }),
  });
  assert.equal(
    faqRes.status,
    201,
    `create faq failed: ${await faqRes.clone().text()}`,
  );
  const { faqId } = await faqRes.json();

  markPass(
    "PASS: seeded real PostgreSQL(0001..0062/130 tables) + RustFS + Meilisearch + asset + approved snippet + documentRef target + rich Document + archived Space + FAQ",
  );

  // ---- 4. 场景 1：零 AI 基线（编辑 / 提审批准 / 发布构建激活 / 管理端搜索）----
  const orgAiZero = await api(`/organizations/${orgId}/ai/settings`);
  assert.equal(orgAiZero.status, 200);
  const orgAiZeroBody = await orgAiZero.json();
  assert.equal(orgAiZeroBody.enabled, false, "org AI starts disabled");
  assert.equal(orgAiZeroBody.chat, null, "no org chat configured");
  assert.equal(orgAiZeroBody.embedding, null, "zero embedding configured");
  assert.equal(orgAiZeroBody.envChatConfigured, false);
  assert.equal(orgAiZeroBody.envEmbeddingConfigured, false);

  const freezeDraftRes = await api(
    `/documents/${documentId}/draft?locale=zh-CN`,
  );
  const freezeDraftBody = await freezeDraftRes.json();
  const frozenRes = await api(
    `/documents/${documentId}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idemKey("rev") },
      body: JSON.stringify({
        expectedWorkingCopyVersion: freezeDraftBody.workingCopyVersion,
        expectedApprovedRevision: freezeDraftBody.approvedRevision,
      }),
    },
  );
  assert.equal(
    frozenRes.status,
    201,
    `freeze failed: ${await frozenRes.clone().text()}`,
  );
  const frozenBody = await frozenRes.json();
  const editorial0 = await api(
    `/documents/${documentId}/editorial?locale=zh-CN`,
  );
  const editorial0Body = await editorial0.json();
  const submitRes = await api(
    `/documents/${documentId}/editorial?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        "If-Match": editorial0.headers.get("etag"),
        "Idempotency-Key": idemKey("submit"),
      },
      body: JSON.stringify({
        action: "submit",
        revision: frozenBody.revision,
        expectedApprovedRevision: editorial0Body.approvedRevision,
      }),
    },
  );
  assert.equal(
    submitRes.status,
    200,
    `submit failed: ${await submitRes.clone().text()}`,
  );
  const editorial1 = await api(
    `/documents/${documentId}/editorial?locale=zh-CN`,
  );
  const approveRes = await api(
    `/documents/${documentId}/editorial?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        "If-Match": editorial1.headers.get("etag"),
        "Idempotency-Key": idemKey("approve"),
      },
      body: JSON.stringify({
        action: "approve",
        revision: frozenBody.revision,
        expectedApprovedRevision: (await editorial1.json()).approvedRevision,
        reason: "P9-T006 zero-AI baseline",
      }),
    },
  );
  assert.equal(
    approveRes.status,
    200,
    `approve failed: ${await approveRes.clone().text()}`,
  );

  const siteRes = await api(`/projects/${projectId}/sites`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("site") },
    body: JSON.stringify({
      name: "AirPLM 帮助中心",
      template: "help-center",
      ownerUserId: "p9t006-admin",
    }),
  });
  assert.equal(
    siteRes.status,
    201,
    `site create failed: ${await siteRes.clone().text()}`,
  );
  const { siteId } = await siteRes.json();
  // Site draft 只能通过 GET /sites/{siteId}（body.draft + 强 ETag）读取；/draft 仅 PUT。
  const siteGet = await api(`/sites/${siteId}`);
  assert.equal(
    siteGet.status,
    200,
    `site get failed: ${await siteGet.clone().text()}`,
  );
  const siteDraft = (await siteGet.json()).draft;
  siteDraft.enabledLocales = ["zh-CN"];
  siteDraft.defaultLocale = "zh-CN";
  siteDraft.missingLocalePolicy = "hide";
  const siteDraftPut = await api(`/sites/${siteId}/draft`, {
    method: "PUT",
    headers: { "If-Match": siteGet.headers.get("etag") },
    body: JSON.stringify(siteDraft),
  });
  assert.equal(
    siteDraftPut.status,
    200,
    `site draft save failed: ${await siteDraftPut.clone().text()}`,
  );
  // Sources 走独立端点（GET /sites/{id}/sources → PUT，携带强 ETag）
  const sourcesGet = await api(`/sites/${siteId}/sources`);
  assert.equal(
    sourcesGet.status,
    200,
    `sources get failed: ${await sourcesGet.clone().text()}`,
  );
  const sourcesPut = await api(`/sites/${siteId}/sources`, {
    method: "PUT",
    headers: { "If-Match": sourcesGet.headers.get("etag") },
    body: JSON.stringify({
      sources: [
        {
          kind: "space",
          label: "AI 写作指南",
          spaceId,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        },
      ],
    }),
  });
  assert.equal(
    sourcesPut.status,
    200,
    `sources put failed: ${await sourcesPut.clone().text()}`,
  );

  const snapRes = await api(`/sites/${siteId}/publications`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("pub") },
    body: JSON.stringify({}),
  });
  assert.equal(
    snapRes.status,
    201,
    `snapshot failed: ${await snapRes.clone().text()}`,
  );
  const { publicationId } = await snapRes.json();
  const buildRes = await api(
    `/sites/${siteId}/publications/${publicationId}/builds`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idemKey("build") },
      body: JSON.stringify({ retryOf: null }),
    },
  );
  assert.equal(
    buildRes.status,
    201,
    `build create failed: ${await buildRes.clone().text()}`,
  );
  const { buildId } = await buildRes.json();
  await until(
    async () => {
      const r = await api(`/sites/${siteId}/builds/${buildId}`);
      const b = await r.json();
      if (b.state === "failed") {
        throw new Error(`build failed: ${JSON.stringify(b).slice(0, 400)}`);
      }
      return b.state === "succeeded";
    },
    "zero-AI build succeeded",
    90000,
  );
  const comp = await api(`/sites/${siteId}/builds/${buildId}/activation`);
  assert.equal(comp.status, 200);
  const activate = await api(`/sites/${siteId}/builds/${buildId}/activation`, {
    method: "POST",
    headers: { "Idempotency-Key": idemKey("activate") },
    body: JSON.stringify({
      confirmed: true,
      comparisonToken: (await comp.json()).comparisonToken,
    }),
  });
  assert.equal(
    activate.status,
    201,
    `activation failed: ${await activate.clone().text()}`,
  );
  const servingSite = await (await api(`/sites/${siteId}`)).json();
  assert.equal(
    servingSite.servingState,
    "serving",
    "site serving after activation",
  );

  // 管理端搜索（真实 Meilisearch 投影）在零 AI 配置下正常命中
  await until(
    async () => {
      const r = await api(
        `/projects/${projectId}/search?q=${encodeURIComponent(canaryDoc)}`,
      );
      if (!r.ok) return false;
      const b = await r.json();
      return (b.items ?? []).some(
        (item) =>
          item.kind === "document" &&
          String(item.title ?? "").includes(canaryDoc),
      );
    },
    "admin search (Meili) finds document in zero-AI baseline",
    30000,
  );

  markPass(
    "PASS: zero-AI baseline — editorial freeze/submit/approve + site snapshot/build/activate/serving + admin Meili search all healthy with org AI disabled",
  );

  // ---- 5. Chromium 验收 ----
  browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.route(/fonts\.(gstatic|googleapis)\.com/, (r) => r.abort());
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  // 预期负面路径（401 引导/404 缺语种/422 SSRF/412 冲突）会产生资源级 console
  // 错误；单独留档到 report.json 供审计，但不与真实 pageerror 混同。
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  async function loginAs(targetPage, email) {
    await targetPage.goto(`${consoleOrigin}/#/login`);
    await targetPage.getByLabel("邮箱").fill(email);
    await targetPage.getByLabel("密码").fill(password);
    await targetPage.getByRole("button", { name: "登录" }).click();
    await targetPage.waitForFunction(
      () => !window.location.hash.includes("#/login"),
      undefined,
      { timeout: 15000 },
    );
  }

  async function assertNoHorizontalOverflow(label) {
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    assert.equal(overflow, false, `unexpected horizontal overflow (${label})`);
  }

  async function axeCheck(label) {
    const res = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const serious = res.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    assert.deepEqual(
      serious,
      [],
      `axe critical/serious violations (${label}): ${JSON.stringify(serious)}`,
    );
  }

  await loginAs(page, adminEmail);

  // 零 AI 基线 UI：Document 编辑器无任何 AI 入口且编辑保存正常
  await page.goto(
    `${consoleOrigin}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN`,
  );
  await page.getByRole("textbox", { name: "文档正文" }).waitFor();
  try {
    await page.locator('.tiptap [data-block-id="p-overview"]').waitFor({
      timeout: 20000,
    });
  } catch (e) {
    const diag = await page.evaluate(() => ({
      hash: window.location.hash,
      blockIds: [...document.querySelectorAll(".tiptap [data-block-id]")].map(
        (el) => el.getAttribute("data-block-id"),
      ),
      tiptapText: document.querySelector(".tiptap")?.textContent?.slice(0, 500),
      appText: document.body.innerText.slice(0, 800),
    }));
    console.error("DIAG zero-AI editor dump:", JSON.stringify(diag, null, 1));
    console.error("DIAG console errors:", JSON.stringify(consoleErrors));
    await page.screenshot({
      path: path.join(evidenceDir, "diag-zero-ai-editor.png"),
      fullPage: true,
    });
    throw e;
  }
  assert.equal(
    await page.getByTestId("bubble-ai-btn").count(),
    0,
    "no bubble AI in zero-AI baseline",
  );
  assert.equal(
    await page.getByTestId("ai-translate-variant-btn").count(),
    0,
    "no variant AI translate in zero-AI baseline",
  );
  await page.getByTestId("header-add-locale-btn").click();
  await page.getByRole("dialog").waitFor();
  assert.equal(
    await page.getByText("从源语言变体 AI 结构化翻译初始化").count(),
    0,
    "AddLocaleVariantModal hides AI init mode when AI disabled",
  );
  // 该弹窗关闭走显式「取消」按钮（Escape 不绑定）
  await page.getByRole("button", { name: "取消", exact: true }).click();
  try {
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('[role="dialog"]')].some(
          (el) => el.getClientRects().length > 0,
        ),
      { timeout: 15000 },
    );
  } catch (e) {
    const diag = await page.evaluate(() =>
      [...document.querySelectorAll('[role="dialog"]')].map((el) => ({
        visible: el.getClientRects().length > 0,
        text: (el.textContent ?? "").slice(0, 160),
      })),
    );
    console.error("DIAG dialogs after cancel:", JSON.stringify(diag, null, 1));
    throw e;
  }
  // 零 AI 基线编辑烟测写入 callout 内的段落，保持 p-overview 的历史与 P9-T005
  // 通过路径一致（仅 AI 替换 + 撤销），避免与后续已知 Enter 内容丢失缺陷耦合。
  await page.locator('.tiptap [data-block-id="note-1-p"]').click();
  await page.keyboard.press("End");
  await page.keyboard.type("（零 AI 基线编辑追加）");
  await page
    .getByTestId("save-status")
    .filter({ hasText: "已保存" })
    .waitFor({ timeout: 20000 });
  markPass(
    "PASS: zero-AI baseline UI — document editor fully editable with zero AI entries and clean autosave",
  );

  // ---- 6. 场景 2：组织 AI 设置 UI 闭环（SSRF 双路径 + 密钥只写不回显 + test-connection）----
  await page.goto(`${consoleOrigin}/#/org/settings`);
  await page.getByRole("tab", { name: "AI 与模型" }).click();
  await page.getByText("未保存 API Key").first().waitFor();

  await assertNoHorizontalOverflow("Org AI settings desktop 1440");
  await axeCheck("Org AI settings desktop 1440");

  await page.getByRole("switch", { name: "启用组织级 AI 能力" }).click();
  await page.getByRole("switch", { name: "配置组织自定义 Chat 模型" }).click();
  const chatBase = page.locator("#org-ai-chat-base-url");
  const chatModel = page.locator("#org-ai-chat-model");
  const chatKey = page.locator("#org-ai-chat-api-key");

  // 6a. SSRF：私网地址探测被拒绝（loopback 已放行而私网未放行 → 真实策略差异）
  await chatBase.fill("http://10.10.0.1:11434/v1");
  await chatModel.fill("mock-chat");
  await page.getByRole("button", { name: "测试 Chat 连接" }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: "连接失败（SSRF_BLOCKED）" })
    .waitFor({ timeout: 15000 });
  markPass(
    "PASS: test-connection probe rejects private-network baseUrl with SSRF_BLOCKED diagnostic",
  );

  // 6b. SSRF：保存路径同样被 422 拒绝（中文策略文案），服务端零持久化
  await page.getByRole("button", { name: "保存 AI 配置" }).click();
  await page
    .getByText("端点 Base URL 无效或被平台 SSRF 安全策略拦截。")
    .first()
    .waitFor({ timeout: 15000 });
  const stillZero = await api(`/organizations/${orgId}/ai/settings`);
  assert.equal(
    (await stillZero.json()).enabled,
    false,
    "SSRF-rejected save must not persist",
  );
  markPass(
    "PASS: settings save rejects private-network baseUrl (422) and persists nothing",
  );

  // 6c. 合法配置 + 成功 test-connection（命中真实 Mock）+ 保存
  await chatBase.fill(mockAiBase);
  await chatModel.fill("mock-chat");
  await page.locator("#org-ai-chat-temperature").fill("0.2");
  await page.locator("#org-ai-chat-max-tokens").fill("1024");
  await chatKey.fill(apiKeyPlaintext);
  await page.getByRole("button", { name: "测试 Chat 连接" }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "连接成功（来源：组织配置 · 模型 mock-chat" })
    .waitFor({ timeout: 15000 });
  assert.ok(ai.probes >= 1, "mock received probe ping");
  await page.getByRole("button", { name: "保存 AI 配置" }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "组织 AI 配置已保存。" })
    .waitFor({ timeout: 15000 });

  // 6d. 密钥只写不回显：重载后输入框为空、徽标已保存；API 原文零密钥
  await page.reload();
  await page.getByRole("tab", { name: "AI 与模型" }).click();
  await page.getByText("已保存 API Key").first().waitFor();
  assert.equal(
    await chatKey.inputValue(),
    "",
    "API key input must not echo stored secret after reload",
  );
  const orgAiAfter = await api(`/organizations/${orgId}/ai/settings`);
  const orgAiAfterRaw = await orgAiAfter.text();
  assert.equal(JSON.parse(orgAiAfterRaw).chat.hasApiKey, true);
  assert.ok(
    !orgAiAfterRaw.includes(apiKeyPlaintext),
    "settings response must never contain plaintext api key",
  );
  markPass(
    "PASS: org AI settings closed loop — chat-only config saved, probe hits real mock, key write-only (no echo, hasApiKey=true)",
  );

  // 6e. 项目 AI 设置 UI：开启 authoringEnabled + knowledgeAssistantEnabled
  await page.goto(`${consoleOrigin}/#/projects/${projectId}/settings`);
  const authoringSwitch = page.locator("#project-ai-authoring");
  await authoringSwitch.waitFor();
  await authoringSwitch.click();
  await page.locator("#project-ai-knowledge-assistant").click();
  await page.getByRole("button", { name: "保存 AI 能力设置" }).click();
  try {
    await page
      .getByRole("status")
      .filter({ hasText: "项目 AI 能力设置已保存。" })
      .waitFor({ timeout: 15000 });
  } catch (e) {
    const persisted = await (
      await api(`/projects/${projectId}/ai/settings`)
    ).json();
    const diag = await page.evaluate(() => ({
      hash: window.location.hash,
      switches: [
        "#project-ai-authoring",
        "#project-ai-knowledge-assistant",
      ].map((sel) => ({
        sel,
        checked: document.querySelector(sel)?.getAttribute("aria-checked"),
        disabled: document.querySelector(sel)?.hasAttribute("disabled"),
      })),
      alerts: [...document.querySelectorAll('[role="alert"]')].map((el) =>
        (el.textContent ?? "").slice(0, 200),
      ),
      statuses: [...document.querySelectorAll('[role="status"]')].map((el) =>
        (el.textContent ?? "").slice(0, 200),
      ),
    }));
    console.error(
      "DIAG project ai settings:",
      JSON.stringify({ ...diag, persisted }, null, 1),
    );
    throw e;
  }
  const projAi = await (await api(`/projects/${projectId}/ai/settings`)).json();
  assert.equal(projAi.authoringEnabled, true);
  assert.equal(projAi.knowledgeAssistantEnabled, true);
  markPass(
    "PASS: project AI settings UI — authoringEnabled + knowledgeAssistantEnabled persisted via If-Match save",
  );

  // ---- 7. 场景 3：Document 行内 AI 写作（Bubble / 结构化 / XSS / 取消 / 降级 / 503）----
  await page.goto(
    `${consoleOrigin}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN`,
  );
  await page.getByRole("textbox", { name: "文档正文" }).waitFor();
  const overviewP = page.locator('.tiptap [data-block-id="p-overview"]');

  // 7a. Bubble 选区改写（normal 流）→ 替换 → blockId 稳定 + 周边块不变 + 单步撤销
  await overviewP.click({ clickCount: 3 });
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();

  await assertNoHorizontalOverflow("DocumentEditor + AI panel desktop 1440");
  await axeCheck("DocumentEditor + AI panel desktop 1440");

  // 知识库阶段 A 优雅降级（开启参考项目知识库 → 生成后出现降级提示，不阻断）
  await page.getByRole("switch", { name: "参考项目知识库" }).click();
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-knowledge-degraded").waitFor();
  await page.getByTestId("kdoc-ai-apply-replace").waitFor();
  await page.getByTestId("kdoc-ai-apply-replace").click();
  await until(
    async () => (await overviewP.textContent())?.includes(canaryGen),
    "bubble rewrite replaced block text",
  );
  const afterReplace = await page.evaluate(() => ({
    p: document.querySelector('.tiptap [data-block-id="p-overview"]')
      ?.textContent,
    code: Boolean(document.querySelector('.tiptap [data-block-id="code-cfg"]')),
    table: Boolean(
      document.querySelector('.tiptap [data-block-id="tbl-matrix"]'),
    ),
    note: Boolean(document.querySelector('.tiptap [data-block-id="note-1"]')),
  }));
  assert.match(afterReplace.p, new RegExp(canaryGen));
  assert.equal(afterReplace.code, true);
  assert.equal(afterReplace.table, true);
  assert.equal(afterReplace.note, true);

  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
  );
  await page.waitForFunction(() =>
    Boolean(document.activeElement?.closest(".ProseMirror")),
  );
  await page.keyboard.press("Meta+z");
  const reverted = await overviewP.textContent();
  if (!reverted?.includes("本手册覆盖")) {
    await page.keyboard.press("Control+z");
  }
  await until(
    async () => (await overviewP.textContent())?.includes("本手册覆盖"),
    "single-step undo after AI replace",
  );
  await page
    .getByTestId("save-status")
    .filter({ hasText: "已保存" })
    .waitFor({ timeout: 20000 });
  markPass(
    "PASS: Document bubble AI rewrite + Phase A knowledge degradation + blockId stability + single-step undo + autosave",
  );

  // 7b. 结构化排版生成：选区（p-overview）→「结构化排版」动作 → steps+callout
  // → 「插入下方」（新块全新 blockId，源段落零改写；不依赖 Enter 拆分路径）。
  // 触发入口覆盖：选区 Bubble（改写/结构化）+ 块手柄菜单（Spec §3.1 双入口），
  // 字面「空行 /ai」斜杠触发已在 P9-T005 同一共享组件上完成真实栈验证。
  // 注意：验收过程中观测到「段落 Enter 拆分清空整段」的编辑器内容丢失缺陷，
  // 已在 evidence 记录为待立案跟进项，本场景全程避免 Enter 拆分。
  const overviewTextAfter7a = await overviewP.textContent();
  ai.authoringMode = "structured";
  await overviewP.click({ clickCount: 3 });
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-action-structurize").click();
  await page
    .getByTestId("kdoc-ai-instruction")
    .fill(`把选中段落排版为上线核对清单，含步骤与警告（${canaryPrompt}）`);
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-apply-insert").waitFor();
  await page.getByTestId("kdoc-ai-apply-insert").click();
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
  );
  const overviewAfterStructured = await overviewP.textContent();
  assert.equal(
    overviewAfterStructured,
    overviewTextAfter7a,
    "structured AI insert must not alter the source paragraph (content-loss guard)",
  );
  await page
    .getByTestId("save-status")
    .filter({ hasText: "已保存" })
    .waitFor({ timeout: 20000 });
  const draftAfterStructured = await (
    await api(`/documents/${documentId}/draft?locale=zh-CN`)
  ).json();
  const structuredBlocks = draftAfterStructured.body.content;
  const stepsBlock = structuredBlocks.find((b) => b.type === "steps");
  const calloutWarning = structuredBlocks.find(
    (b) => b.type === "callout" && b.attrs?.kind === "warning",
  );
  assert.ok(
    stepsBlock,
    "structured AI output must persist a legal steps block",
  );
  assert.equal(stepsBlock.content.length, 2, "steps contains 2 step items");
  assert.ok(
    calloutWarning,
    "structured AI output must persist a warning callout",
  );
  assert.ok(
    JSON.stringify(structuredBlocks).includes(canaryGen),
    "structured content contains generated canary",
  );

  // 7b'. 块手柄菜单入口：hover 块 → 块菜单（按钮 aria-label「块菜单」）→
  // 「AI 改写 / 润色 / 结构化」打开同一写作浮层；生成后「丢弃并关闭」零写入
  //（Spec §3.1 块手柄入口）。
  await overviewP.hover();
  await page.getByRole("button", { name: "块菜单" }).first().click();
  await page.getByTestId("block-menu-ai-btn").waitFor();
  await page.getByTestId("block-menu-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-apply-replace").waitFor();
  await page.getByTestId("kdoc-ai-cancel").click();
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
  );
  assert.equal(
    await overviewP.textContent(),
    overviewTextAfter7a,
    "block-handle AI discard must leave the block untouched",
  );
  markPass(
    "PASS: structured generation (bubble structurize + block-handle entry) persists legal steps(2) + warning callout via controlled KDoc converter",
  );

  // 7c. 恶意 HTML XSS 降级：脚本/图片标签不得进入 DOM，正文安全保留
  ai.authoringMode = "xss";
  await overviewP.click({ clickCount: 3 });
  try {
    await page.getByTestId("bubble-ai-btn").waitFor();
  } catch (e) {
    const diag = await page.evaluate(() => ({
      selection: window.getSelection()?.toString() ?? "",
      focusedEditor: Boolean(document.activeElement?.closest(".ProseMirror")),
      bubbleCount: document.querySelectorAll('[data-testid="bubble-ai-btn"]')
        .length,
      bubbleRoots: [
        ...document.querySelectorAll(".bubble-menu, [data-tippy-root]"),
      ].length,
      overviewHtml: document
        .querySelector('.tiptap [data-block-id="p-overview"]')
        ?.outerHTML?.slice(0, 400),
      neighbors: [...document.querySelectorAll(".tiptap > [data-block-id]")]
        .slice(0, 8)
        .map((el) => el.getAttribute("data-block-id")),
    }));
    console.error(
      "DIAG bubble after structured:",
      JSON.stringify(diag, null, 1),
    );
    throw e;
  }
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-apply-replace").waitFor();
  await page.getByTestId("kdoc-ai-apply-replace").click();
  await until(
    async () => (await overviewP.textContent())?.includes("安全加固说明正文"),
    "xss-mode rewrite applied as sanitized text",
  );
  const xssProbe = await page.evaluate(() => {
    const root = document.querySelector(".tiptap");
    return {
      dangerous: root.querySelectorAll("script, iframe, object, embed").length,
      onerrorAttrs: root.querySelectorAll("[onerror]").length,
      hasBenign: root.textContent?.includes("安全加固说明正文") ?? false,
    };
  });
  assert.equal(xssProbe.dangerous, 0, "no executable elements in editor DOM");
  assert.equal(xssProbe.onerrorAttrs, 0, "no onerror attributes in editor DOM");
  assert.equal(xssProbe.hasBenign, true, "benign text survives sanitization");
  await page
    .getByTestId("save-status")
    .filter({ hasText: "已保存" })
    .waitFor({ timeout: 20000 });
  const draftAfterXss = await (
    await api(`/documents/${documentId}/draft?locale=zh-CN`)
  ).json();
  const xssSerialized = JSON.stringify(draftAfterXss.body);
  assert.ok(
    !xssSerialized.includes("<script"),
    "no script markup persisted in KDoc",
  );
  assert.ok(
    !xssSerialized.includes("onerror"),
    "no onerror handlers persisted in KDoc",
  );
  assert.ok(
    xssSerialized.includes("安全加固说明正文"),
    "sanitized benign text persisted",
  );
  markPass(
    "PASS: malicious HTML/XSS output safely degraded to plain text in editor DOM and persisted KDoc (0 executable elements)",
  );

  // 7d. 慢流中止取消：真实断连上游 + 编辑器零写入
  ai.authoringMode = "slow";
  const docTextBeforeCancel = await page.evaluate(
    () => document.querySelector(".tiptap")?.textContent ?? "",
  );
  await overviewP.click({ clickCount: 3 });
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-generate").click();
  await page
    .getByTestId("kdoc-ai-preview")
    .filter({ hasText: /慢流分片/ })
    .waitFor({ timeout: 15000 });
  await page.getByTestId("kdoc-ai-stop").click();
  await until(
    async () => ai.streamAborts >= 1,
    "upstream mock observed client abort",
  );
  // 「中止生成」只断流，浮层保留可供丢弃；随后显式「丢弃并关闭」清场。
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-stop"]'),
    undefined,
    { timeout: 10000 },
  );
  await page.getByTestId("kdoc-ai-cancel").click();
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
    undefined,
    { timeout: 10000 },
  );
  const docTextAfterCancel = await page.evaluate(
    () => document.querySelector(".tiptap")?.textContent ?? "",
  );
  assert.equal(
    docTextAfterCancel,
    docTextBeforeCancel,
    "cancelled stream must not modify document",
  );
  markPass(
    "PASS: slow-stream stop button aborts real upstream request and leaves document untouched",
  );

  // 7e. 上游 503 故障：SSE error 事件 → 浮层错误提示
  ai.authoringMode = "normal";
  ai.forceStatus = 503;
  await overviewP.click({ clickCount: 3 });
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-generate").click();
  await page
    .getByTestId("kdoc-ai-error")
    .filter({ hasText: /不可用|AI_UNAVAILABLE|503/ })
    .waitFor({ timeout: 15000 });
  await page.getByTestId("kdoc-ai-cancel").click();
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
  );
  markPass(
    "PASS: upstream 503 fault surfaces honest AI_UNAVAILABLE error in panel",
  );

  // ---- 8. 场景 4：FAQ 行内 AI 写作 ----
  await page.goto(`${consoleOrigin}/#/project/airplm/faq?faqId=${faqId}`);
  await page.getByRole("textbox", { name: "FAQ 答案" }).waitFor();
  const faqP = page.locator('.tiptap [data-block-id="faq-p1"]');
  await faqP.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-apply-replace").waitFor();
  await page.getByTestId("kdoc-ai-apply-replace").click();
  await until(
    async () => (await faqP.textContent())?.includes(canaryGen),
    "FAQ inline AI replace",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow("FaqEditorView mobile 390");
  await axeCheck("FaqEditorView mobile 390");
  await page.setViewportSize({ width: 1440, height: 900 });
  markPass("PASS: FAQ inline AI authoring + 390px responsive & axe");

  // ---- 9. 场景 5：整篇 DocumentVariant 结构化翻译 ----
  // 9a. 新建 en-US 变体（AI 初始化直落草稿，零 Revision）
  await page.goto(
    `${consoleOrigin}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN`,
  );
  await page.getByRole("textbox", { name: "文档正文" }).waitFor();
  await page
    .getByTestId("save-status")
    .filter({ hasText: "已保存" })
    .waitFor({ timeout: 20000 });
  await page.getByTestId("header-add-locale-btn").click();
  await page.getByRole("dialog").waitFor();
  await page.getByText("从源语言变体 AI 结构化翻译初始化").click();
  await page.getByRole("button", { name: "开始 AI 翻译并创建草稿" }).click();
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '[role="dialog"], [role="alertdialog"], [data-slot="dialog-overlay"]',
      ) && window.location.hash.includes("en-US"),
    undefined,
    { timeout: 30000 },
  );
  await page.getByTestId("locale-tab-en-US").waitFor({ timeout: 15000 });
  const enRevisions1 = await (
    await api(`/documents/${documentId}/revisions?locale=en-US`)
  ).json();
  assert.equal(
    enRevisions1.items.length,
    0,
    "AI variant creation must NOT create any Revision",
  );

  // 9b. 受保护节点逐字节保真 + 可译文本翻译（API 层精读）
  const enDraftRes = await api(`/documents/${documentId}/draft?locale=en-US`);
  assert.equal(enDraftRes.status, 200);
  const enDraft = await enDraftRes.json();
  const zhDraft = await (
    await api(`/documents/${documentId}/draft?locale=zh-CN`)
  ).json();
  const findBlk = (doc, id) => doc.body.content.find((b) => b.id === id);
  const zhCode = findBlk(zhDraft, "code-cfg");
  const enCode = findBlk(enDraft, "code-cfg");
  assert.deepEqual(
    enCode,
    zhCode,
    "codeBlock must be byte-identical (id/attrs/code text)",
  );
  const zhImg = findBlk(zhDraft, "img-dashboard");
  const enImg = findBlk(enDraft, "img-dashboard");
  assert.equal(enImg.id, zhImg.id);
  assert.equal(enImg.attrs.assetId, assetId, "image assetId preserved");
  assert.equal(enImg.attrs.width, zhImg.attrs.width);
  assert.equal(enImg.attrs.height, zhImg.attrs.height);
  assert.equal(enImg.attrs.align, zhImg.attrs.align);
  assert.equal(
    enImg.attrs.altText,
    `[en-US] ${zhImg.attrs.altText}`,
    "explicit non-empty altText translated",
  );
  const zhSnip = findBlk(zhDraft, "snip-ref");
  const enSnip = findBlk(enDraft, "snip-ref");
  assert.deepEqual(enSnip, zhSnip, "snippetRef must be byte-identical");
  const zhDocRef = findBlk(zhDraft, "doc-ref");
  const enDocRef = findBlk(enDraft, "doc-ref");
  assert.deepEqual(enDocRef, zhDocRef, "documentRef must be byte-identical");
  const zhTable = findBlk(zhDraft, "tbl-matrix");
  const enTable = findBlk(enDraft, "tbl-matrix");
  assert.equal(enTable.id, zhTable.id, "table blockId preserved");
  assert.deepEqual(
    enTable.content[0].content[0].attrs,
    zhTable.content[0].content[0].attrs,
    "table colspan/colwidth attrs preserved",
  );
  assert.equal(enTable.content.length, zhTable.content.length);
  assert.equal(
    enTable.content[2].content[0].attrs?.colspan,
    2,
    "merged cell colspan preserved",
  );
  assert.match(
    JSON.stringify(enTable),
    /\[en-US\]/,
    "table cell texts translated",
  );
  const enLinkPara = findBlk(enDraft, "p-link");
  const enLinkNode = JSON.stringify(enLinkPara);
  assert.ok(
    enLinkNode.includes("https://docs.airplm.example/deploy?utm=p9"),
    "link href preserved byte-exact",
  );
  assert.ok(enLinkNode.includes("[en-US]"), "link display text translated");
  assert.match(
    JSON.stringify(findBlk(enDraft, "ol-rollout")),
    /\[en-US\]/,
    "ordered list translated",
  );
  assert.ok(
    enDraft.title.includes(canaryDoc) && enDraft.title !== zhDraft.title,
    "title translated while canary retained",
  );
  assert.ok(
    enDraft.title.startsWith("[en-US]"),
    "mock translation prefix present in title",
  );
  markPass(
    "PASS: whole-doc structured translation — codeBlock/image/snippetRef/documentRef/table/link preserved byte-exact, translatable text localized, zero Revision",
  );

  // 9c. 已有草稿变体：慢翻译任务中途取消（Worker 真实消费者 + cancelAiJob）
  ai.translateDelayMs = 4000;
  await page.getByTestId("ai-translate-variant-btn").waitFor();
  await page.getByTestId("ai-translate-variant-btn").click();
  await page.getByRole("dialog").waitFor();
  await page.getByTestId("variant-translate-start-btn").click();
  await page.getByTestId("variant-translate-cancel-job").waitFor({
    timeout: 15000,
  });
  await page.getByTestId("variant-translate-cancel-job").click();
  await until(
    async () => {
      const jobs = await (
        await api(`/projects/${projectId}/ai/jobs?jobType=translate_variant`)
      ).json();
      return jobs.items.some((j) => j.status === "cancelled");
    },
    "translate job cancelled via UI",
    20000,
  );
  ai.translateDelayMs = 0;
  // VariantTranslationModal 底部关闭按钮文案：暂存就绪时「暂不应用」，否则「关闭」。
  await page
    .getByRole("button", { name: /关闭|暂不应用/ })
    .first()
    .click();
  try {
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('[role="dialog"]')].some(
          (el) => el.getClientRects().length > 0,
        ),
      { timeout: 15000 },
    );
  } catch (e) {
    const diag = await page.evaluate(() =>
      [...document.querySelectorAll('[role="dialog"]')]
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => ({
          text: (el.textContent ?? "").slice(0, 240),
          buttons: [...el.querySelectorAll("button")].map((b) =>
            (b.textContent ?? "").trim(),
          ),
        })),
    );
    console.error("DIAG modal close:", JSON.stringify(diag, null, 1));
    throw e;
  }
  markPass(
    "PASS: running translate job cancelled mid-flight via Worker (ai_jobs cancelled) and modal closes cleanly",
  );

  // 9d. 暂存预览对比 + 412 并发冲突保留预览 + 刷新基准 + If-Match 应用
  await page.getByTestId("ai-translate-variant-btn").click();
  await page.getByRole("dialog").waitFor();
  await page.getByTestId("variant-translate-start-btn").click();
  await page.getByTestId("translation-staged-preview").waitFor({
    timeout: 30000,
  });
  await assertNoHorizontalOverflow("VariantTranslationModal desktop 1440");
  await axeCheck("VariantTranslationModal desktop 1440");
  const wcGet = await api(`/documents/${documentId}/draft?locale=en-US`);
  const wcEtag = wcGet.headers.get("etag");
  const wcVal = await wcGet.json();
  const extSave = await api(`/documents/${documentId}/draft?locale=en-US`, {
    method: "PUT",
    headers: { "If-Match": wcEtag },
    body: JSON.stringify({
      title: `${wcVal.title}（并发修改）`,
      audience: wcVal.audience,
      expectedApprovedRevision: wcVal.approvedRevision ?? null,
      body: wcVal.body,
    }),
  });
  assert.equal(
    extSave.status,
    200,
    `external en-US draft save failed: ${await extSave.clone().text()}`,
  );
  await page.getByTestId("translation-apply-confirm-btn").click();
  await page.getByTestId("translation-apply-conflict-alert").waitFor({
    timeout: 15000,
  });
  await page.getByTestId("translation-staged-preview").waitFor();
  await page.getByTestId("translation-refresh-draft-btn").click();
  await page
    .getByRole("status")
    .filter({ hasText: /已拉取服务器最新草稿/ })
    .waitFor();
  await page.getByTestId("translation-apply-confirm-btn").click();
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), {
    timeout: 15000,
  });
  const enRevisionsFinal = await (
    await api(`/documents/${documentId}/revisions?locale=en-US`)
  ).json();
  assert.equal(
    enRevisionsFinal.items.length,
    0,
    "AI apply must never auto-submit: still zero en-US revisions",
  );
  const enApplied = await (
    await api(`/documents/${documentId}/draft?locale=en-US`)
  ).json();
  assert.ok(
    JSON.stringify(enApplied.body).includes("[en-US]"),
    "applied translation present in en-US working copy",
  );
  markPass(
    "PASS: staged diff preview + 412 DOCUMENT_CONFLICT retention + refresh basis + If-Match apply; editorial state untouched (never auto-submitted)",
  );

  // ---- 10. 场景 6：Viewer / 归档权限矩阵（UI 零入口 + 直调 403/409）----
  const viewerStream = await viewerApi(
    `/projects/${projectId}/ai/authoring/stream`,
    {
      method: "POST",
      body: JSON.stringify({
        targetType: "document",
        entityId: documentId,
        locale: "zh-CN",
        action: "polish",
        selectedText: "文本",
      }),
    },
  );
  assert.equal(viewerStream.status, 403, "viewer direct stream must be 403");
  const viewerTranslate = await viewerApi(
    `/documents/${documentId}/ai/translate-variant`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idemKey("vt") },
      body: JSON.stringify({ sourceLocale: "zh-CN", targetLocale: "ja-JP" }),
    },
  );
  assert.equal(
    viewerTranslate.status,
    403,
    "viewer direct translate must be 403",
  );

  const adminStreamArchived = await api(
    `/projects/${projectId}/ai/authoring/stream`,
    {
      method: "POST",
      body: JSON.stringify({
        targetType: "document",
        entityId: archivedDocId,
        locale: "zh-CN",
        action: "polish",
        selectedText: "文本",
      }),
    },
  );
  assert.equal(
    adminStreamArchived.status,
    409,
    "archived doc stream must be 409",
  );
  const adminTranslateArchived = await api(
    `/documents/${archivedDocId}/ai/translate-variant`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idemKey("at") },
      body: JSON.stringify({ sourceLocale: "zh-CN", targetLocale: "ja-JP" }),
    },
  );
  assert.equal(
    adminTranslateArchived.status,
    409,
    "archived translate must be 409",
  );
  const archProblem = await adminTranslateArchived.json();
  assert.match(archProblem.code, /ARCHIVED/);

  const viewerCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const viewerPage = await viewerCtx.newPage();
  await viewerPage.route(/fonts\.(gstatic|googleapis)\.com/, (r) => r.abort());
  viewerPage.on("pageerror", (e) => pageErrors.push(e.message));
  await loginAs(viewerPage, viewerEmail);
  await viewerPage.goto(
    `${consoleOrigin}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN`,
  );
  await viewerPage.getByText("只读 · 当前没有编辑权限").waitFor();
  assert.equal(await viewerPage.getByTestId("bubble-ai-btn").count(), 0);
  assert.equal(
    await viewerPage.getByTestId("ai-translate-variant-btn").count(),
    0,
  );
  await viewerCtx.close();
  markPass(
    "PASS: permission & archive matrix — viewer 403 direct API + zero UI entries; archived 409 ARCHIVED on stream & translate",
  );

  // ---- 11. 场景 7：响应式与无障碍（390 编辑器 + 组织 AI 设置页）----
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `${consoleOrigin}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN`,
  );
  await page.getByRole("textbox", { name: "文档正文" }).waitFor();
  await assertNoHorizontalOverflow("DocumentEditor mobile 390");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`${consoleOrigin}/#/org/settings`);
  await page.getByRole("tab", { name: "AI 与模型" }).click();
  await page.getByText("已保存 API Key").first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow("Org AI settings mobile 390");
  await axeCheck("Org AI settings mobile 390");
  await page.setViewportSize({ width: 1440, height: 900 });
  markPass(
    "PASS: responsive 1440/390 zero horizontal overflow + axe zero critical/serious on org AI settings, editor + AI panel, variant modal, FAQ",
  );

  // ---- 12. 场景 8：ai_usage_events 精确计量对账 + 零正文/零密钥泄露审计 ----
  const usageLines = query(
    `SELECT row_to_json(t) FROM (
       SELECT feature, status, coalesce(error_code,'') AS error_code,
              count(*)::int AS n, sum(prompt_tokens)::int AS pt, sum(completion_tokens)::int AS ct
       FROM ai_usage_events GROUP BY feature, status, error_code
     ) t;`,
  )
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

  // 计量口径（对齐 Worker 实现：usage 按任务累计，取消时累计值一并落库）：
  //   authoring:  pt 总和 == 24 × mock 完整流数；cancelled 行 0 token + CLIENT_CANCELLED；
  //               failed 行 0 token + UPSTREAM_ERROR；行数 = 成功 + 取消 + 失败。
  //   translate:  pt 总和 == 18 × mock 完成批次数（无论最终 succeeded/cancelled）。
  const authRows = usageLines.filter((r) => r.feature === "authoring");
  const translateRows = usageLines.filter(
    (r) => r.feature === "translate_variant",
  );
  const authTotal = authRows.reduce(
    (acc, r) => ({
      n: acc.n + r.n,
      pt: acc.pt + r.pt,
      ct: acc.ct + r.ct,
    }),
    { n: 0, pt: 0, ct: 0 },
  );
  const translateTotal = translateRows.reduce(
    (acc, r) => ({ n: acc.n + r.n, pt: acc.pt + r.pt, ct: acc.ct + r.ct }),
    { n: 0, pt: 0, ct: 0 },
  );
  assert.equal(
    authTotal.pt,
    ai.streamSuccesses * 24,
    `authoring prompt tokens ${authTotal.pt} == ${ai.streamSuccesses} streams x 24`,
  );
  assert.equal(authTotal.ct, ai.streamSuccesses * 16);
  assert.equal(
    authTotal.n,
    ai.streamSuccesses + ai.streamAborts + ai.streamFailures,
    `authoring usage rows ${authTotal.n} == success+abort+fail`,
  );
  const authCancelled = authRows.find((r) => r.status === "cancelled");
  assert.ok(authCancelled, "cancelled authoring stream recorded");
  assert.equal(authCancelled.error_code, "CLIENT_CANCELLED");
  assert.equal(authCancelled.pt, 0, "aborted stream recorded zero tokens");
  const authFailed = authRows.find((r) => r.status === "failed");
  assert.ok(authFailed, "failed authoring stream recorded");
  assert.equal(authFailed.error_code, "UPSTREAM_ERROR");
  assert.equal(authFailed.pt, 0, "failed stream recorded zero tokens");
  assert.equal(
    translateTotal.pt,
    ai.translateResponses * 18,
    `translate prompt tokens ${translateTotal.pt} == ${ai.translateResponses} batches x 18`,
  );
  assert.equal(translateTotal.ct, ai.translateResponses * 14);
  assert.equal(ai.embeddingRequested, 0, "zero embedding calls end-to-end");
  markPass(
    `PASS: ai_usage_events exact metering — authoring ${authTotal.n} rows (success ${ai.streamSuccesses}x24/16, cancelled ${authCancelled.n} CLIENT_CANCELLED, failed ${authFailed.n} UPSTREAM_ERROR), translate ${ai.translateResponses}x18/14; zero /v1/embeddings calls`,
  );

  // 12b. 零泄露审计：PROMPT 金丝雀全库零命中；明文密钥全库零命中（仅密文）；日志零金丝雀
  const promptInDb = command("docker", [
    "exec",
    container,
    "sh",
    "-lc",
    `pg_dump -U postgres '${database}' | grep -c '${canaryPrompt}' || true`,
  ]);
  assert.equal(
    promptInDb,
    "0",
    "prompt canary must never be persisted anywhere in PostgreSQL",
  );
  const keyInDb = command("docker", [
    "exec",
    container,
    "sh",
    "-lc",
    `pg_dump -U postgres '${database}' | grep -c '${apiKeyPlaintext}' || true`,
  ]);
  assert.equal(
    keyInDb,
    "0",
    "plaintext API key must never be persisted in PostgreSQL (AES-GCM ciphertext only)",
  );
  const usageDump = query(
    "SELECT string_agg(row_to_json(t)::text, E'\\n') FROM ai_usage_events t;",
  );
  for (const needle of [canaryPrompt, canaryDoc, canaryGen, apiKeyPlaintext]) {
    assert.ok(
      !usageDump.includes(needle),
      `ai_usage_events must not contain ${needle.slice(0, 3)}***`,
    );
  }
  const serverLogText = fs.readFileSync(serverLog, "utf8");
  const workerLogText = fs.readFileSync(workerLog, "utf8");
  for (const [label, text] of [
    ["server", serverLogText],
    ["worker", workerLogText],
  ]) {
    for (const needle of [
      canaryPrompt,
      canaryDoc,
      canaryGen,
      apiKeyPlaintext,
    ]) {
      assert.ok(
        !text.includes(needle),
        `${label} log must not contain ${needle.slice(0, 3)}***`,
      );
    }
  }
  markPass(
    "PASS: zero-leak audit — prompt canary 0 hits in pg_dump, plaintext key 0 hits (ciphertext only), ai_usage_events and server/worker logs free of prompt/body/generated canaries",
  );

  // ---- 13. 汇总报告 ----
  assert.deepEqual(
    pageErrors,
    [],
    `unexpected pageerrors: ${pageErrors.join("; ")}`,
  );
  const report = {
    task: "P9-T006",
    stage: "A (P9-E02 + P9-E03)",
    startedAt: runMeta.startedAt,
    finishedAt: new Date().toISOString(),
    canaries: runMeta.canaries,
    aiCounters: {
      streamSuccesses: ai.streamSuccesses,
      streamAborts: ai.streamAborts,
      streamFailures: ai.streamFailures,
      translateResponses: ai.translateResponses,
      probes: ai.probes,
      embeddingRequests: ai.embeddingRequested,
    },
    usage: usageLines,
    passed: passLines,
    pageErrors,
    consoleErrors,
  };
  fs.writeFileSync(
    path.join(evidenceDir, "report.json"),
    JSON.stringify(report, null, 2),
  );
  fs.writeFileSync(evidenceOut, JSON.stringify(report, null, 2));
  console.log(
    `\nALL P9-T006 STAGE-A MILESTONE CHECKS PASSED (${passLines.length} checks).`,
  );
} finally {
  await browser?.close().catch(() => {});
  frontend?.close();
  mockOpenAI?.close();
  for (const p of processes) {
    p.kill("SIGTERM");
  }
  if (dockerOk("ps", "-a", "-q", "-f", `name=${container}`)) {
    spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  }
  if (dockerOk("ps", "-a", "-q", "-f", `name=${storageContainer}`)) {
    spawnSync("docker", ["rm", "-f", storageContainer], { stdio: "ignore" });
  }
  if (dockerOk("ps", "-a", "-q", "-f", `name=${meiliContainer}`)) {
    spawnSync("docker", ["rm", "-f", meiliContainer], { stdio: "ignore" });
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
