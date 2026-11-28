// KaTeX LaTeX → HTML/MathML rendering helper shared by kdoc-renderer and kdoc-editor.
import katex from "katex";

export interface LatexRenderResult {
  ok: boolean;
  html: string;
  error?: string;
}

export interface LatexRenderOptions {
  displayMode?: boolean;
}

const MAX_LATEX_LENGTH = 20_000;

/**
 * Render a LaTeX formula string into sanitized KaTeX HTML + accessible MathML.
 * Never throws: invalid syntax returns `ok: false` with KaTeX's inline error
 * markup and an `error` message; `trust: false` blocks URL/CSS/HTML escapes.
 */
export function renderLatexToHtml(
  latex: string,
  options: LatexRenderOptions = {},
): LatexRenderResult {
  const displayMode = Boolean(options.displayMode);
  const source = typeof latex === "string" ? latex : "";
  if (!source.trim()) {
    return { ok: true, html: "" };
  }
  if (source.length > MAX_LATEX_LENGTH) {
    return {
      ok: false,
      html: "",
      error: `公式长度超出上限（${MAX_LATEX_LENGTH} 字符）`,
    };
  }
  try {
    const html = katex.renderToString(source, {
      displayMode,
      throwOnError: true,
      strict: false,
      trust: false,
      maxSize: 500,
      maxExpand: 1000,
      output: "htmlAndMathml",
    });
    return { ok: true, html };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const fallbackHtml = katex.renderToString(source, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxSize: 500,
      maxExpand: 1000,
      errorColor: "#b91c1c",
      output: "htmlAndMathml",
    });
    return { ok: false, html: fallbackHtml, error: message };
  }
}
