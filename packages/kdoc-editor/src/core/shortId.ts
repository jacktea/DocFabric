const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";

/** Generate a 60-bit ID suffix for editor blocks and reference occurrences. */
export function shortId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let id = "";
  for (const byte of bytes) id += alphabet.charAt(byte & 31);
  return id;
}
