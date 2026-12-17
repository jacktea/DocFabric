import { FixtureAssetService } from "../fixtures/services/assetServiceFixture.ts";
// P2-T025 编辑器内图片直传的纯逻辑单测：先校验后上传（大小/空文件/非图片
// 守卫）、File → CreateAsset 请求体（标准 base64）、失败文案映射；并验证
// toKdocInput 保存边界对 display-only 单元格属性的剥离不误伤图片节点。
// NodeView 的懒加载与只读态点击预览属 DOM 行为，由浏览器走查覆盖。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_UPLOAD_BYTES,
  describeUploadFailure,
  fileToCreateAssetInput,
  imageFilesOf,
  validateUploadFile,
} from "@docfabric/kdoc-editor/core";
import { toKdocInput } from "@docfabric/kdoc-editor/core";

import {
  importEditorExternalImage,
  uploadFailureMessage,
  uploadPickerAsset,
} from "../services/adminAssetUpload.ts";

const pngFile = (name = "shot.png", size = 1024, type = "image/png") =>
  new File([new Uint8Array(size)], name, { type });

test("imageFilesOf 只保留图片文件（mediaType 与扩展名双口径）", () => {
  const files = [
    pngFile("a.png"),
    new File([new Uint8Array(8)], "b.txt", { type: "text/plain" }),
    new File([new Uint8Array(8)], "c.bin", {
      type: "application/octet-stream",
    }),
    new File([new Uint8Array(8)], "d.webp", { type: "" }),
  ];
  const kept = imageFilesOf(files);
  assert.deepEqual(
    kept.map((f) => f.name),
    ["a.png", "d.webp"],
  );
});

test("validateUploadFile：空文件/超 8 MiB/非图片各自拒绝", () => {
  assert.equal(validateUploadFile(pngFile("ok.png", 2048)).ok, true);
  assert.deepEqual(validateUploadFile(pngFile("empty.png", 0)), {
    ok: false,
    reason: "empty",
  });
  assert.deepEqual(
    validateUploadFile(pngFile("big.png", MAX_UPLOAD_BYTES + 1)),
    {
      ok: false,
      reason: "too-large",
    },
  );
  assert.deepEqual(
    validateUploadFile(
      new File([new Uint8Array(16)], "x.zip", { type: "application/zip" }),
    ),
    { ok: false, reason: "non-image" },
  );
});

test("fileToCreateAssetInput 产出 name/mediaType/标准 base64 content", async () => {
  const file = pngFile("hello.png", 3);
  const input = await fileToCreateAssetInput(file);
  assert.equal(input.name, "hello.png");
  assert.equal(input.mediaType, "image/png");
  // 3 个零字节 → base64 "AAAA"
  assert.equal(input.content, "AAAA");
});

test("fileToCreateAssetInput 大文件分块编码无栈溢出且长度正确", async () => {
  const file = pngFile("big.bin", 100_000);
  const input = await fileToCreateAssetInput(file);
  const decoded = Buffer.from(input.content, "base64");
  assert.equal(decoded.length, 100_000);
});

test("describeUploadFailure 映射权限/超限/服务器/未知失败", () => {
  assert.match(describeUploadFailure({ status: 403 }), /权限/);
  assert.match(describeUploadFailure({ status: 413 }), /8 MiB/);
  assert.match(describeUploadFailure({ status: 503 }), /稍后重试/);
  assert.match(describeUploadFailure(new Error("网络中断")), /网络中断/);
  assert.match(describeUploadFailure(undefined), /上传失败/);
});

test("toKdocInput 剥离单元格 display-only 属性但不触碰 image 节点", () => {
  const json = {
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "img-1", assetId: "ast-1", altText: "" },
      },
      {
        type: "table",
        attrs: { id: "tbl-1" },
        content: [
          {
            type: "tableRow",
            attrs: { id: "tr-1" },
            content: [
              {
                type: "tableCell",
                attrs: { id: "c-1", colspan: 1, rowspan: 1, colwidth: null },
                content: [],
              },
            ],
          },
        ],
      },
    ],
  };
  const out = toKdocInput(json as never);
  assert.deepEqual(out.content?.[0].attrs, {
    id: "img-1",
    assetId: "ast-1",
    altText: "",
  });
  const cell = (out.content?.[1] as never as { content: never[] })
    .content[0] as {
    content: { attrs: Record<string, unknown> }[];
  };
  assert.deepEqual(cell.content[0].attrs, { id: "c-1" });
});

test("FixtureAssetService.importAssetFromUrl 与 importEditorExternalImage 正常落库并映射失败码", async () => {
  const assets = new FixtureAssetService();
  const imported = await importEditorExternalImage(assets, "project-airplm", {
    url: "https://cdn.example.com/diagrams/flow.png?v=2",
    altText: "流程示意图",
  });
  assert.ok(imported.assetId);
  assert.equal(imported.assetVersion, 1);

  const stored = await assets.getAsset(imported.assetId);
  assert.equal(stored.value.name, "flow.png");
  assert.equal(stored.value.defaultAltText, "流程示意图");

  await assert.rejects(
    () =>
      importEditorExternalImage(assets, "project-airplm", {
        url: "javascript:alert(1)",
      }),
    /图片链接地址无效/,
  );

  assert.match(
    uploadFailureMessage({
      body: { errors: [{ pointer: "/url", code: "ssrf_blocked" }] },
    }),
    /安全策略限制/,
  );
  assert.match(
    uploadFailureMessage({
      body: { errors: [{ pointer: "/url", code: "fetch_failed" }] },
    }),
    /下载失败/,
  );
  assert.match(
    uploadFailureMessage({
      body: { errors: [{ pointer: "/url", code: "file_too_large" }] },
    }),
    /8 MiB/,
  );
});

test("uploadPickerAsset 支持图片与 PDF 附件上传，严格校验类型/大小并传入目标文件夹", async () => {
  const assets = new FixtureAssetService();
  const folder = (
    await assets.createAssetFolder("project-airplm", {
      name: "设计图库",
    })
  ).value;

  // 图片上传到指定文件夹
  const imgResult = await uploadPickerAsset(
    assets,
    "project-airplm",
    pngFile("diagram.png", 256, "image/png"),
    { mode: "image", folderId: folder.assetFolderId },
  );
  assert.equal(imgResult.asset.name, "diagram.png");
  assert.equal(imgResult.version.mediaType, "image/png");
  const imgPage = await assets.queryAssets("project-airplm", {
    folderId: folder.assetFolderId,
    q: "diagram.png",
  });
  assert.equal(imgPage.items.length, 1);
  assert.equal(imgPage.items[0].assetId, imgResult.asset.assetId);

  // PDF 附件上传
  const pdfFile = new File([new Uint8Array(512)], "manual.pdf", {
    type: "application/pdf",
  });
  const pdfResult = await uploadPickerAsset(assets, "project-airplm", pdfFile, {
    mode: "attachment",
    folderId: null,
  });
  assert.equal(pdfResult.asset.name, "manual.pdf");
  assert.equal(pdfResult.version.mediaType, "application/pdf");

  // 模式隔离：图片模式拒绝 PDF，附件模式拒绝图片
  await assert.rejects(
    () =>
      uploadPickerAsset(assets, "project-airplm", pdfFile, { mode: "image" }),
    /仅支持 PNG、JPEG、WebP 与 SVG/,
  );
  await assert.rejects(
    () =>
      uploadPickerAsset(assets, "project-airplm", pngFile("x.png"), {
        mode: "attachment",
      }),
    /仅支持 PDF 文件/,
  );
  await assert.rejects(
    () =>
      uploadPickerAsset(assets, "project-airplm", pngFile("empty.png", 0), {
        mode: "image",
      }),
    /空文件无法上传/,
  );
  await assert.rejects(
    () =>
      uploadPickerAsset(
        assets,
        "project-airplm",
        pngFile("huge.png", MAX_UPLOAD_BYTES + 1),
        { mode: "image" },
      ),
    /8 MiB/,
  );
});
