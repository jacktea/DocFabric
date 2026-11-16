export interface HighlightToken {
  text: string;
  highlighted: boolean;
}

/**
 * Splits engine highlight strings on literal `<mark>...</mark>` pairs without
 * evaluating arbitrary HTML. Any unclosed or unexpected markup stays plain text.
 */
export function parseHighlightTokens(input: string): HighlightToken[] {
  if (!input) return [];
  const tokens: HighlightToken[] = [];
  let cursor = 0;

  while (cursor < input.length) {
    const open = input.indexOf("<mark>", cursor);
    if (open === -1) {
      tokens.push({ text: input.slice(cursor), highlighted: false });
      break;
    }
    const close = input.indexOf("</mark>", open + 6);
    if (close === -1) {
      tokens.push({ text: input.slice(cursor), highlighted: false });
      break;
    }
    if (open > cursor) {
      tokens.push({ text: input.slice(cursor, open), highlighted: false });
    }
    const marked = input.slice(open + 6, close);
    if (marked) {
      tokens.push({ text: marked, highlighted: true });
    }
    cursor = close + 7;
  }

  return tokens;
}
