import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
  htmlToKdoc,
  isLoopbackHostname,
  isSafeExternalImageSrc,
  isSafeRenderImageSrc,
  kdocToHtml,
  kdocToHtmlDetailedAsync,
} from "../dist/index.js";
import { renderKdocToMarkdown } from "../dist/markdown.js";

test("isLoopbackHostname matches only localhost, 127.0.0.1, [::1], and ::1", () => {
  for (const host of [
    "localhost",
    "LOCALHOST",
    "127.0.0.1",
    "[::1]",
    "::1",
    " localhost ",
  ]) {
    assert.equal(isLoopbackHostname(host), true, `expected loopback: ${host}`);
  }
  for (const host of [
    "0.0.0.0",
    "127.0.0.2",
    "127.0.0.1.evil.com",
    "localhost.evil.com",
    "192.168.1.1",
    "example.com",
    "",
  ]) {
    assert.equal(
      isLoopbackHostname(host),
      false,
      `expected non-loopback: ${host}`,
    );
  }
});

test("allowLoopbackHttp allows only loopback http URLs and rejects remote http and userinfo", () => {
  const loopbackUrls = [
    "http://127.0.0.1:8080/asset/a.png",
    "http://localhost:3000/img/b.webp",
    "http://[::1]:9000/c.jpg",
    "HTTP://127.0.0.1:1234/d.png",
  ];
  for (const url of loopbackUrls) {
    assert.equal(
      isSafeExternalImageSrc(url),
      null,
      `must reject by default: ${url}`,
    );
    assert.equal(
      isSafeRenderImageSrc(url, { allowLoopbackHttp: true }),
      url.replace(/^HTTP:/, "http:"),
      `must allow with allowLoopbackHttp: ${url}`,
    );
  }

  for (const blocked of [
    "http://example.com/a.png",
    "http://127.0.0.2:8080/a.png",
    "http://127.0.0.1.evil.com/a.png",
    "http://0.0.0.0:8080/a.png",
    "http://user:pass@127.0.0.1:8080/a.png",
    "http://127.0.0.1:8080/icon.svg",
  ]) {
    assert.equal(
      isSafeRenderImageSrc(blocked, { allowLoopbackHttp: true }),
      null,
      `must remain rejected: ${blocked}`,
    );
  }
});

test("allowedImageSchemes allows explicit custom schemes and strictly blocks dangerous schemes", () => {
  const opts = {
    allowedImageSchemes: [
      "mygo",
      "APP-ASSET:",
      "javascript",
      "vbscript",
      "file",
    ],
  };
  assert.equal(
    isSafeRenderImageSrc("mygo://asset/123.png", opts),
    "mygo://asset/123.png",
  );
  assert.equal(
    isSafeRenderImageSrc("MYGO://asset/456.webp", opts),
    "mygo://asset/456.webp",
  );
  assert.equal(
    isSafeRenderImageSrc("app-asset://bucket/pic.png", opts),
    "app-asset://bucket/pic.png",
  );
  assert.equal(isSafeRenderImageSrc("other://asset/123.png", opts), null);
  assert.equal(isSafeRenderImageSrc("mygo://", opts), null);
  assert.equal(isSafeRenderImageSrc("mygo://javascript:alert(1)", opts), null);

  for (const dangerous of [
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
  ]) {
    assert.equal(isSafeRenderImageSrc(dangerous, opts), null, dangerous);
    assert.equal(isSafeExternalImageSrc(dangerous, opts), null, dangerous);
  }

  // An explicit whitelist also works for standard schemes that are not
  // javascript/vbscript/file; dangerous payloads remain filtered.
  assert.equal(
    isSafeRenderImageSrc("http://cdn.example.com/a.png", {
      allowedImageSchemes: ["http"],
    }),
    "http://cdn.example.com/a.png",
  );
  assert.equal(
    isSafeRenderImageSrc("data:image/png;base64,AAAA", {
      allowedImageSchemes: ["data"],
    }),
    "data:image/png;base64,AAAA",
  );
  assert.equal(
    isSafeRenderImageSrc("data:text/html,<script>alert(1)</script>", {
      allowedImageSchemes: ["data"],
    }),
    null,
  );
  assert.equal(
    isSafeRenderImageSrc("blob:https://example.com/123", {
      allowedImageSchemes: ["blob"],
    }),
    "blob:https://example.com/123",
  );
  assert.equal(
    isSafeRenderImageSrc("about:blank", { allowedImageSchemes: ["about"] }),
    "about:blank",
  );
  assert.equal(
    isSafeRenderImageSrc("filesystem:https://example.com/temp/a.png", {
      allowedImageSchemes: ["filesystem"],
    }),
    "filesystem:https://example.com/temp/a.png",
  );
});

test("policy propagates through kdocToHtml, kdocToHtmlDetailedAsync, kdocToMarkdown, htmlToKdoc, and adapters", async () => {
  const policy = {
    allowLoopbackHttp: true,
    allowedImageSchemes: ["mygo"],
  };
  const doc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "image",
        id: "img_lb",
        attrs: {
          src: "http://127.0.0.1:4321/local.png",
          altText: "loopback",
        },
      },
      {
        type: "image",
        id: "img_custom",
        attrs: {
          src: "mygo://asset/99.png",
          altText: "custom",
        },
      },
      {
        type: "image",
        id: "img_bad",
        attrs: {
          src: "javascript:alert(1)",
          altText: "bad",
        },
      },
    ],
  };

  const defaultHtml = kdocToHtml(doc, { imageSourceMode: "external-allowed" });
  assert.doesNotMatch(defaultHtml, /127\.0\.0\.1:4321/);
  assert.doesNotMatch(defaultHtml, /mygo:\/\/asset\/99\.png/);
  assert.doesNotMatch(defaultHtml, /javascript:/i);

  const policyHtml = kdocToHtml(doc, {
    imageSourceMode: "external-allowed",
    ...policy,
  });
  assert.match(policyHtml, /src="http:\/\/127\.0\.0\.1:4321\/local\.png"/);
  assert.match(policyHtml, /src="mygo:\/\/asset\/99\.png"/);
  assert.doesNotMatch(policyHtml, /javascript:/i);

  const extAdapter = createExternalUrlResourceAdapter(policy);
  const detailed = await kdocToHtmlDetailedAsync(doc, {
    imageSourceMode: "external-allowed",
    resourceAdapter: extAdapter,
  });
  try {
    assert.match(detailed.html, /src="http:\/\/127\.0\.0\.1:4321\/local\.png"/);
    assert.match(detailed.html, /src="mygo:\/\/asset\/99\.png"/);
    assert.doesNotMatch(detailed.html, /javascript:/i);
  } finally {
    detailed.release();
  }

  const md = renderKdocToMarkdown(doc, {
    imageSourceMode: "external-allowed",
    ...policy,
  });
  assert.match(md, /http:\/\/127\.0\.0\.1:4321\/local\.png/);
  assert.match(md, /mygo:\/\/asset\/99\.png/);
  assert.doesNotMatch(md, /javascript:/i);

  const imported = htmlToKdoc(
    `<img src="http://[::1]:7777/x.png" alt="v6"><img src="mygo://asset/7.png" alt="m"><img src="file:///etc/passwd" alt="f">`,
    { imageSourceMode: "external-allowed", ...policy },
  );
  const srcs = imported.document.content
    .filter((b) => b.type === "image")
    .map((b) => b.attrs?.src);
  assert.deepEqual(srcs, ["http://[::1]:7777/x.png", "mygo://asset/7.png"]);

  const hostAdapter = createHostUploadResourceAdapter({
    imageSourceMode: "external-allowed",
    ...policy,
    async upload() {
      return { assetId: "a1", assetVersion: 1 };
    },
  });
  assert.equal(
    (await hostAdapter.resolveImage({ src: "mygo://asset/1.png" })).status,
    "ready",
  );
  assert.equal(
    (await hostAdapter.resolveImage({ src: "http://127.0.0.1:9999/1.png" }))
      .status,
    "ready",
  );
  assert.equal(
    (await hostAdapter.resolveImage({ src: "file:///etc/passwd" })).status,
    "denied",
  );

  const inlineAdapter = createInlineBase64ResourceAdapter({
    allowExternalHttps: false,
    ...policy,
  });
  assert.equal(
    inlineAdapter.resolveImage({ src: "http://127.0.0.1:5000/a.png" }).status,
    "ready",
  );
  assert.equal(
    inlineAdapter.resolveImage({ src: "mygo://asset/2.png" }).status,
    "ready",
  );
  assert.equal(
    inlineAdapter.resolveImage({ src: "https://example.com/a.png" }).status,
    "denied",
  );
});
