/**
 * Deterministic JSON serialization with sorted object keys for comparing
 * KDoc structures regardless of ProseMirror/Tiptap property ordering.
 */
export function canonicalJsonString(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonString).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJsonString(record[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
