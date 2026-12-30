import { describe, expect, it, vi } from "vitest";
import { REFERENCE_JSON_GUARD } from "../../test/runner/referenceJsonGuard.ts";
import { guardJsonParse } from "./jsonGuard.ts";

const { parse } = JSON;
const FLAG = "__klerosJsonDuplicateKeys";

type Call = Parameters<typeof JSON.parse>;

/** What the call to the installed JSON.parse gives: its value, or the error's name and text. */
function outcome(call: Call): unknown {
  try {
    return { value: JSON.parse(...call) as unknown };
  } catch (error) {
    return String(error);
  }
}

function underGuard(call: Call) {
  const onDuplicate = vi.fn();
  guardJsonParse(onDuplicate);
  const result = outcome(call);
  JSON.parse = parse;
  return { result, flagged: onDuplicate.mock.calls.length > 0 };
}

function underReferenceGuard(call: Call) {
  Reflect.deleteProperty(globalThis, FLAG);
  (0, eval)(REFERENCE_JSON_GUARD);
  const result = outcome(call);
  JSON.parse = parse;
  return { result, flagged: Reflect.get(globalThis, FLAG) === true };
}

const doubled: Call[1] = (_key, value: unknown) => (typeof value === "number" ? value * 2 : value);

const ACCEPTED: readonly (readonly [name: string, ...call: Call])[] = [
  ["no object", "[1,2,2]"],
  ["an empty object and an empty key", '{"":{}}'],
  ["different keys", '{"a":1,"b":2}'],
  ["the same key at two depths", '{"a":{"a":{"a":1}}}'],
  ["the same key in two objects of a list", '[{"a":1},{"a":2}]'],
  ["the same key in two sibling objects", '{"x":{"a":1},"y":{"a":2}}'],
  ["a value equal to a key", '{"a":"a","b":"a"}'],
  ["keys, braces and escapes inside a text", String.raw`{"a":"{\"b\":1,\"b\":2}\\","c":"\\\"}{]["}`],
  ["keys that differ in case", '{"a":1,"A":2}'],
  ["__proto__ once", '{"__proto__":1,"constructor":2}'],
  ["numbers and literals", '{"a":-1.5e+3,"b":[true,false,null]}'],
  ["a reviver", '{"a":1,"b":[2]}', doubled],
  ["a value that is no text", 12 as unknown as string],
];

const REPEATED: readonly (readonly [name: string, ...call: Call])[] = [
  ["at the top", '{"a":1,"a":2}'],
  ["with equal values", '{"a":1,"a":1}'],
  ["in a nested object", '{"x":[{"y":{"a":1,"b":2,"a":3}}]}'],
  ["after a nested object and a list", '{"a":{"b":1},"c":[{"b":1}],"a":2}'],
  ["in an object of a list", '[{"a":1},{"b":1,"b":2}]'],
  ["spelled with an escape", String.raw`{"a":1,"\u0061":2}`],
  ["that holds a quote and a backslash", String.raw`{"\"\\":1,"\"\\":2}`],
  ["with white space before its colon", '{"a" \t\r\n:1,\n"a"\n:2}'],
  ["that is empty", '{"":1,"":2}'],
  ["named __proto__", '{"__proto__":1,"__proto__":2}'],
  ["under a reviver", '{"a":1,"a":2}', doubled],
];

const INVALID: readonly (readonly [name: string, ...call: Call])[] = [
  ["no text at all", ""],
  ["an open object", '{"a":1,"a":2'],
  ["a trailing comma", '{"a":1,"a":2,}'],
  ["single quotes", "{'a':1,'a':2}"],
];

describe("guardJsonParse", () => {
  for (const [name, ...call] of ACCEPTED) {
    it(`parses as usual: ${name}`, () => {
      const expected = { result: { value: parse(...call) as unknown }, flagged: false };
      expect(underGuard(call)).toEqual(expected);
      expect(underReferenceGuard(call)).toEqual(expected);
    });
  }

  for (const [name, ...call] of REPEATED) {
    it(`throws and tells on a repeated key: ${name}`, () => {
      const expected = { result: "SyntaxError: Duplicate keys in JSON document", flagged: true };
      expect(underGuard(call)).toEqual(expected);
      expect(underReferenceGuard(call)).toEqual(expected);
    });
  }

  for (const [name, ...call] of INVALID) {
    it(`leaves the parser's own error on a text that is not JSON: ${name}`, () => {
      const expected = { result: outcome(call), flagged: false };
      expect(expected.result).toMatch(/^SyntaxError: /);
      expect(underGuard(call)).toEqual(expected);
      expect(underReferenceGuard(call)).toEqual(expected);
    });
  }
});
