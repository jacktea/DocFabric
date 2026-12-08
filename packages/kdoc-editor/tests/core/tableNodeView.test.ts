import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { getSchema } from "@tiptap/core";
import type { EditorView, ViewMutationRecord } from "@tiptap/pm/view";
import {
  editorExtensions,
  TableNodeView,
  buildTableDomAttributes,
} from "../../src/core/index.ts";
import {
  Button,
  Input,
  Textarea,
  Switch,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Dialog,
  DialogContent,
  DialogTitle,
  KdocEditorThemeContext,
} from "../../dist/react/chrome/EditorPrimitives.js";
import { FloatingCards } from "../../dist/react/chrome/ColorPickerPanels.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const stylesPath = path.resolve(here, "../../src/core/styles.css");
const themePath = path.resolve(here, "../../src/core/theme.css");
const schema = getSchema(editorExtensions);

const createTableNode = (id = "t-nv-1", sized = false) =>
  schema.nodes.table.create({ id }, [
    schema.nodes.tableRow.create(null, [
      schema.nodes.tableHeader.create({ colwidth: sized ? [140] : null }, [
        schema.nodes.paragraph.create(null, [schema.text("H1")]),
      ]),
      schema.nodes.tableHeader.create({ colwidth: sized ? [160] : null }, [
        schema.nodes.paragraph.create(null, [schema.text("H2")]),
      ]),
    ]),
    schema.nodes.tableRow.create(null, [
      schema.nodes.tableCell.create({ colwidth: sized ? [140] : null }, [
        schema.nodes.paragraph.create(),
      ]),
      schema.nodes.tableCell.create({ colwidth: sized ? [160] : null }, [
        schema.nodes.paragraph.create(null, [schema.text("Cell")]),
      ]),
    ]),
  ]);

const setupDom = () => {
  const win = new Window({ url: "http://localhost/" });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    HTMLElement: win.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    win,
    restore: () => {
      Object.assign(globalThis, prev);
      win.close();
    },
  };
};

test("TableNodeView mounts .kdoc-table-scroll[tabindex=0] > table.kdoc-table > tbody", () => {
  const domEnv = setupDom();
  try {
    const viewDom = domEnv.win.document.createElement("div");
    domEnv.win.document.body.appendChild(viewDom);
    const mockView = { dom: viewDom, editable: true } as unknown as EditorView;
    const node = createTableNode("t-mount", true);
    const nv = new TableNodeView({ node, view: mockView });

    assert.equal(nv.dom.tagName, "DIV");
    assert.equal(nv.dom.className, "kdoc-table-scroll");
    assert.equal(nv.dom.getAttribute("tabindex"), "0");
    assert.equal(nv.table.tagName, "TABLE");
    assert.equal(nv.table.className, "kdoc-table");
    assert.equal(nv.table.getAttribute("data-block-id"), "t-mount");
    assert.equal(nv.table.getAttribute("data-node"), "table");
    assert.equal(nv.table.getAttribute("data-table-sized"), "true");
    assert.equal(nv.table.getAttribute("style"), "width: 300px");
    assert.equal(nv.contentDOM.tagName, "TBODY");
    assert.equal(nv.contentDOM.parentElement, nv.table);

    nv.destroy();
  } finally {
    domEnv.restore();
  }
});

test("TableNodeView suspends tabindex on pointerdown in editable mode and restores on pointerup", () => {
  const domEnv = setupDom();
  try {
    const viewDom = domEnv.win.document.createElement("div");
    domEnv.win.document.body.appendChild(viewDom);
    const mockView = { dom: viewDom, editable: true } as unknown as EditorView;
    const nv = new TableNodeView({ node: createTableNode(), view: mockView });
    domEnv.win.document.body.appendChild(nv.dom);

    assert.equal(nv.dom.getAttribute("tabindex"), "0");

    nv.dom.dispatchEvent(
      new domEnv.win.MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(
      nv.dom.hasAttribute("tabindex"),
      false,
      "tabindex must be removed before browser mousedown focus fires",
    );

    domEnv.win.document.dispatchEvent(
      new domEnv.win.MouseEvent("mouseup", { bubbles: true }),
    );
    assert.equal(
      nv.dom.getAttribute("tabindex"),
      "0",
      "tabindex=0 must be restored after pointer interaction ends",
    );

    // Read-only mode keeps tabindex="0" untouched across clicks.
    const roView = { dom: viewDom, editable: false } as unknown as EditorView;
    const roNv = new TableNodeView({ node: createTableNode(), view: roView });
    domEnv.win.document.body.appendChild(roNv.dom);
    roNv.dom.dispatchEvent(
      new domEnv.win.MouseEvent("mousedown", { bubbles: true }),
    );
    assert.equal(roNv.dom.getAttribute("tabindex"), "0");

    nv.destroy();
    roNv.destroy();
  } finally {
    domEnv.restore();
  }
});

test("TableNodeView ignores wrapper attribute mutations and updates table attributes cleanly", () => {
  const domEnv = setupDom();
  try {
    const viewDom = domEnv.win.document.createElement("div");
    const mockView = { dom: viewDom, editable: true } as unknown as EditorView;
    const nv = new TableNodeView({
      node: createTableNode("t-a", false),
      view: mockView,
    });

    assert.equal(
      nv.ignoreMutation({
        type: "attributes",
        target: nv.dom,
        attributeName: "tabindex",
      } as unknown as ViewMutationRecord),
      true,
    );
    assert.equal(
      nv.ignoreMutation({
        type: "attributes",
        target: nv.table,
        attributeName: "style",
      } as unknown as ViewMutationRecord),
      true,
    );
    assert.equal(
      nv.ignoreMutation({
        type: "selection",
        target: nv.contentDOM,
      } as unknown as ViewMutationRecord),
      false,
    );
    assert.equal(
      nv.ignoreMutation({
        type: "childList",
        target: nv.contentDOM,
      } as unknown as ViewMutationRecord),
      false,
    );

    const sizedNode = createTableNode("t-b", true);
    assert.equal(nv.update(sizedNode), true);
    const attrs = buildTableDomAttributes(sizedNode);
    assert.equal(attrs.blockId, "t-b");
    assert.equal(attrs.sized, true);
    assert.equal(nv.table.getAttribute("data-block-id"), "t-b");
    assert.equal(nv.table.getAttribute("data-table-sized"), "true");
    assert.equal(nv.table.getAttribute("style"), "width: 300px");

    const paragraphNode = schema.nodes.paragraph.create();
    assert.equal(nv.update(paragraphNode), false);

    nv.destroy();
  } finally {
    domEnv.restore();
  }
});

test("EditorPrimitives expose data-slot & SVG icons and styles.css harmonizes .editor-bubble-select", async () => {
  const domEnv = setupDom();
  try {
    const container = domEnv.win.document.createElement("div");
    domEnv.win.document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(
          KdocEditorThemeContext.Provider,
          { value: "dark" },
          React.createElement(
            "div",
            null,
            React.createElement(Button, null, "Btn"),
            React.createElement(Input, { defaultValue: "x" }),
            React.createElement(Textarea, { defaultValue: "y" }),
            React.createElement(Switch, { checked: true }),
            React.createElement(
              Select,
              { value: "default", open: true },
              React.createElement(
                SelectTrigger,
                { size: "sm", className: "editor-bubble-select" },
                React.createElement(SelectValue, null),
              ),
              React.createElement(
                SelectContent,
                { minWidth: 92, className: "editor-bubble-select-content" },
                React.createElement(
                  SelectItem,
                  { value: "default" },
                  "默认字号",
                ),
                React.createElement(SelectItem, { value: "20" }, "20"),
              ),
            ),
          ),
        ),
      );
    });

    assert.ok(container.querySelector('[data-slot="button"]'));
    assert.ok(container.querySelector('[data-slot="input"]'));
    assert.ok(container.querySelector('[data-slot="textarea"]'));
    assert.ok(container.querySelector('[data-slot="switch"]'));
    const trigger = container.querySelector('[data-slot="select-trigger"]');
    assert.ok(trigger);
    assert.ok(
      trigger.querySelector(".kdoc-ui-select-chevron svg"),
      "SelectTrigger must render SVG chevron icon",
    );
    const selectedCheck = domEnv.win.document.querySelector(
      '.kdoc-ui-select-item[data-selected="true"] .kdoc-ui-select-check svg',
    );
    assert.ok(selectedCheck, "Selected SelectItem must render SVG check icon");
    const portalContent = domEnv.win.document.querySelector<HTMLElement>(
      ".kdoc-ui-select-content",
    );
    assert.equal(portalContent?.getAttribute("data-kdoc-editor-theme"), "dark");
    assert.equal(portalContent?.getAttribute("data-kdoc-editor-portal"), "");
    assert.equal(portalContent?.getAttribute("data-slot"), "select-content");
    assert.ok(
      portalContent?.classList.contains("editor-bubble-select-content"),
      "SelectContent forwards compact bubble className",
    );
    assert.equal(
      portalContent?.style.minWidth,
      "92px",
      "compact font-size select uses 92px minWidth matching TablePopToolbar",
    );

    await act(async () => {
      root.unmount();
    });
  } finally {
    domEnv.restore();
  }

  const css = fs.readFileSync(stylesPath, "utf8");
  assert.match(
    css,
    /\.editor-bubble \.editor-bubble-select\s*\{[^}]*font-weight:\s*500;[^}]*font-variant-numeric:\s*tabular-nums;[^}]*border:\s*0;[^}]*border-radius:\s*8px;[^}]*background:\s*transparent;/s,
  );
  assert.match(
    css,
    /\.editor-bubble \.editor-bubble-select:focus-visible\s*\{[^}]*outline-offset:\s*-2px;/s,
  );
  assert.match(css, /\.kdoc-ui-select-trigger:focus-visible\s*\{/);
  assert.match(
    css,
    /\.kdoc-ui-select-content\s*\{[^}]*max-height:\s*320px;[^}]*border-radius:\s*12px;[^}]*padding:\s*4px;/s,
  );
  assert.match(
    css,
    /\.kdoc-ui-select-item\s*\{[^}]*min-height:\s*32px;[^}]*font-size:\s*13px;/s,
  );
  assert.match(
    css,
    /\.editor-bubble\s+\.editor-bubble-select\[aria-expanded="true"\]\s+\.kdoc-ui-select-chevron\s*\{[^}]*transform:\s*rotate\(180deg\);/s,
  );
  assert.match(css, /\.kdoc-classic-popover--compact/);

  const themeCss = fs.readFileSync(themePath, "utf8");
  assert.match(
    themeCss,
    /\[data-kdoc-editor-portal\]\[data-kdoc-editor-theme="dark"\]/,
  );
  assert.match(
    themeCss,
    /\[data-kdoc-editor-portal\]\[data-kdoc-editor-theme="light"\]/,
  );
});

test("DialogContent and FloatingCards emit unified data-kdoc-editor-portal and inherit or forward theme", async () => {
  const domEnv = setupDom();
  try {
    const anchor = domEnv.win.document.createElement("button");
    domEnv.win.document.body.appendChild(anchor);
    const container = domEnv.win.document.createElement("div");
    domEnv.win.document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(
          KdocEditorThemeContext.Provider,
          { value: "dark" },
          React.createElement(
            React.Fragment,
            null,
            React.createElement(
              Dialog,
              { open: true },
              React.createElement(
                DialogContent,
                null,
                React.createElement(DialogTitle, null, "Portal Dialog"),
              ),
            ),
            React.createElement(
              FloatingCards,
              { anchor, onClose: () => {}, deps: null },
              React.createElement("div", null, "Card"),
            ),
          ),
        ),
      );
    });

    const dialogOverlay = domEnv.win.document.querySelector<HTMLElement>(
      ".kdoc-ui-dialog-overlay",
    );
    assert.equal(dialogOverlay?.getAttribute("data-kdoc-editor-portal"), "");
    assert.equal(dialogOverlay?.getAttribute("data-kdoc-editor-theme"), "dark");

    const floatingCards = domEnv.win.document.querySelector<HTMLElement>(
      ".kdoc-floating-cards",
    );
    assert.equal(floatingCards?.getAttribute("data-kdoc-editor-portal"), "");
    assert.equal(floatingCards?.getAttribute("data-kdoc-editor-theme"), "dark");

    await act(async () => {
      root.render(
        React.createElement(
          KdocEditorThemeContext.Provider,
          { value: undefined },
          React.createElement(
            FloatingCards,
            { anchor, onClose: () => {}, deps: null },
            React.createElement("div", null, "Inherited"),
          ),
        ),
      );
    });
    const inheritedCards = domEnv.win.document.querySelector<HTMLElement>(
      ".kdoc-floating-cards",
    );
    assert.equal(inheritedCards?.getAttribute("data-kdoc-editor-portal"), "");
    assert.equal(
      inheritedCards?.hasAttribute("data-kdoc-editor-theme"),
      false,
      "inherited theme must not hardcode data-kdoc-editor-theme='light'",
    );

    await act(async () => {
      root.unmount();
    });
  } finally {
    domEnv.restore();
  }
});
