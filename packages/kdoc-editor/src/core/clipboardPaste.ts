// 外部富文本粘贴的安全入口（2026-11-10 用户反馈修复）。
//
// 历史规则（P2-T005/P2-T021/P2-T025）把外部富 HTML 一律降级为纯文本。用户
// 要求复制 HTML/Markdown 内容时保留格式；这里改为"经封闭 schema 解析"：
// 1. 先移除脚本/样式/表单/媒体等不可映射元素，以及 on* 事件属性；
// 2. 链接只允许 http(s)、mailto 与块锚点；
// 3. 再交给 ProseMirror schema 的 DOMParser，只有 KDoc 已注册的节点与
//    mark 才会进入文档（未知标签、任意 HTML、外部图片均被丢弃）。
// 因此支持的格式严格等于 KDoc 合同，不引入通用 HTML 存储。
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import type { Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

const DROP_SELECTOR = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "svg",
  "math",
  "video",
  "audio",
  "canvas",
  "noscript",
  "template",
  "img",
].join(",");

const STRONG_STYLES = new Set(["font-weight", "font-style", "text-decoration"]);

// 与 KDoc link.href 合同保持一致：仅接受小写 http(s)/mailto 与合法块锚点，且不含空白。
const KDOC_HREF =
  /^(?:https?:\/\/[^\s<>"\\]+|mailto:[^\s<>"\\]+|#[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;

/**
 * 校验并归一化安全链接：裁剪前后空白、将 http(s)/mailto 协议转为小写，
 * 不满足 KDoc link.href 合同时返回 null。
 */
export function normalizeSafeHref(value: string): string | null {
  const normalized = value
    .trim()
    .replace(/^(https?:\/\/|mailto:)/i, (prefix) => prefix.toLowerCase());
  return KDOC_HREF.test(normalized) ? normalized : null;
}

export function isSafeHref(value: string): boolean {
  return normalizeSafeHref(value) !== null;
}

/** 过滤外部 HTML 中不可映射、可执行或越权的部分，返回 body 片段。 */
export function sanitizeClipboardHtml(html: string): HTMLElement | null {
  if (!html.trim()) return null;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  parsed.querySelectorAll(DROP_SELECTOR).forEach((element) => element.remove());
  parsed.querySelectorAll("*").forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name === "id" || name.startsWith("on")) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "href" || name === "src" || name === "action") {
        const safe = normalizeSafeHref(attribute.value);
        if (safe) {
          if (safe !== attribute.value)
            element.setAttribute(attribute.name, safe);
        } else {
          element.removeAttribute(attribute.name);
        }
        continue;
      }
      if (name === "style") {
        const kept = attribute.value
          .split(";")
          .map((declaration) => declaration.trim())
          .filter((declaration) => {
            const property = declaration.split(":")[0]?.trim().toLowerCase();
            return !!property && STRONG_STYLES.has(property);
          })
          .join("; ");
        if (kept) element.setAttribute("style", kept);
        else element.removeAttribute("style");
      }
    }
  });
  return parsed.body;
}

/**
 * HTML → 当前编辑器 schema 的 Slice 并替换选区。无法解析出任何内容时返回
 * false，调用方回退纯文本粘贴。
 */
export function pasteHtmlIntoView(view: EditorView, html: string): boolean {
  const body = sanitizeClipboardHtml(html);
  if (!body) return false;
  let slice: Slice;
  try {
    slice = PMDOMParser.fromSchema(view.state.schema).parseSlice(body, {
      preserveWhitespace: "full",
    });
  } catch {
    return false;
  }
  if (slice.content.size === 0) return false;
  view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
  return true;
}
