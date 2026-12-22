const encoder = new TextEncoder();
const CHARS = 65_536;

/** Exact UTF-8 budget for the contents of a JSON string (excluding its two
 * quotes). Allocate only bounded escaped pieces, never a second full payload.
 * Do not split a surrogate pair: JSON.stringify escapes lone surrogates.
 */
export function jsonStringFitsUtf8Budget(value: string, budget: number): boolean {
  if (!Number.isSafeInteger(budget) || budget < 0 || value.length > budget) return false;
  let bytes = 0;
  for (let start = 0; start < value.length;) {
    let end = Math.min(value.length, start + CHARS);
    const previous = value.charCodeAt(end - 1);
    const next = value.charCodeAt(end);
    if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end++;
    bytes += encoder.encode(JSON.stringify(value.slice(start, end))).byteLength - 2;
    if (bytes > budget) return false;
    start = end;
  }
  return true;
}
