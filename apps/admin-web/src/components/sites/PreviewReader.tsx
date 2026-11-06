import {
  Fragment,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import type { KDocNode } from "@docfabric/kdoc-tiptap";
import type {
  PreviewBindings,
  PreviewDocument,
  PreviewManifest,
  PreviewNavigation,
} from "./sitePreview.ts";
import { previewSafeHref } from "./sitePreview.ts";
import {
  cellBackgroundStyle,
  isResolvedColwidth,
} from "../../editor/tableDisplay.ts";
import { borderCss } from "../../editor/border.ts";
import {
  cssRgba,
  highlightColor,
  isContractColor,
  isContractOpacity,
} from "../../editor/color.ts";

export function PreviewReader({
  manifest,
  document,
  locale,
  resources,
  onNavigate,
}: {
  manifest: PreviewManifest;
  document: PreviewDocument | undefined;
  locale: string;
  resources: Record<string, string>;
  onNavigate: (route: string) => void;
}) {
  const navigate = (items: PreviewNavigation[]): ReactNode => (
    <ul className="space-y-2">
      {items.map((item, i) => {
        const target = item.target;
        const doc =
          target?.kind === "document"
            ? manifest.documents.find(
                (d) =>
                  d.documentId === target.documentId &&
                  d.locale.target === locale,
              )
            : undefined;
        return (
          <li key={i}>
            {doc ? (
              <button
                className="text-left text-sm underline-offset-4 hover:underline"
                onClick={() => onNavigate(doc.route)}
                aria-current={
                  document?.route === doc.route ? "page" : undefined
                }
              >
                {item.label}
              </button>
            ) : (
              <span className="text-sm font-medium">{item.label}</span>
            )}
            {item.children?.length ? (
              <div className="mt-2 pl-3">{navigate(item.children)}</div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
  const nodes = (
    list: KDocNode[],
    bindings: PreviewBindings,
    depth = 0,
  ): ReactNode =>
    list.map((node, index) => {
      const child = () => nodes(node.content ?? [], bindings, depth);
      const attrs = node.attrs ?? {};
      let result: ReactNode;
      switch (node.type) {
        case "text": {
          result = node.text ?? "";
          for (const mark of node.marks ?? []) {
            if (mark.type === "bold") result = <strong>{result}</strong>;
            else if (mark.type === "italic") result = <em>{result}</em>;
            else if (mark.type === "underline") result = <u>{result}</u>;
            else if (mark.type === "strike") result = <s>{result}</s>;
            else if (mark.type === "code")
              result = (
                <code className="rounded bg-slate-100 px-1">{result}</code>
              );
            else if (mark.type === "highlight") {
              // P2-T033：文字背景颜色/透明度；无 attrs 走默认黄色。
              const attrs = mark.attrs ?? {};
              const color = isContractColor(attrs.color)
                ? attrs.color
                : highlightColor;
              const opacity = isContractOpacity(attrs.opacity)
                ? attrs.opacity
                : 100;
              result = (
                <mark
                  style={
                    attrs.color !== undefined || attrs.opacity !== undefined
                      ? { backgroundColor: cssRgba(color, opacity) }
                      : undefined
                  }
                >
                  {result}
                </mark>
              );
            } else if (mark.type === "textStyle") {
              // P2-T033：文字颜色/字号与编辑器同语义（合同已保证取值域）。
              const attrs = mark.attrs ?? {};
              const style: { color?: string; fontSize?: string } = {};
              if (isContractColor(attrs.color)) style.color = attrs.color;
              if (
                typeof attrs.fontSize === "number" &&
                Number.isInteger(attrs.fontSize) &&
                attrs.fontSize >= 10 &&
                attrs.fontSize <= 72
              )
                style.fontSize = `${attrs.fontSize}px`;
              if (Object.keys(style).length)
                result = <span style={style}>{result}</span>;
            } else if (mark.type === "link") {
              // KDocMark 是 type 判别联合（P2-T029 增 textStyle），按 type
              // 收窄后才能读 href；渲染行为不变（格式渲染属后续阶段）。
              const href = previewSafeHref(mark.attrs?.href ?? "");
              if (href)
                result = (
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                    style={{ color: "var(--preview-link)" }}
                  >
                    {result}
                  </a>
                );
            }
          }
          break;
        }
        case "hardBreak":
          result = <br />;
          break;
        case "paragraph":
          result = <p className="my-3 leading-7">{child()}</p>;
          break;
        case "heading": {
          const level = Number(attrs.level);
          result =
            level === 1 ? (
              <h2 className="my-5 text-2xl font-semibold">{child()}</h2>
            ) : (
              <h3 className="my-4 text-lg font-semibold">{child()}</h3>
            );
          break;
        }
        case "taskList":
        case "bulletList":
          result = <ul className="list-disc space-y-2 pl-5">{child()}</ul>;
          break;
        case "orderedList":
        case "steps":
          result = <ol className="list-decimal space-y-2 pl-5">{child()}</ol>;
          break;
        case "taskItem":
          result = (
            <li>
              <input
                type="checkbox"
                checked={attrs.checked === true}
                disabled
                aria-label="任务完成状态"
              />
              {child()}
            </li>
          );
          break;
        case "listItem":
        case "step":
          result = <li>{child()}</li>;
          break;
        case "blockquote":
          result = (
            <blockquote className="border-l-4 border-slate-200 pl-4">
              {child()}
            </blockquote>
          );
          break;
        case "codeBlock":
          result = (
            <pre className="overflow-auto rounded-lg bg-slate-100 p-4 text-sm">
              <code>{child()}</code>
            </pre>
          );
          break;
        case "divider":
          result = <hr />;
          break;
        case "callout":
          result = (
            <aside
              className="my-4 rounded-lg border p-4"
              style={{
                backgroundColor: "var(--preview-container)",
                borderColor: "var(--preview-border)",
              }}
            >
              {child()}
            </aside>
          );
          break;
        case "table": {
          // P2-T033：表格整体外框与单元格 attrs 独立呈现。
          const border = borderCss(attrs);
          result = (
            <div className="overflow-auto">
              <table
                className="w-full border-collapse"
                {...(border ? { style: { border } } : {})}
              >
                {child()}
              </table>
            </div>
          );
          break;
        }
        case "tableRow":
          result = (
            <tbody>
              <tr>{child()}</tr>
            </tbody>
          );
          break;
        case "tableCell":
        case "tableHeader": {
          // P2-T031：表格单元格显示 attrs（colspan/rowspan 1..1000、解析后的
          // colwidth 数组、6 位 hex 底色）与编辑器同语义呈现；快照 attrs 已过
          // KDoc 校验，这里只做防御性读取，缺省保持既有自适应行为。判定与
          // 保存边界共用 editor/tableDisplay.ts 的纯逻辑。
          const widths = isResolvedColwidth(attrs.colwidth)
            ? attrs.colwidth
            : null;
          const style: Record<string, string> = {};
          if (widths)
            style.width = `${widths.reduce((sum, entry) => sum + entry, 0)}px`;
          // P2-T033：底色透明度与边框；显式 borderStyle:none 覆盖默认边框。
          const background = cellBackgroundStyle(
            attrs.backgroundColor,
            attrs.backgroundOpacity,
          );
          if (background) {
            const color = attrs.backgroundColor as string;
            const opacity = isContractOpacity(attrs.backgroundOpacity)
              ? attrs.backgroundOpacity
              : 100;
            style.backgroundColor = cssRgba(color, opacity);
          }
          const border = borderCss(attrs);
          if (border) style.border = border;
          const shared = {
            className: "border border-slate-200 p-2",
            ...(Number.isInteger(attrs.colspan) && Number(attrs.colspan) > 1
              ? { colSpan: Number(attrs.colspan) }
              : {}),
            ...(Number.isInteger(attrs.rowspan) && Number(attrs.rowspan) > 1
              ? { rowSpan: Number(attrs.rowspan) }
              : {}),
            ...(Object.keys(style).length ? { style } : {}),
          };
          result =
            node.type === "tableHeader" ? (
              <th {...shared}>{child()}</th>
            ) : (
              <td {...shared}>{child()}</td>
            );
          break;
        }
        case "attachment":
        case "image": {
          const pin = bindings.assets.find((b) => b.blockId === node.id);
          const asset = manifest.assets.find(
            (a) => a.assetId === pin?.assetId && a.version === pin?.version,
          );
          const alt = pin?.altText ?? asset?.defaultAltText ?? "";
          result =
            pin &&
            resources[pin.assetId] &&
            (node.type === "attachment" ||
              !/^image\/(png|jpeg|gif|webp)$/.test(
                asset?.resource.mediaType ?? "",
              )) ? (
              <a
                href={resources[pin.assetId]}
                download={String(attrs.name ?? pin.assetId)}
                className="underline"
                style={{ color: "var(--preview-link)" }}
              >
                {String(attrs.name ?? alt ?? "下载固定素材")}
              </a>
            ) : pin && resources[pin.assetId] ? (
              // P2-T030：发布快照携带的显示 attrs（width/height 整数 px、
              // align left/center/right）在读者端按同样语义呈现；缺省保持
              // 自适应。快照里的 attrs 已过 KDoc 校验，这里只做防御性读取。
              (() => {
                const px = (value: unknown): number | null =>
                  typeof value === "number" &&
                  Number.isInteger(value) &&
                  value >= 1 &&
                  value <= 2000
                    ? value
                    : null;
                const width = px(attrs.width);
                const height = px(attrs.height);
                const align =
                  attrs.align === "center" || attrs.align === "right"
                    ? attrs.align
                    : "left";
                return (
                  <figure
                    className="my-4"
                    style={align === "left" ? undefined : { textAlign: align }}
                  >
                    <img
                      className="max-w-full"
                      style={{
                        ...(width !== null ? { width: `${width}px` } : {}),
                        ...(height !== null ? { height: `${height}px` } : {}),
                        ...(align === "center" || align === "right"
                          ? {
                              display: "block",
                              marginLeft: "auto",
                              marginRight:
                                align === "center" ? "auto" : undefined,
                            }
                          : {}),
                      }}
                      src={resources[pin.assetId]}
                      alt={alt}
                    />
                    {alt ? (
                      <figcaption className="mt-2 text-xs">{alt}</figcaption>
                    ) : null}
                  </figure>
                );
              })()
            ) : (
              <p role="status">素材加载中或暂不可用</p>
            );
          break;
        }
        case "snippetRef": {
          const pin = bindings.snippets.find((b) => b.blockId === node.id);
          const snippet = manifest.snippets.find(
            (s) =>
              s.snippetId === pin?.snippetId &&
              s.revision === pin.revision &&
              s.locale === pin.locale,
          );
          result =
            snippet && depth < 32 ? (
              <div className="my-4">
                {nodes(snippet.body.content, snippet.bindings, depth + 1)}
              </div>
            ) : (
              <p role="alert">固定引用不可用</p>
            );
          break;
        }
        case "documentRef": {
          const pin = bindings.documents.find((b) => b.blockId === node.id);
          const target = manifest.documents.find(
            (d) =>
              d.documentId === pin?.documentId &&
              d.locale.target === pin.targetLocale,
          );
          result = target ? (
            <button
              className="my-2 text-left underline"
              onClick={() =>
                onNavigate(
                  target.route +
                    (typeof attrs.blockId === "string"
                      ? "#" + attrs.blockId
                      : ""),
                )
              }
            >
              {String(attrs.label ?? target.title)}
            </button>
          ) : (
            <p>固定文档引用不可用</p>
          );
          break;
        }
        case "tabs":
          result = <div className="space-y-4">{child()}</div>;
          break;
        case "tab":
          result = (
            <section>
              <h3 className="font-semibold">{String(attrs.label ?? "")}</h3>
              {child()}
            </section>
          );
          break;
        case "details":
          result = (
            <details>
              <summary>{String(attrs.summary ?? "详情")}</summary>
              {child()}
            </details>
          );
          break;
        case "embed": {
          const href =
            attrs.provider === "youtube" &&
            /^[A-Za-z0-9_-]{11}$/.test(String(attrs.resourceId))
              ? "https://www.youtube.com/watch?v=" + attrs.resourceId
              : attrs.provider === "vimeo" &&
                  /^[1-9][0-9]{0,11}$/.test(String(attrs.resourceId))
                ? "https://vimeo.com/" + attrs.resourceId
                : undefined;
          result = href ? (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="underline"
              style={{ color: "var(--preview-link)" }}
            >
              查看视频 ↗
            </a>
          ) : (
            <p>嵌入链接不可用</p>
          );
          break;
        }
        case "mention":
          result = <span>{String(attrs.label ?? attrs.userId ?? "")}</span>;
          break;
        default:
          result = <p role="alert">此内容块暂不可预览：{node.type}</p>;
      }
      return (
        <Fragment key={node.id ?? index}>
          {node.id && depth === 0 && isValidElement(result)
            ? cloneElement(result as ReactElement<{ id?: string }>, {
                id: "preview-block-" + node.id,
              })
            : result}
        </Fragment>
      );
    });
  return (
    <div className="grid min-w-0 md:grid-cols-[180px_minmax(0,1fr)]">
      <nav
        aria-label="预览目录"
        className="border-b p-4 md:border-b-0 md:border-r"
        style={{
          backgroundColor: "var(--preview-sidebar)",
          borderColor: "var(--preview-border)",
        }}
      >
        {navigate(
          manifest.navigation.find((n) => n.targetLocale === locale)?.items ??
            [],
        )}
      </nav>
      <article className="min-w-0 break-words p-5" aria-label="快照正文">
        {document ? (
          <>
            <p className="text-xs" style={{ color: "var(--preview-muted)" }}>
              已批准修订 #{document.revision} · {document.locale.actual}
              {document.locale.fallback ? " · 未翻译，显式回退" : ""}
            </p>
            <h2 className="mt-3 text-2xl font-semibold">{document.title}</h2>
            {nodes(document.body.content, document.bindings)}
          </>
        ) : (
          <p className="py-12 text-center text-sm">
            此语言没有可见的已批准内容
          </p>
        )}
      </article>
    </div>
  );
}
