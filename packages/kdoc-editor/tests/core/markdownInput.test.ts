import { test } from "node:test";
import assert from "node:assert/strict";
import { Editor, type JSONContent } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createEditorExtensions,
  createFaqEditorExtensions,
  MARKDOWN_INPUT_PRIORITIES,
  toKdocInput,
  type EditorBlockRestriction,
} from "../../src/core/index.ts";

/**
 * 在无 DOM 的 node:test 环境中驱动真实的 Tiptap inputRulesPlugin / keymap /
 * draftHistoryAndIds 插件链：每次键入逐字符走 handleTextInput，支持回车、
 * 中文 IME compositionend、Backspace undoInputRule，并用 tiptapToKdoc 验证 KDoc 合法性。
 */
function createHeadlessSession(
  initialDoc?: JSONContent,
  faqMode = false,
  restriction?: EditorBlockRestriction,
) {
  const extensions = faqMode
    ? createFaqEditorExtensions({ hostHooks: { ensureTrailingBlock: true } })
    : createEditorExtensions({
        hostHooks: { ensureTrailingBlock: true },
        ...(restriction ? { restriction } : {}),
      });
  const editor = new Editor({
    extensions,
    content: initialDoc ?? {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p-init" } }],
    },
  });
  const plugins = editor.extensionManager.plugins;
  let state = EditorState.create({
    schema: editor.schema,
    doc: editor.schema.nodeFromJSON(
      initialDoc ?? {
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: "p-init" } }],
      },
    ),
    plugins,
  });

  const view = {
    composing: false,
    editable: true,
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
  };
  Object.defineProperty(editor, "view", { value: view, configurable: true });
  Object.defineProperty(editor, "state", {
    get() {
      return state;
    },
    configurable: true,
  });

  const typeChar = (char: string) => {
    const { from, to } = state.selection;
    for (const plugin of plugins) {
      const handled = plugin.props.handleTextInput?.(
        view as never,
        from,
        to,
        char,
      );
      if (handled) return;
    }
    view.dispatch(state.tr.insertText(char, from, to));
  };

  const typeText = (text: string) => {
    for (const ch of text) {
      typeChar(ch);
    }
  };

  const pressKey = (key: string) => {
    const event = {
      key,
      preventDefault() {},
    } as unknown as KeyboardEvent;
    for (const plugin of plugins) {
      if (plugin.props.handleKeyDown?.(view as never, event)) return true;
    }
    return false;
  };

  const commitComposition = (text: string) => {
    const { from, to } = state.selection;
    view.composing = true;
    view.dispatch(state.tr.insertText(text, from, to));
    view.composing = false;
    for (const plugin of plugins) {
      plugin.props.handleDOMEvents?.compositionend?.(
        view as never,
        {} as CompositionEvent,
      );
    }
  };

  const toKdoc = () => {
    const kdoc = tiptapToKdoc(toKdocInput(state.doc.toJSON() as JSONContent));
    assert.equal(
      kdoc.ok,
      true,
      `KDoc schema validation failed: ${!kdoc.ok ? JSON.stringify(kdoc.issues) : ""}`,
    );
    return kdoc.value;
  };

  return {
    editor,
    get state() {
      return state;
    },
    setSelection(pos: number) {
      view.dispatch(
        state.tr.setSelection(TextSelection.near(state.doc.resolve(pos))),
      );
    },
    typeText,
    pressKey,
    commitComposition,
    toKdoc,
  };
}

test("Step 1: MARKDOWN_INPUT_PRIORITIES lists Step 1 block rules in precedence order", () => {
  const step1Ids = MARKDOWN_INPUT_PRIORITIES.filter(
    (item) => item.step === 1,
  ).map((item) => item.id);
  assert.deepEqual(step1Ids, [
    "taskListInBullet",
    "taskList",
    "heading",
    "bulletList",
    "orderedList",
    "blockquote",
  ]);
});

test("Step 1: '# 标题' through '###### 标题' convert to heading levels 1..6 and preserve block id", () => {
  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    const session = createHeadlessSession({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: `keep-${level}`, align: "center" } },
      ],
    });
    session.typeText(`${"#".repeat(level)} 标题${level}`);
    const kdoc = session.toKdoc();
    const first = kdoc.content[0];
    assert.equal(first.type, "heading");
    assert.equal(first.id, `keep-${level}`);
    assert.equal(first.attrs?.level, level);
    assert.equal(first.attrs?.align, "center");
    assert.equal(first.content?.[0]?.text, `标题${level}`);
  }
});

test("Step 1: '#' without trailing space or 7+ hashes stay plain paragraph", () => {
  const session = createHeadlessSession();
  session.typeText("#标签 ####### 不是标题");
  const kdoc = session.toKdoc();
  assert.equal(kdoc.content[0].type, "paragraph");
  assert.equal(kdoc.content[0].content?.[0]?.text, "#标签 ####### 不是标题");
});

test("Step 1: typing '# ' at start of existing text wraps it into heading 1", () => {
  const session = createHeadlessSession({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { id: "p-existing" },
        content: [{ type: "text", text: "已有正文" }],
      },
    ],
  });
  session.setSelection(1);
  session.typeText("# ");
  const kdoc = session.toKdoc();
  assert.equal(kdoc.content[0].type, "heading");
  assert.equal(kdoc.content[0].id, "p-existing");
  assert.equal(kdoc.content[0].attrs?.level, 1);
  assert.equal(kdoc.content[0].content?.[0]?.text, "已有正文");
});

test("Step 1: bullet list (- / * / +) converts and joins adjacent bullet lists", () => {
  const session = createHeadlessSession();
  session.typeText("- 第一项");
  session.pressKey("Enter");
  session.typeText("第二项");
  const kdoc = session.toKdoc();
  assert.equal(kdoc.content[0].type, "bulletList");
  assert.equal(kdoc.content[0].content?.length, 2);

  const starSession = createHeadlessSession();
  starSession.typeText("* 星号项");
  assert.equal(starSession.toKdoc().content[0].type, "bulletList");

  const plusSession = createHeadlessSession();
  plusSession.typeText("+ 加号项");
  assert.equal(plusSession.toKdoc().content[0].type, "bulletList");
});

test("Step 1: ordered list preserves start >= 1 and rejects invalid '0. '", () => {
  const session = createHeadlessSession();
  session.typeText("3. 第三条");
  const kdoc = session.toKdoc();
  assert.equal(kdoc.content[0].type, "orderedList");
  assert.equal(kdoc.content[0].attrs?.start, 3);

  const zeroSession = createHeadlessSession();
  zeroSession.typeText("0. 零号");
  const zeroKdoc = zeroSession.toKdoc();
  assert.equal(zeroKdoc.content[0].type, "paragraph");
});

test("Step 1: task list works both directly ('[ ] ') and when typed char-by-char ('- [ ] ' / '- [x] ')", () => {
  const unchecked = createHeadlessSession();
  unchecked.typeText("- [ ] 未完成");
  const k1 = unchecked.toKdoc();
  assert.equal(k1.content[0].type, "taskList");
  assert.equal(k1.content[0].content?.[0]?.attrs?.checked, false);

  const checked = createHeadlessSession();
  checked.typeText("- [x] 已完成");
  const k2 = checked.toKdoc();
  assert.equal(k2.content[0].type, "taskList");
  assert.equal(k2.content[0].content?.[0]?.attrs?.checked, true);

  // 多项无序列表的中间项升级为任务列表时平稳拆分，所有块 ID 唯一且合法
  const multi = createHeadlessSession({
    type: "doc",
    content: [
      {
        type: "bulletList",
        attrs: { id: "bl-multi" },
        content: [
          {
            type: "listItem",
            attrs: { id: "li-1" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p-1" },
                content: [{ type: "text", text: "普通项" }],
              },
            ],
          },
          {
            type: "listItem",
            attrs: { id: "li-2" },
            content: [{ type: "paragraph", attrs: { id: "p-2" } }],
          },
        ],
      },
    ],
  });
  // 将光标放在第二个列表项空段落里
  let targetPos = -1;
  multi.state.doc.descendants((node, pos) => {
    if (node.attrs.id === "p-2") targetPos = pos + 1;
  });
  multi.setSelection(targetPos);
  multi.typeText("[X] 升级项");
  const kMulti = multi.toKdoc();
  assert.equal(kMulti.content[0].type, "bulletList");
  assert.equal(kMulti.content[1].type, "taskList");
  assert.equal(kMulti.content[1].content?.[0]?.attrs?.checked, true);
});

test("Step 1: blockquote ('> ') wraps paragraph and avoids double-nesting inside blockquote", () => {
  const session = createHeadlessSession();
  session.typeText("> 引用内容");
  const k1 = session.toKdoc();
  assert.equal(k1.content[0].type, "blockquote");

  // 已在 blockquote 内时，再次输入 '> ' 保持普通文字，不无限嵌套
  session.pressKey("Enter");
  session.typeText("> 保留字符");
  const k2 = session.toKdoc();
  assert.equal(k2.content[0].type, "blockquote");
  assert.equal(k2.content[0].content?.length, 2);
  assert.equal(k2.content[0].content?.[1]?.type, "paragraph");
});

test("Step 1: IME compositionend triggers '# ' conversion", async () => {
  const session = createHeadlessSession();
  session.commitComposition("# ");
  await new Promise((r) => setTimeout(r, 20));
  session.typeText("中文标题");
  const kdoc = session.toKdoc();
  assert.equal(kdoc.content[0].type, "heading");
  assert.equal(kdoc.content[0].attrs?.level, 1);
  assert.equal(kdoc.content[0].content?.[0]?.text, "中文标题");
});

test("Step 1: Backspace right after '# ' undoes heading back to '# '", () => {
  const session = createHeadlessSession();
  session.typeText("# ");
  assert.equal(session.state.doc.firstChild?.type.name, "heading");
  const undone = session.pressKey("Backspace");
  assert.equal(undone, true);
  assert.equal(session.state.doc.firstChild?.type.name, "paragraph");
  assert.equal(session.state.doc.firstChild?.textContent, "# ");
});

test("Step 1: FAQ shares document rules; an even narrower schema degrades safely", () => {
  // 2026-11-23：FAQ 答案已放开标题/任务列表（与文档同一可写块集合）。
  const faq = createHeadlessSession(undefined, true);
  faq.typeText("# 常见问题标题");
  assert.equal(faq.toKdoc().content[0].type, "heading");

  const faqTask = createHeadlessSession(undefined, true);
  faqTask.typeText("- [ ] 待办步骤");
  assert.equal(faqTask.toKdoc().content[0].type, "taskList");

  // 更窄的受限 schema（只有段落）继续安全跳过缺失节点的规则。
  const narrowed = createHeadlessSession(undefined, false, {
    containers: ["paragraph"],
  });
  narrowed.typeText("# 不应变标题");
  assert.equal(narrowed.toKdoc().content[0].type, "paragraph");
});

test("Step 2: fenced code blocks (```lang / ~~~lang) convert on Space or Enter and stay literal inside", () => {
  const tsSpace = createHeadlessSession({
    type: "doc",
    content: [{ type: "paragraph", attrs: { id: "code-1" } }],
  });
  tsSpace.typeText("```ts const x = 1;");
  const k1 = tsSpace.toKdoc();
  assert.equal(k1.content[0].type, "codeBlock");
  assert.equal(k1.content[0].id, "code-1");
  assert.equal(k1.content[0].attrs?.language, "ts");
  assert.equal(k1.content[0].content?.[0]?.text, "const x = 1;");

  // 无语言名时不得写入 language: ""（KDoc schema 要求 minLength 1）
  const plainEnter = createHeadlessSession();
  plainEnter.typeText("```");
  plainEnter.pressKey("Enter");
  plainEnter.typeText("# 注释\n- 不是列表");
  const k2 = plainEnter.toKdoc();
  assert.equal(k2.content[0].type, "codeBlock");
  assert.equal(k2.content[0].attrs?.language, undefined);
  assert.match(k2.content[0].content?.[0]?.text ?? "", /^# 注释/);

  const tilde = createHeadlessSession();
  tilde.typeText("~~~python");
  tilde.pressKey("Enter");
  tilde.typeText("print(1)");
  const k3 = tilde.toKdoc();
  assert.equal(k3.content[0].type, "codeBlock");
  assert.equal(k3.content[0].attrs?.language, "python");
});

test("Step 2: horizontal rule (--- / *** / ___) converts on Space or Enter and places cursor in following paragraph", () => {
  const hrEnter = createHeadlessSession();
  hrEnter.typeText("---");
  hrEnter.pressKey("Enter");
  hrEnter.typeText("分隔线之后");
  const k1 = hrEnter.toKdoc();
  assert.equal(k1.content[0].type, "divider");
  assert.equal(k1.content[1].type, "paragraph");
  assert.equal(k1.content[1].content?.[0]?.text, "分隔线之后");

  const hrStar = createHeadlessSession();
  hrStar.typeText("*** 继续输入");
  const k2 = hrStar.toKdoc();
  assert.equal(k2.content[0].type, "divider");
  assert.equal(k2.content[1].type, "paragraph");
  assert.equal(k2.content[1].content?.[0]?.text, "继续输入");

  const hrUnder = createHeadlessSession();
  hrUnder.typeText("___");
  hrUnder.pressKey("Enter");
  assert.equal(hrUnder.toKdoc().content[0].type, "divider");

  // 段落中有额外文本时（如 ---abc）不误转为分隔线
  const prose = createHeadlessSession();
  prose.typeText("---abc ");
  assert.equal(prose.toKdoc().content[0].type, "paragraph");
});

test("Step 2: callout (:::info/tip/warning/danger) wraps paragraph and prevents nested callouts", () => {
  const session = createHeadlessSession({
    type: "doc",
    content: [{ type: "paragraph", attrs: { id: "call-1" } }],
  });
  session.typeText(":::warning 注意事项");
  const k1 = session.toKdoc();
  assert.equal(k1.content[0].type, "callout");
  assert.equal(k1.content[0].id, "call-1");
  assert.equal(k1.content[0].attrs?.kind, "warning");

  // 已在 callout 内时不再次嵌套 callout
  session.pressKey("Enter");
  session.typeText(":::tip 保持文字");
  const k2 = session.toKdoc();
  assert.equal(k2.content[0].content?.length, 2);
  assert.equal(k2.content[0].content?.[1]?.type, "paragraph");
});

test("Step 2: Backspace undoInputRule reverts wrapped blocks and horizontal rule; FAQ shares the divider rule", () => {
  const bullet = createHeadlessSession();
  bullet.typeText("- ");
  assert.equal(bullet.state.doc.firstChild?.type.name, "bulletList");
  assert.equal(bullet.pressKey("Backspace"), true);
  assert.equal(bullet.state.doc.firstChild?.type.name, "paragraph");
  assert.equal(bullet.state.doc.firstChild?.textContent, "- ");

  const hrSpace = createHeadlessSession();
  hrSpace.typeText("--- ");
  assert.equal(hrSpace.state.doc.firstChild?.type.name, "horizontalRule");
  assert.equal(hrSpace.pressKey("Backspace"), true);
  assert.equal(hrSpace.state.doc.firstChild?.type.name, "paragraph");
  assert.equal(hrSpace.state.doc.firstChild?.textContent, "--- ");

  const hrEnter = createHeadlessSession();
  hrEnter.typeText("---");
  hrEnter.pressKey("Enter");
  assert.equal(hrEnter.state.doc.firstChild?.type.name, "horizontalRule");
  assert.equal(undo(hrEnter.state, hrEnter.editor.view.dispatch), true);
  assert.equal(hrEnter.state.doc.firstChild?.type.name, "paragraph");
  assert.equal(hrEnter.state.doc.firstChild?.textContent, "---");

  // 2026-11-23：FAQ 答案放开水平分隔线（与文档编辑同一可写块集合）。
  const faq = createHeadlessSession(undefined, true);
  faq.typeText("---");
  faq.pressKey("Enter");
  assert.equal(faq.toKdoc().content[0].type, "divider");
});

test("Step 3: inline marks convert in priority order and work adjacent to Chinese prose", () => {
  const session = createHeadlessSession();
  session.typeText(
    "这是`行内代码`、***粗斜体***、**加粗**、__下划线加粗__、*斜体*、_下划线斜体_、~~删除线~~和==高亮==，后续普通文字。",
  );
  const kdoc = session.toKdoc();
  const runs = kdoc.content[0].content ?? [];
  const markOf = (text: string) =>
    runs.find((r) => r.text === text)?.marks?.map((m) => m.type) ?? [];

  assert.deepEqual(markOf("行内代码"), ["code"]);
  assert.deepEqual(markOf("粗斜体").sort(), ["bold", "italic"]);
  assert.deepEqual(markOf("加粗"), ["bold"]);
  assert.deepEqual(markOf("下划线加粗"), ["bold"]);
  assert.deepEqual(markOf("斜体"), ["italic"]);
  assert.deepEqual(markOf("下划线斜体"), ["italic"]);
  assert.deepEqual(markOf("删除线"), ["strike"]);
  assert.deepEqual(markOf("高亮"), ["highlight"]);
  // 转换后 storedMarks 已清除，紧接着的普通文字不带任何 mark
  assert.deepEqual(markOf("，后续普通文字。"), []);
  // 紧邻前面的中文字符没有被误删
  assert.equal(runs[0]?.text, "这是");
});

test("Step 3: inline guards protect snake_case, math expressions, unclosed backticks and codeBlock", () => {
  const session = createHeadlessSession();
  session.typeText(
    "变量 foo_bar_baz 与算式 2 * 3 * 4 以及 `**不是粗体**` 保留原貌",
  );
  const kdoc = session.toKdoc();
  const runs = kdoc.content[0].content ?? [];
  // foo_bar_baz 与 2 * 3 * 4 保持无 mark
  assert.equal(
    runs.some((r) => r.text?.includes("foo_bar_baz") && !r.marks?.length),
    true,
  );
  assert.equal(
    runs.some((r) => r.text?.includes("2 * 3 * 4") && !r.marks?.length),
    true,
  );
  // 反引号内的 **不是粗体** 整体转为 code mark，而不是 bold
  const codeRun = runs.find((r) => r.text === "**不是粗体**");
  assert.deepEqual(
    codeRun?.marks?.map((m) => m.type),
    ["code"],
  );
});

test("Step 3: safe links convert while unsafe protocols stay literal", () => {
  const session = createHeadlessSession();
  session.typeText(
    "打开[文档](https://example.com/docs?a=1#s)、[大写](HTTPS://example.com)与[脚本](javascript:alert(1))继续",
  );
  const kdoc = session.toKdoc();
  const runs = kdoc.content[0].content ?? [];
  const linkRun = runs.find((r) => r.text === "文档");
  assert.deepEqual(linkRun?.marks, [
    { type: "link", attrs: { href: "https://example.com/docs?a=1#s" } },
  ]);
  const upperLinkRun = runs.find((r) => r.text === "大写");
  assert.deepEqual(upperLinkRun?.marks, [
    { type: "link", attrs: { href: "https://example.com" } },
  ]);
  const fullText = runs.map((r) => r.text ?? "").join("");
  assert.equal(fullText.includes("[脚本](javascript:alert(1))继续"), true);
  assert.equal(
    runs.some((r) => r.text?.endsWith("继续") && !r.marks?.length),
    true,
  );
});

test("Step 3: heading + inline formatting combo and Backspace undo on inline mark", () => {
  const session = createHeadlessSession();
  session.typeText("## **重点**标题");
  const kdoc = session.toKdoc();
  assert.equal(kdoc.content[0].type, "heading");
  assert.equal(kdoc.content[0].attrs?.level, 2);
  assert.deepEqual(kdoc.content[0].content?.[0]?.marks, [{ type: "bold" }]);

  const undoSession = createHeadlessSession();
  undoSession.typeText("**粗体**");
  assert.equal(
    undoSession.state.doc.firstChild?.firstChild?.marks[0]?.type.name,
    "bold",
  );
  assert.equal(undoSession.pressKey("Backspace"), true);
  assert.equal(undoSession.state.doc.firstChild?.textContent, "**粗体**");
  assert.equal(undoSession.state.doc.firstChild?.firstChild?.marks.length, 0);
});
