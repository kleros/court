/** Reference implementation for duplicate-key checks. */
export const REFERENCE_JSON_GUARD = `(function jsonDuplicateKeyGuard() {
    const nativeParse = JSON.parse;
    const hasDuplicateKeys = (text) => {
      const stack = [];
      let i = 0;
      while (i < text.length) {
        const c = text[i];
        if (c === '"') {
          let j = i + 1;
          while (j < text.length && text[j] !== '"') j += text[j] === "\\\\" ? 2 : 1;
          const token = text.slice(i, j + 1);
          i = j + 1;
          let k = i;
          while (k < text.length && " \\t\\n\\r".includes(text[k])) k++;
          const keys = stack[stack.length - 1];
          if (text[k] === ":" && keys) {
            const key = nativeParse(token);
            if (keys.has(key)) return true;
            keys.add(key);
          }
          continue;
        }
        if (c === "{") stack.push(new Set());
        else if (c === "[") stack.push(null);
        else if (c === "}" || c === "]") stack.pop();
        i++;
      }
      return false;
    };
    JSON.parse = function (text, reviver) {
      const result = nativeParse.call(JSON, text, reviver);
      if (typeof text === "string" && hasDuplicateKeys(text)) {
        window.__klerosJsonDuplicateKeys = true;
        throw new SyntaxError("Duplicate keys in JSON document");
      }
      return result;
    };
  })();`;
