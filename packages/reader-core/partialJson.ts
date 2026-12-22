/** Reads JSON that is still arriving, so an answer can be shown while it is written.
 * Returns null until there is something to read. */
export function partialJson(text: string): unknown {
  const closers: string[] = [];
  let inString = false;
  let escaped = false;
  // The last point where everything before it was complete.
  let safe = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") {
      closers.unshift(c === "{" ? "}" : "]");
      safe = text.slice(0, i + 1) + closers.join("");
    } else if (c === "}" || c === "]") closers.shift();
    else if (c === ",") safe = text.slice(0, i) + closers.join("");
  }
  let open = text;
  if (inString) open = (escaped ? text.slice(0, -1) : text.replace(/\\u[0-9a-f]{0,3}$/i, "")) + '"';
  for (const candidate of [open + closers.join(""), safe]) {
    try { return JSON.parse(candidate); } catch { /* Try the shorter one. */ }
  }
  return null;
}
