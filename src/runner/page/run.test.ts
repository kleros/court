import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptRun, run } from "./run.ts";

const PARAMETERS = {
  disputeID: "7",
  arbitrableContractAddress: "0x00000000000000000000000000000000000Ab1e0",
  arbitratorChainID: 1,
  arbitrableChainID: "100",
  arbitratorJsonRpcUrl: "https://rpc-1.invalid",
  arbitrableJsonRpcUrl: null,
} as const;
const MESSAGE = { type: "run", text: "", parameters: PARAMETERS, guardJson: false } as const;
const ACCEPTED = { type: "accepted" };
const FAILED = { type: "done", ok: false, duplicateKeys: false };
const answered = (value: unknown) => ({ type: "done", ok: true, value, duplicateKeys: false });

const { parse } = JSON;

/** Runs `text` as the page would: every reply so far, copied as a port copies it. Texts read the list as `sent`. */
function play(text: string, { guardJson = false } = {}): unknown[] {
  const sent: unknown[] = [];
  vi.stubGlobal("sent", sent);
  const message = { ...MESSAGE, parameters: { ...PARAMETERS }, text, guardJson };
  run(message, { postMessage: (reply: unknown) => sent.push(structuredClone(reply)) });
  return sent;
}

/** The replies to `text` once every promise that settles by itself has settled. */
async function played(text: string, options?: { readonly guardJson: boolean }): Promise<unknown[]> {
  const sent = play(text, options);
  await new Promise((resolve) => setTimeout(resolve));
  return sent;
}

afterEach(() => {
  JSON.parse = parse;
  for (const name of ["getMetaEvidence", "scriptParameters", "resolveScript", "rejectScript"])
    Reflect.deleteProperty(globalThis, name);
  vi.unstubAllGlobals();
});

describe("acceptRun", () => {
  const parent = {};
  const { port1: port, port2: otherPort } = new MessageChannel();
  const event = (changes: Record<string, unknown> = {}) =>
    ({ source: parent, origin: location.origin, ports: [port], data: MESSAGE, ...changes }) as unknown as MessageEvent;

  beforeEach(() => {
    vi.stubGlobal("parent", parent);
  });

  it("takes the run and its port from the page that frames this one", () => {
    expect(acceptRun(event())).toEqual({ message: MESSAGE, port });
  });

  for (const [name, changes] of [
    ["another window", { source: {} }],
    ["no window", { source: null }],
    ["another origin", { origin: "https://elsewhere.invalid" }],
    ["an opaque origin", { origin: "null" }],
    ["no port", { ports: [] }],
    ["two ports", { ports: [port, otherPort] }],
    ["no message", { data: null }],
    ["another type", { data: { ...MESSAGE, type: "start" } }],
    ["no text", { data: { ...MESSAGE, text: undefined } }],
    ["no parameters", { data: { ...MESSAGE, parameters: null } }],
    ["no choice on the guard", { data: { ...MESSAGE, guardJson: undefined } }],
  ] as const) {
    it(`takes nothing from a message with ${name}`, () => {
      expect(acceptRun(event(changes))).toBeUndefined();
    });
  }
});

describe("a script's answer", () => {
  it("is what resolveScript was given first", async () => {
    expect(await played('function getMetaEvidence() { resolveScript({ title: "A" }); resolveScript({}); }')).toEqual([
      ACCEPTED,
      answered({ title: "A" }),
    ]);
  });

  it("stands when the script fails after it", async () => {
    expect(await played("async function getMetaEvidence() { resolveScript(1); throw new Error(); }")).toEqual([
      ACCEPTED,
      answered(1),
    ]);
  });

  it("is awaited when it is a promise", async () => {
    expect(await played("const getMetaEvidence = () => resolveScript(Promise.resolve(2));")).toEqual([
      ACCEPTED,
      answered(2),
    ]);
  });

  for (const [name, text] of [
    ["a const", "const getMetaEvidence = () => resolveScript(3);"],
    ["a var", "var getMetaEvidence = function () { resolveScript(3); };"],
    ["a function", "function getMetaEvidence() { resolveScript(3); }"],
    ["a property of the window", "window.getMetaEvidence = () => resolveScript(3);"],
    ["a const, before a line comment", "const getMetaEvidence = () => resolveScript(3); // the end"],
    ["a const, without a last semicolon", "const getMetaEvidence = () => resolveScript(3)"],
  ] as const) {
    it(`comes from an entry point declared as ${name}`, async () => {
      expect(await played(text)).toEqual([ACCEPTED, answered(3)]);
    });
  }
});

describe("a failure is reported at once", () => {
  for (const [name, text] of [
    ["a throw", "function getMetaEvidence() { throw new Error(); }"],
    ["a text that does not parse", "export const getMetaEvidence = () => resolveScript(1);"],
    ["no entry point", "resolveScript;"],
    ["rejectScript", 'function getMetaEvidence() { rejectScript("no such dispute"); }'],
    ["a rejected promise from the entry point", "async function getMetaEvidence() { throw new Error(); }"],
    ["an answer that cannot be copied", "function getMetaEvidence() { resolveScript(() => 1); }"],
    ["an answer whose promise rejects", "function getMetaEvidence() { resolveScript(Promise.reject()); }"],
  ] as const) {
    it(name, async () => {
      expect(await played(text)).toEqual([ACCEPTED, FAILED]);
    });
  }

  it("an entry point that returns without an answer has not failed, and what it returns is no answer", async () => {
    expect(await played("function getMetaEvidence() { return 4; }")).toEqual([ACCEPTED]);
    expect(await played("async function getMetaEvidence() { return 4; }")).toEqual([ACCEPTED]);
  });
});

describe("what a script reads", () => {
  it("is the parameters as they were sent, which it may change", async () => {
    const text = `function getMetaEvidence() {
      const before = { ...scriptParameters };
      scriptParameters.disputeID = "8";
      const { disputeID } = scriptParameters;
      scriptParameters = undefined;
      resolveScript([before, disputeID, scriptParameters]);
    }`;
    expect(await played(text)).toEqual([ACCEPTED, answered([PARAMETERS, "8", undefined])]);
  });

  it("the run is accepted before the text is evaluated", () => {
    play("throw globalThis.before = sent.length;");
    expect(Reflect.get(globalThis, "before")).toBe(1);
    Reflect.deleteProperty(globalThis, "before");
  });
});

describe("a repeated JSON key", () => {
  const REPEATED = `JSON.parse('{"title":"A","title":"B"}')`;

  it("the script lives through is reported with its answer", async () => {
    const text = `function getMetaEvidence() { try { ${REPEATED}; } catch {} resolveScript(5); }`;
    expect(await played(text, { guardJson: true })).toEqual([
      ACCEPTED,
      { type: "done", ok: true, value: 5, duplicateKeys: true },
    ]);
  });

  it("the script dies on is reported with its failure", async () => {
    expect(await played(`function getMetaEvidence() { ${REPEATED}; }`, { guardJson: true })).toEqual([
      ACCEPTED,
      { type: "done", ok: false, duplicateKeys: true },
    ]);
  });

  it("is parsed as usual without the guard", async () => {
    expect(await played(`function getMetaEvidence() { resolveScript(${REPEATED}); }`)).toEqual([
      ACCEPTED,
      answered({ title: "B" }),
    ]);
    expect(JSON.parse).toBe(parse);
  });
});
