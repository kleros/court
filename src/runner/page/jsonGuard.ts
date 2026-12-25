/**
 * From here on JSON.parse throws on a text in which an object repeats a key, after calling `onDuplicate`. A script that
 * puts a question's texts into a JSON template without escaping them would otherwise let those texts replace other
 * fields: JSON.parse keeps the last of two equal keys.
 */
export function guardJsonParse(onDuplicate: () => void): void {
  const { parse } = JSON;
  JSON.parse = (text, reviver) => {
    const result: unknown = parse(text, reviver);
    // A script may pass something else than a text.
    if (typeof text === "string" && repeatsKey(text, parse)) {
      onDuplicate();
      throw new SyntaxError("Duplicate keys in JSON document");
    }
    return result;
  };
}

/** Whether an object anywhere in `json`, a valid JSON text, holds the same key twice, however each is escaped. */
function repeatsKey(json: string, parse: typeof JSON.parse): boolean {
  /** The keys so far of every open object, undefined for an open list. */
  const open: (Set<string> | undefined)[] = [];
  let at = 0;
  while (at < json.length) {
    const character = json[at];
    if (character === '"') {
      let end = at + 1;
      while (json[end] !== '"') end += json[end] === "\\" ? 2 : 1;
      const text = json.slice(at, end + 1);
      at = end + 1;
      while (" \t\n\r".includes(json[at] ?? "end")) at += 1;
      const keys = open.at(-1);
      if (json[at] === ":" && keys !== undefined) {
        const key = parse(text) as string;
        if (keys.has(key)) return true;
        keys.add(key);
      }
      continue;
    }
    if (character === "{") open.push(new Set());
    else if (character === "[") open.push(undefined);
    else if (character === "}" || character === "]") open.pop();
    at += 1;
  }
  return false;
}
