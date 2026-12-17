import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import {
  DOMParser as PMDOMParser,
  DOMSerializer,
  type ParseRule,
} from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { Window } from "happy-dom";
import {
  createEditorExtensions,
  editorStatePlugins,
  isSafeHref,
  normalizeSafeHref,
  sanitizeClipboardHtml,
  toKdocInput,
} from "../../src/core/index.ts";

class MockElement {
  readonly tagName: string;
  private attrs = new Map<string, string>();
  children: MockElement[] = [];
  parent: MockElement | null = null;
  checked = false;

  constructor(tagName: string, initialAttrs: Record<string, string> = {}) {
    this.tagName = tagName.toLowerCase();
    for (const [key, value] of Object.entries(initialAttrs)) {
      this.attrs.set(key, value);
    }
  }

  get attributes() {
    return Array.from(this.attrs.entries(), ([name, value]) => ({
      name,
      value,
    }));
  }

  appendChild(child: MockElement) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? this.attrs.get(name.toLowerCase()) ?? null;
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
    for (const key of this.attrs.keys()) {
      if (key.toLowerCase() === name.toLowerCase()) this.attrs.delete(key);
    }
  }

  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const selectors = selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const out: MockElement[] = [];
    const visit = (node: MockElement) => {
      for (const child of node.children) {
        if (selectors.some((sel) => matchesSimpleSelector(child, sel))) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function matchesSimpleSelector(el: MockElement, selector: string): boolean {
  if (selector === "*") return true;
  if (selector === "input[type='checkbox']") {
    return el.tagName === "input" && el.getAttribute("type") === "checkbox";
  }
  return el.tagName === selector.toLowerCase();
}

function findTagRule(
  rules: readonly ParseRule[] | undefined,
  tagPrefix: string,
) {
  const rule = rules?.find(
    (entry): entry is ParseRule & { tag: string; getAttrs?: Function } =>
      typeof entry.tag === "string" && entry.tag.startsWith(tagPrefix),
  );
  assert.ok(rule, `expected parseDOM rule for ${tagPrefix}`);
  return rule;
}

test("normalizeSafeHref and isSafeHref enforce KDoc link.href contract", () => {
  assert.equal(
    normalizeSafeHref("https://example.com/path?a=1#s"),
    "https://example.com/path?a=1#s",
  );
  assert.equal(
    normalizeSafeHref("http://localhost:3000"),
    "http://localhost:3000",
  );
  assert.equal(
    normalizeSafeHref("mailto:docs@example.com"),
    "mailto:docs@example.com",
  );
  assert.equal(normalizeSafeHref("#b_0123456789ab"), "#b_0123456789ab");

  assert.equal(
    normalizeSafeHref("  HTTPS://Example.COM/Docs?Q=1  "),
    "https://Example.COM/Docs?Q=1",
  );
  assert.equal(
    normalizeSafeHref("\tMAILTO:Team@Example.COM\n"),
    "mailto:Team@Example.COM",
  );

  assert.equal(normalizeSafeHref("#使用方法"), null);
  assert.equal(normalizeSafeHref("#-bad"), null);
  assert.equal(normalizeSafeHref("javascript:alert(1)"), null);
  assert.equal(normalizeSafeHref("https://example.com/has space"), null);
  assert.equal(normalizeSafeHref(""), null);

  assert.equal(isSafeHref("HTTPS://Example.COM/a"), true);
  assert.equal(isSafeHref("#使用方法"), false);
  assert.equal(isSafeHref("javascript:alert(1)"), false);
});

test("sanitizeClipboardHtml strips id/events/unsafe links and normalizes safe hrefs", () => {
  const prevDOMParser = (globalThis as { DOMParser?: unknown }).DOMParser;
  const body = new MockElement("body");
  const script = new MockElement("script");
  const heading = new MockElement("h2", {
    id: "使用方法",
    onclick: "alert(1)",
    style: "color: red; font-weight: bold; font-size: 24px; font-family: Arial",
  });
  const styledSpan = new MockElement("span", {
    style: "color: rgb(185, 28, 28); font-size: 20px; position: fixed",
  });
  const badSizeSpan = new MockElement("span", {
    style: "color: #1D4ED8; font-size: 9px",
  });
  const goodLink = new MockElement("a", {
    id: "lnk-1",
    href: "  HTTPS://Example.COM/Guide ",
    onmouseover: "evil()",
  });
  const badLink = new MockElement("a", {
    href: "#使用方法",
  });
  const jsLink = new MockElement("a", {
    href: "javascript:alert(1)",
  });
  body.appendChild(script);
  body.appendChild(heading);
  body.appendChild(styledSpan);
  body.appendChild(badSizeSpan);
  body.appendChild(goodLink);
  body.appendChild(badLink);
  body.appendChild(jsLink);

  (globalThis as { DOMParser: unknown }).DOMParser = class {
    parseFromString() {
      return {
        body,
        querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      };
    }
  };

  try {
    const result = sanitizeClipboardHtml(
      "<div>ignored</div>",
    ) as unknown as MockElement;
    assert.ok(result);
    assert.equal(body.children.includes(script), false);
    assert.equal(heading.getAttribute("id"), null);
    assert.equal(heading.getAttribute("onclick"), null);
    assert.equal(
      heading.getAttribute("style"),
      "font-weight: bold; font-size: 24px",
    );
    assert.equal(
      styledSpan.getAttribute("style"),
      "color: #b91c1c; font-size: 20px",
    );
    assert.equal(badSizeSpan.getAttribute("style"), "color: #1d4ed8");

    assert.equal(goodLink.getAttribute("id"), null);
    assert.equal(goodLink.getAttribute("onmouseover"), null);
    assert.equal(goodLink.getAttribute("href"), "https://Example.COM/Guide");

    assert.equal(badLink.getAttribute("href"), null);
    assert.equal(jsLink.getAttribute("href"), null);
  } finally {
    (globalThis as { DOMParser?: unknown }).DOMParser = prevDOMParser;
  }
});

test("schema parseDOM blocks Tiptap automatic DOM attribute injection on nodes and marks", () => {
  const schema = getSchema(createEditorExtensions());

  const h2Rule = findTagRule(schema.nodes.heading.spec.parseDOM, "h2");
  assert.deepEqual(
    h2Rule.getAttrs?.(
      new MockElement("h2", {
        id: "使用方法",
        level: "99",
        align: "middle",
        indent: "99",
      }) as never,
    ),
    { level: 2 },
  );

  const pRule = findTagRule(schema.nodes.paragraph.spec.parseDOM, "p");
  assert.deepEqual(
    pRule.getAttrs?.(
      new MockElement("p", {
        id: "12345",
        align: "middle",
        indent: "99",
      }) as never,
    ),
    {},
  );

  const olRule = findTagRule(schema.nodes.orderedList.spec.parseDOM, "ol");
  assert.deepEqual(
    olRule.getAttrs?.(
      new MockElement("ol", { id: "列表", start: "0" }) as never,
    ),
    { start: 1 },
  );
  assert.deepEqual(
    olRule.getAttrs?.(
      new MockElement("ol", { id: "列表", start: "5" }) as never,
    ),
    { start: 5 },
  );

  for (const [nodeName, tag] of [
    ["tableCell", "td"],
    ["tableHeader", "th"],
  ] as const) {
    const cellRule = findTagRule(schema.nodes[nodeName].spec.parseDOM, tag);
    assert.deepEqual(
      cellRule.getAttrs?.(
        new MockElement(tag, {
          id: "格",
          colspan: "1001",
          rowspan: "abc",
          backgroundcolor: "red",
          colwidth: "100",
        }) as never,
      ),
      { colspan: 1, rowspan: 1 },
    );
    assert.deepEqual(
      cellRule.getAttrs?.(
        new MockElement(tag, { colspan: "2", rowspan: "3" }) as never,
      ),
      { colspan: 2, rowspan: 3 },
    );
  }

  const tableRule = findTagRule(schema.nodes.table.spec.parseDOM, "table");
  assert.deepEqual(
    tableRule.getAttrs?.(
      new MockElement("table", {
        id: "表",
        borderstyle: "double",
        bordercolor: "red",
        borderwidth: "99",
      }) as never,
    ),
    {},
  );

  const taskRule = findTagRule(
    schema.nodes.taskItem.spec.parseDOM,
    "li[data-type='taskItem']",
  );
  assert.deepEqual(
    taskRule.getAttrs?.(
      new MockElement("li", {
        id: "任务",
        "data-type": "taskItem",
        "data-checked": "true",
        checked: "checked",
      }) as never,
    ),
    { checked: true },
  );

  const calloutRule = findTagRule(schema.nodes.callout.spec.parseDOM, "aside");
  assert.deepEqual(
    calloutRule.getAttrs?.(
      new MockElement("aside", {
        id: "提示",
        "data-kind": "warning",
        kind: "invalid",
      }) as never,
    ),
    { kind: "warning" },
  );

  const codeRule = findTagRule(schema.nodes.codeBlock.spec.parseDOM, "pre");
  const preEl = new MockElement("pre", {
    id: "代码",
    language: "bad lang!",
  });
  preEl.appendChild(new MockElement("code", { class: "language-ts" }));
  assert.deepEqual(codeRule.getAttrs?.(preEl as never), { language: "ts" });

  const hrRule = findTagRule(schema.nodes.horizontalRule.spec.parseDOM, "hr");
  assert.deepEqual(
    hrRule.getAttrs?.(new MockElement("hr", { id: "分隔线" }) as never),
    {},
  );

  const markRule = findTagRule(schema.marks.highlight.spec.parseDOM, "mark");
  assert.deepEqual(
    markRule.getAttrs?.(
      new MockElement("mark", { color: "yellow", opacity: "0.5" }) as never,
    ),
    {},
  );

  const linkRule = findTagRule(schema.marks.link.spec.parseDOM, "a[href]");
  assert.deepEqual(
    linkRule.getAttrs?.(
      new MockElement("a", { href: "  HTTPS://Example.COM/a  " }) as never,
    ),
    { href: "https://Example.COM/a" },
  );
  assert.equal(
    linkRule.getAttrs?.(new MockElement("a", { href: "#使用方法" }) as never),
    false,
  );
  assert.equal(
    linkRule.getAttrs?.(
      new MockElement("a", { href: "javascript:alert(1)" }) as never,
    ),
    false,
  );

  // link.href must still render in toDOM HTMLAttributes
  const renderedLink = schema.marks.link.spec.toDOM?.(
    schema.marks.link.create({ href: "https://example.com" }),
    true,
  ) as [string, Record<string, unknown>, number];
  assert.equal(renderedLink[1].href, "https://example.com");

  // textStyle parses valid hex/rgb color & integer px/pt font-size, rejects invalid values
  const textStyleRule = findTagRule(
    schema.marks.textStyle.spec.parseDOM,
    "span",
  );
  assert.deepEqual(
    textStyleRule.getAttrs?.(
      new MockElement("span", {
        class: "kdoc-text-style",
        style: "color: #B91C1C; font-size: 20px",
      }) as never,
    ),
    { color: "#b91c1c", fontSize: 20 },
  );
  assert.deepEqual(
    textStyleRule.getAttrs?.(
      new MockElement("span", {
        style: "color: rgb(29, 78, 216); font-size: 18pt",
      }) as never,
    ),
    { color: "#1d4ed8", fontSize: 24 },
  );
  assert.equal(
    textStyleRule.getAttrs?.(
      new MockElement("span", {
        color: "#b91c1c",
        fontSize: "20",
        style: "color: red; font-size: 9px",
      }) as never,
    ),
    false,
  );
});

test("appendTransaction repairs invalid block IDs while preserving valid IDs", () => {
  const schema = getSchema(createEditorExtensions());
  const legacyUuid = "b-f7a763ed-8017-46cf-a6e6-e5598cf3f2aa";
  const initial = EditorState.create({
    schema,
    doc: schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: legacyUuid },
          content: [{ type: "text", text: "既有段落" }],
        },
      ],
    }),
    plugins: editorStatePlugins(),
  });

  const invalidIds = [
    "使用方法",
    "-bad",
    12345 as unknown as string,
    "",
    "a".repeat(129),
  ];
  let tr = initial.tr;
  for (const [index, badId] of invalidIds.entries()) {
    const node = schema.nodeFromJSON({
      type: index === 0 ? "heading" : "paragraph",
      attrs: { id: badId, ...(index === 0 ? { level: 2 } : {}) },
      content: [{ type: "text", text: `block-${index}` }],
    });
    tr = tr.insert(tr.doc.content.size, node);
  }

  const next = initial.apply(tr);
  assert.equal(next.doc.child(0).attrs.id, legacyUuid);

  const kdocInput = toKdocInput(next.doc.toJSON());
  const kdoc = tiptapToKdoc(kdocInput);
  assert.equal(
    kdoc.ok,
    true,
    !kdoc.ok ? JSON.stringify(kdoc.issues) : undefined,
  );

  const ids = new Set<string>();
  next.doc.descendants((node) => {
    if (!node.isBlock) return;
    const id = node.attrs.id;
    assert.equal(typeof id, "string");
    assert.match(id, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
    assert.equal(ids.has(id), false);
    ids.add(id);
  });
  for (let i = 1; i < next.doc.childCount; i += 1) {
    assert.match(next.doc.child(i).attrs.id, /^b_[0-9a-hjkmnp-tv-z]{12}$/);
  }
});

test("copy-paste roundtrip preserves textStyle color and fontSize via DOMSerializer and sanitizeClipboardHtml", () => {
  const win = new Window();
  const prevDOMParser = (globalThis as { DOMParser?: unknown }).DOMParser;
  (globalThis as { DOMParser: unknown }).DOMParser = win.DOMParser;
  try {
    const schema = getSchema(createEditorExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p-copy" },
          content: [
            {
              type: "text",
              text: "彩色大字",
              marks: [
                {
                  type: "textStyle",
                  attrs: { color: "#b91c1c", fontSize: 24 },
                },
                { type: "bold" },
              ],
            },
            {
              type: "text",
              text: "只改颜色",
              marks: [{ type: "textStyle", attrs: { color: "#1d4ed8" } }],
            },
          ],
        },
      ],
    });
    const host = win.document.createElement("div");
    const serialized = DOMSerializer.fromSchema(schema).serializeFragment(
      doc.content,
      { document: win.document as unknown as Document },
    );
    host.appendChild(serialized);

    const body = sanitizeClipboardHtml(host.innerHTML);
    assert.ok(body);
    const parsedSlice = PMDOMParser.fromSchema(schema).parseSlice(body, {
      preserveWhitespace: "full",
    });
    const pastedParagraph = parsedSlice.content.firstChild;
    assert.ok(pastedParagraph);
    const first = pastedParagraph.child(0);
    assert.equal(first.text, "彩色大字");
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          first.marks.find((m) => m.type.name === "textStyle")?.attrs,
        ),
      ),
      { color: "#b91c1c", fontSize: 24 },
    );
    assert.ok(first.marks.some((m) => m.type.name === "bold"));

    const second = pastedParagraph.child(1);
    assert.equal(second.text, "只改颜色");
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          second.marks.find((m) => m.type.name === "textStyle")?.attrs,
        ),
      ),
      { color: "#1d4ed8", fontSize: null },
    );

    // 模拟浏览器将颜色转为 rgb() 并附加不支持属性时的粘贴
    const browserBody = sanitizeClipboardHtml(
      `<p><span style="color: rgb(5, 150, 105); font-size: 20px; font-family: sans-serif">外部富文本</span></p>`,
    );
    assert.ok(browserBody);
    const extSlice = PMDOMParser.fromSchema(schema).parseSlice(browserBody, {
      preserveWhitespace: "full",
    });
    const extText = extSlice.content.firstChild?.firstChild;
    assert.equal(extText?.text, "外部富文本");
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          extText?.marks.find((m) => m.type.name === "textStyle")?.attrs,
        ),
      ),
      { color: "#059669", fontSize: 20 },
    );
  } finally {
    (globalThis as { DOMParser?: unknown }).DOMParser = prevDOMParser;
    void win.close();
  }
});
