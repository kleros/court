// @vitest-environment node
import {
  getAddress,
  hexToBigInt,
  numberToHex,
  parseSignature,
  recoverMessageAddress,
  serializeSignature,
  type Hex,
} from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CourtConfig } from "./config.ts";
import { Period } from "./dispute.ts";
import {
  JUSTIFICATION_TIMEOUT_MS,
  MIN_JUSTIFICATION_LENGTH,
  REQUIRE_JUSTIFICATION,
  REQUIRE_TEXT_FOR_REFUSE,
  SENDER_MISMATCH,
  derivedAccount,
  justificationJson,
  justificationRule,
  postJustification,
  readRoundJustifications,
  registrationMessage,
  type JustificationRules,
} from "./justification.ts";
import { justificationOracle as oracle } from "./testing/justification-oracle.ts";
import { fakeClock, memoryStorage, recordingWallet, rejection } from "./testing/vote-fixture.ts";
import {
  DERIVED_KEY_MESSAGE,
  clearJustificationDraft,
  derivedKeyStorageKey,
  readJustificationDraft,
  readStoredDerivedSecret,
  writeJustificationDraft,
} from "./vote-secrets.ts";
import { createVoteSession, obtainDerivedSecret } from "./vote.ts";

const URL = oracle.meta.justificationsUrl;
const config: CourtConfig = { rpcUrls: {}, contracts: {}, justificationsUrl: URL };
const account = oracle.account as Hex;
const secret = oracle.derivedSecret as Hex;
const key = derivedAccount(secret);
if (key === undefined) throw new Error("oracle secret");

interface Seen {
  readonly url: string;
  readonly method?: string;
  readonly contentType?: string | null;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

/** fetch answers in order: a Response, "network error", or "hang" (never settles). */
function serve(...answers: (Response | "network error" | "hang" | (() => Response))[]) {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      seen.push({
        url: String(input),
        method: init?.method,
        contentType: new Headers(init?.headers).get("Content-Type"),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
        ...(init?.signal ? { signal: init.signal } : {}),
      });
      const answer = answers[seen.length - 1];
      if (answer === undefined) throw new Error(`unexpected request ${String(input)}`);
      if (answer === "network error") throw new TypeError("Failed to fetch");
      if (answer === "hang") return new Promise<Response>(() => {});
      return typeof answer === "function" ? answer() : answer;
    }),
  );
  return seen;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("can-send rule (D-51, C17): one place, three constants", () => {
  const combos: [string, JustificationRules][] = [];
  for (const minJustificationLength of [0, 20])
    for (const [name, requireJustification, requireTextForRefuse] of [
      ["both on", true, true],
      ["Refuse exempt", true, false],
      ["not required, Refuse flag on", false, true],
      ["not required", false, false],
    ] as const)
      combos.push([
        `${name}, minimum ${minJustificationLength}`,
        { requireJustification, requireTextForRefuse, minJustificationLength },
      ]);
  /** name, text, holds something other than whitespace (String.prototype.trim), counted characters */
  const texts: [string, unknown, boolean, number][] = [
    ["text", "Because of the evidence.", true, 24],
    ["20 characters", "a".repeat(20), true, 20],
    ["19 characters", "a".repeat(19), true, 19],
    ["short text", "hello", true, 5],
    ["only characters read as no text", "\u200B\u2060\u00AD", true, 0],
    ["only whitespace", " \n\t\u00A0 ", false, 0],
    ["empty", "", false, 0],
    ["missing", undefined, false, 0],
  ];
  for (const [name, rules] of combos)
    it(`${name}: commit never needs text; vote and reveal need it as the constants say; text present is sent`, () => {
      for (const action of ["commit", "vote", "reveal"] as const)
        for (const refuse of [false, true])
          for (const [, text, present, count] of texts) {
            const required =
              action !== "commit" && rules.requireJustification && (!refuse || rules.requireTextForRefuse);
            const minimum = required ? rules.minJustificationLength : 0;
            const canSend = !required || (minimum > 0 ? count >= minimum : present);
            expect(justificationRule({ action, refuse, text }, rules)).toEqual({
              required,
              present,
              send: action !== "commit" && present,
              canSend,
              count,
              minimum,
              ...(canSend ? {} : { reason: count === 0 ? "empty" : "too-short" }),
            });
          }
    });

  it("uses REQUIRE_JUSTIFICATION, REQUIRE_TEXT_FOR_REFUSE and MIN_JUSTIFICATION_LENGTH by default", () => {
    const rules = {
      requireJustification: REQUIRE_JUSTIFICATION,
      requireTextForRefuse: REQUIRE_TEXT_FOR_REFUSE,
      minJustificationLength: MIN_JUSTIFICATION_LENGTH,
    };
    for (const action of ["commit", "vote", "reveal"])
      for (const refuse of [false, true])
        for (const [, text] of texts)
          expect(justificationRule({ action, refuse, text })).toEqual(
            justificationRule({ action, refuse, text }, rules),
          );
  });

  it("as set now: Vote, Reveal and Refuse need 20 counted characters; a commit does not", () => {
    expect(MIN_JUSTIFICATION_LENGTH).toBe(20);
    expect(justificationRule({ action: "vote", refuse: false, text: "" })).toMatchObject({
      canSend: false,
      reason: "empty",
      count: 0,
      minimum: 20,
    });
    expect(justificationRule({ action: "reveal", refuse: false, text: " " })).toMatchObject({
      canSend: false,
      reason: "empty",
    });
    expect(justificationRule({ action: "vote", refuse: true, text: "" })).toMatchObject({
      canSend: false,
      reason: "empty",
    });
    for (const action of ["vote", "reveal"])
      for (const refuse of [false, true])
        for (const [text, count] of [
          [".", 1],
          ["hello", 5],
          ["x", 1],
        ] as const)
          expect(justificationRule({ action, refuse, text })).toMatchObject({
            required: true,
            canSend: false,
            reason: "too-short",
            count,
            minimum: 20,
          });
    expect(justificationRule({ action: "commit", refuse: false, text: "" })).toMatchObject({
      canSend: true,
      minimum: 0,
    });
    expect(justificationRule({ action: "commit", refuse: false, text: "hello" })).toMatchObject({
      required: false,
      canSend: true,
      send: false,
    });
    expect(justificationRule({ action: "vote", refuse: true, text: "Refusing: no case file." }).canSend).toBe(true);
  });

  it("sends text of characters read as no text while text is optional, and counts none of it while required", () => {
    const optional = { requireJustification: false, requireTextForRefuse: false, minJustificationLength: 20 };
    expect(justificationRule({ action: "vote", refuse: false, text: "\u200B" }, optional)).toEqual({
      required: false,
      present: true,
      send: true,
      canSend: true,
      count: 0,
      minimum: 0,
    });
    expect(justificationRule({ action: "vote", refuse: false, text: "\u200B" })).toMatchObject({
      present: true,
      canSend: false,
      reason: "empty",
      count: 0,
    });
  });

  it("never refuses optional text for its length", () => {
    const optional = { requireJustification: false, requireTextForRefuse: true, minJustificationLength: 20 };
    const exempt = { requireJustification: true, requireTextForRefuse: false, minJustificationLength: 20 };
    for (const text of [".", "hello"]) {
      expect(justificationRule({ action: "vote", refuse: false, text }, optional)).toMatchObject({
        canSend: true,
        send: true,
      });
      expect(justificationRule({ action: "reveal", refuse: true, text }, optional)).toMatchObject({ canSend: true });
      expect(justificationRule({ action: "vote", refuse: true, text }, exempt)).toMatchObject({
        canSend: true,
        send: true,
      });
      expect(justificationRule({ action: "vote", refuse: false, text }, exempt)).toMatchObject({
        canSend: false,
        reason: "too-short",
      });
    }
  });

  it("is never sendable for a value that is not a vote action, and never throws", () => {
    expect(justificationRule({ action: "appeal", refuse: false, text: "x" })).toMatchObject({ canSend: false });
    expect(justificationRule(null as never)).toMatchObject({ canSend: false });
  });
});

describe("counted characters (D-51): the text as shown, for the counter; the minimum 20", () => {
  const rules: JustificationRules = {
    requireJustification: true,
    requireTextForRefuse: true,
    minJustificationLength: 20,
  };
  const rule = (text: string) => justificationRule({ action: "vote", refuse: false, text }, rules);
  const counted = (text: string) => rule(text).count;
  const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
  const flag = "\u{1F1F5}\u{1F1F9}";
  const rainbow = "\u{1F3F3}\uFE0F\u200D\u{1F308}";
  const kiss = "\u{1F469}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F468}";
  const technologist = "\u{1F469}\u{1F3FD}\u200D\u{1F4BB}";
  const segments = (text: string) =>
    [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;
  /** The rule as written: remove the characters read as no text, every run of blank characters one space, trim, then
   * count the graphemes. */
  const asWritten = (text: string) =>
    segments(
      text
        .replace(/[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Cf}\uFFFC]|[^\P{Cc}\t\n\v\f\r]/gu, "")
        .replace(/[\p{White_Space}\u2800]+/gu, " ")
        .replace(/^ | $/g, ""),
    );
  /** Letters, marks (spacing ones too), conjoining jamo, a prepended letter, a virama, regional indicators,
   * pictographs, a skin tone, a keycap, tags, characters read as no text and blank characters. */
  const pool = [
    "a",
    "e",
    "\u0301",
    "\u093E",
    "\u0915",
    "\u094D",
    "\u0937",
    "\u1112",
    "\u1161",
    "\u11AB",
    "\uAC00",
    "\u{1F1F5}",
    "\u{1F1F9}",
    "\u{1F468}",
    "\u{1F469}",
    "\u2764",
    "\u{1F3FD}",
    "\u200D",
    "\uFE0F",
    "\u20E3",
    "\u200B",
    "\u00AD",
    "\u200F",
    "\u200C",
    "\u034F",
    "\u0085",
    " ",
    "\n",
    "\r",
    "\u3000",
    "\u2800",
    "\u6211",
    "\u1000",
    "\u102C",
    "\u0E01",
    "\u0E33",
    "\uFF76",
    "\uFF9E",
    "\u0D4E",
    "\u{E0067}",
    "\u{E007F}",
    "\u{1F3F4}",
  ];
  /** 3000 texts of 1 to 12 characters of the pool, the same on every run. */
  const mixed = (() => {
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647);
    return Array.from({ length: 3000 }, () =>
      Array.from({ length: 1 + (next() % 12) }, () => pool[next() % pool.length]).join(""),
    );
  })();

  it("refuses 19 counted characters as too short and sends 20 and 21", () => {
    expect(rule("x".repeat(19))).toEqual({
      required: true,
      present: true,
      send: true,
      canSend: false,
      count: 19,
      minimum: 20,
      reason: "too-short",
    });
    expect(rule("x".repeat(20))).toEqual({
      required: true,
      present: true,
      send: true,
      canSend: true,
      count: 20,
      minimum: 20,
    });
    expect(rule("x".repeat(21))).toMatchObject({ canSend: true, count: 21 });
    expect(rule("我投票支持这个选项因为证据清楚地显示了")).toMatchObject({ canSend: false, count: 19 });
    expect(rule("我投票支持这个选项因为证据清楚地显示了\u3002")).toMatchObject({ canSend: true, count: 20 });
  });

  it("counts spaces, every run of whitespace as one space, and none at either end", () => {
    expect(counted("a b")).toBe(3);
    expect(counted("a  \n\t\r\n \u00A0\u2003\u3000\u2028 b")).toBe(3);
    expect(counted("   abc   ")).toBe(3);
    expect(counted("\n\nabc\r\n\r\n")).toBe(3);
    expect(counted("a\u2800\u2800b")).toBe(3);
    expect(counted("\u2800".repeat(25))).toBe(0);
    expect(rule(`   ${"x".repeat(19)} \n\t `)).toMatchObject({ canSend: false, count: 19, reason: "too-short" });
    expect(rule(`\t\t${"x".repeat(18)}\n\n\n\n\nx`)).toMatchObject({ canSend: true, count: 20 });
    expect(rule("Ten chars.\n\n\n\t   Ten chars.")).toMatchObject({ canSend: true, count: 21 });
    expect(rule(" ".repeat(40))).toMatchObject({ canSend: false, count: 0, reason: "empty" });
  });

  it("does not count characters read as no text, wherever they stand", () => {
    const invisible = [
      "\u200B", // zero width space
      "\u2060", // word joiner
      "\uFEFF", // zero width no-break space
      "\u00AD", // soft hyphen
      "\u200E", // left-to-right mark
      "\u200F", // right-to-left mark
      "\u061C", // Arabic letter mark
      "\u202A", // left-to-right embedding
      "\u202B", // right-to-left embedding
      "\u202C", // pop directional formatting
      "\u202D", // left-to-right override
      "\u202E", // right-to-left override
      "\u2066", // left-to-right isolate
      "\u2067", // right-to-left isolate
      "\u2068", // first strong isolate
      "\u2069", // pop directional isolate
      "\u200C", // zero width non-joiner
      "\u200D", // zero width joiner
      "\u034F", // combining grapheme joiner (default ignorable)
      "\uFE0F", // variation selector (default ignorable)
      "\u3164", // Hangul filler (default ignorable)
      "\uFFA0", // halfwidth Hangul filler (default ignorable)
      "\u180E", // Mongolian vowel separator (format)
      "\u{E0001}", // language tag (format)
      "\u{1D173}", // musical symbol begin beam (format)
      "\uFFFC", // object replacement character
      "\u0000", // control
      "\u001B", // control
      "\u007F", // control
      "\u0085", // next line (control)
      "\u009F", // control
    ];
    for (const pad of invisible) {
      const padded = (n: number) => `${pad}${Array.from({ length: n }, () => "x").join(pad)}${pad}`;
      expect(counted(pad.repeat(30))).toBe(0);
      expect(rule(padded(19))).toMatchObject({ canSend: false, count: 19, reason: "too-short" });
      expect(rule(padded(20))).toMatchObject({ canSend: true, count: 20 });
      expect(rule(`${pad} ${pad} ${"x".repeat(20)} ${pad} ${pad}`)).toMatchObject({ count: 20 });
      expect(counted(`a ${pad} b`)).toBe(3);
    }
    expect(rule(invisible.join("").repeat(10))).toMatchObject({ canSend: false, count: 0, reason: "empty" });
    expect(counted("\u200B  abc")).toBe(3);
    expect(counted(" \u200D".repeat(20))).toBe(0);
    expect(counted("\n\u200D".repeat(20))).toBe(0);
    expect(rule(`${"x".repeat(10)}${"\u200B".repeat(10)}`)).toMatchObject({ canSend: false, count: 10 });
  });

  it("counts the graphemes left once the characters read as no text are removed, so padding never splits one", () => {
    for (const pad of [
      "\u200B",
      "\u2060",
      "\uFEFF",
      "\u00AD",
      "\u200F",
      "\u202E",
      "\u2066",
      "\u200C",
      "\u200D",
      "\u034F",
      "\uFE0F",
      "\u{E0001}",
      "\u0000",
      "\u0085",
    ]) {
      for (const one of [
        `e${pad}\u0301`,
        `e\u0301${pad}\u0302`,
        `\u1112${pad}\u1161${pad}\u11AB`,
        `\u{1F1F5}${pad}\u{1F1F9}`,
        `\u0915${pad}\u093E`,
        `\u{1F44D}${pad}\u{1F3FD}`,
        ` ${pad}\u0301`,
      ]) {
        expect(counted(one), JSON.stringify(one)).toBe(1);
        expect(asWritten(one)).toBe(1);
      }
      expect(rule(`e${pad}\u0301`.repeat(10))).toMatchObject({ canSend: false, count: 10, reason: "too-short" });
      expect(rule(`x${pad}\u0301`.repeat(20))).toMatchObject({ canSend: true, count: 20 });
      expect(rule(`\u0301${pad}`.repeat(20))).toMatchObject({ canSend: false, count: 1, reason: "too-short" });
      expect(rule(`${"x".repeat(18)} ${pad} \u0301`)).toMatchObject({ canSend: false, count: 19, reason: "too-short" });
    }
    expect(rule(`${"x".repeat(18)}  \u0301`)).toMatchObject({ canSend: false, count: 19, reason: "too-short" });
  });

  it("keeps U+200D only between two pictographs: an emoji sequence counts as one character, nothing else joins", () => {
    const sequences = [
      family,
      rainbow,
      kiss,
      technologist,
      "\u2764\uFE0F\u200D\u{1F525}",
      "\u{1F441}\uFE0F\u200D\u{1F5E8}\uFE0F",
      "\u{1F600}\u0301\u200D\u{1F600}",
    ];
    for (const one of sequences) {
      expect(counted(one), JSON.stringify(one)).toBe(1);
      expect(asWritten(one)).toBeGreaterThan(1);
    }
    expect(rule(family.repeat(5))).toMatchObject({ canSend: false, count: 5, reason: "too-short" });
    expect(counted("\u{1F600}\u200D\u200B\u{1F600}")).toBe(2);
    expect(counted("\u{1F600}\u200B\u200D\u{1F600}")).toBe(2);
    expect(counted("\u{1F600}\u200D\u200D\u{1F600}")).toBe(2);
    expect(counted("x\u200D\u{1F600}")).toBe(2);
    expect(counted("\u{1F1F5}\u200D\u{1F600}")).toBe(2);
    expect(counted("\u200D\u{1F600}\u200D")).toBe(1);
    expect(counted(`\u200D ${"x".repeat(19)} \u200D`)).toBe(19);
  });

  it("counts what the rule as written counts on mixed text, and fewer only for an emoji sequence", () => {
    for (const text of mixed)
      if (text.includes("\u200D")) expect(counted(text), JSON.stringify(text)).toBeLessThanOrEqual(asWritten(text));
      else expect(counted(text), JSON.stringify(text)).toBe(asWritten(text));
  });

  it("counts an emoji sequence, a flag, a skin tone and a letter with its combining marks as one character each", () => {
    const heart = "\u2764\uFE0F";
    const thumbs = "\u{1F44D}\u{1F3FD}";
    for (const one of [family, flag, rainbow, heart, thumbs, "e\u0301", "e\u0301\u0302\u0323", "\u1112\u1161\u11AB"])
      expect(counted(one)).toBe(1);
    expect(rule(family.repeat(19))).toMatchObject({ canSend: false, count: 19, reason: "too-short" });
    expect(rule(family.repeat(20))).toMatchObject({ canSend: true, count: 20 });
    expect(rule(flag.repeat(20))).toMatchObject({ canSend: true, count: 20 });
    expect(rule(`${"x".repeat(19)}${rainbow}`)).toMatchObject({ canSend: true, count: 20 });
    expect(rule("e\u0301".repeat(19))).toMatchObject({ canSend: false, count: 19 });
    expect(counted("Caf\u00E9 cr\u00E8me")).toBe(counted("Cafe\u0301 cre\u0300me"));
  });

  it("counts Chinese, Japanese and Korean characters and right-to-left text one by one", () => {
    expect(counted("这是我的理由")).toBe(6);
    expect(counted("証拠によると")).toBe(6);
    expect(counted("증거에 따르면")).toBe(7);
    expect(counted("هذا هو السبب")).toBe(12);
    expect(counted("\u202B\u200Fهذا هو السبب\u200F\u202C")).toBe(12);
    expect(counted("ب\u0650س\u0652م\u0650")).toBe(3);
    expect(counted("זו הסיבה")).toBe(8);
    expect(counted("\u2067זו הסיבה\u2069")).toBe(8);
  });

  it("counts the characters as typed, with no compatibility mapping", () => {
    expect(counted("\uFB01")).toBe(1);
    expect(counted("\u2460")).toBe(1);
    expect(counted("\u337F")).toBe(1);
    expect(counted("\uFF21\uFF22")).toBe(2);
  });

  it("counts a character with the marks, pair or emoji sequence that join it where no grapheme segmenter is available or it fails", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Intl, "Segmenter");
    if (descriptor === undefined) throw new Error("Intl.Segmenter");
    const failing = class {
      constructor() {
        throw new RangeError("unsupported");
      }
    };
    const same = [
      "x".repeat(20),
      "x".repeat(19),
      `\u200B ${"x".repeat(20)} \u2060`,
      "a \u200B b",
      "e\u0301".repeat(10),
      "e\u0301\u0302\u0323",
      "\u0301",
      family,
      family.repeat(5),
      rainbow,
      kiss,
      technologist,
      flag.repeat(3),
      `${flag}\u{1F1F5}`,
      "\u{1F1F5}\u0301\u{1F1F9}",
      "\u{1F44D}\u{1F3FD}",
      "1\uFE0F\u20E3",
      "\u0915\u093E",
      "\u0E01\u0E33",
      "\u1000\u102C",
      "\uFF76\uFF9E",
      "\uAC00\uD7A3",
      "\u8FD9\u662F\u6211\u7684\u7406\u7531",
      "\u0647\u0630\u0627 \u0647\u0648 \u0627\u0644\u0633\u0628\u0628",
      "\u0628\u0650\u0633\u0652\u0645\u0650",
      "Cafe\u0301 cre\u0300me",
    ];
    /** Joined by rules the count leaves out (conjoining jamo, a prepended letter, a conjunct): counted as more. */
    const more = ["\u1112\u1161\u11AB", "\u0D4E\u0D15", "\u0915\u094D\u0937"];
    const graphemes = new Map([...same, ...more, ...mixed].map((text) => [text, counted(text)]));
    const left = /[\u094D\u0D4E\u1100-\u11FF]/u;
    try {
      for (const value of [undefined, failing]) {
        Object.defineProperty(Intl, "Segmenter", { ...descriptor, value });
        for (const text of same) expect(counted(text), JSON.stringify(text)).toBe(graphemes.get(text));
        for (const text of more) expect(counted(text), JSON.stringify(text)).toBeGreaterThan(graphemes.get(text) ?? 0);
        for (const text of mixed) {
          const count = counted(text);
          expect(count, JSON.stringify(text)).toBeGreaterThanOrEqual(graphemes.get(text) ?? 0);
          if (!left.test(text)) expect(count, JSON.stringify(text)).toBe(graphemes.get(text));
        }
        expect(rule("e\u0301".repeat(10))).toMatchObject({ canSend: false, count: 10, reason: "too-short" });
        expect(rule(family.repeat(20))).toMatchObject({ canSend: true, count: 20 });
        expect(rule(`\u200B ${"x".repeat(19)} \u2060`)).toMatchObject({
          canSend: false,
          count: 19,
          reason: "too-short",
        });
      }
    } finally {
      Object.defineProperty(Intl, "Segmenter", descriptor);
    }
    expect(counted(family)).toBe(1);
  });

  it("counts no text for a value that is not a string", () => {
    for (const text of [undefined, null, 20, ["x".repeat(20)], { length: 20 }])
      expect(justificationRule({ action: "vote", refuse: false, text }, rules)).toMatchObject({
        present: false,
        canSend: false,
        count: 0,
        reason: "empty",
      });
  });
});

describe("derived key (D-50, M-CUT): the oracle's values under web3 1.5.2", () => {
  it("uses the oracle's message and storage key and derives the oracle's account", () => {
    expect(DERIVED_KEY_MESSAGE).toBe(oracle.derivedKeyMessage);
    expect(derivedKeyStorageKey(account)).toBe(oracle.derivedKeyStorageKey);
    expect(derivedKeyStorageKey(account.toLowerCase())).toBe(oracle.derivedKeyStorageKey);
    expect(key.address).toBe(oracle.derivedAddress);
    expect(derivedAccount(oracle.otherDerivedSecret)?.address).toBe(oracle.otherDerivedAddress);
    expect(derivedAccount(`0x${secret.slice(2).toUpperCase()}`)?.address).toBe(oracle.derivedAddress);
  });

  it("reads a stored secret in any key casing; an empty, odd or non-hex secret counts as missing", () => {
    const lower = oracle.derivedKeyStorageKey.replace(account, account.toLowerCase());
    expect(readStoredDerivedSecret(memoryStorage({ [lower]: secret }), account)).toBe(secret);
    for (const bad of ["0x", "0x1", "not hex", `${secret}0`])
      expect(readStoredDerivedSecret(memoryStorage({ [oracle.derivedKeyStorageKey]: bad }), account)).toBeUndefined();
    expect(derivedAccount("0x")).toBeUndefined();
  });

  it("asks one signature when none is stored and stores it as returned; then reads it", async () => {
    const storage = memoryStorage();
    const session = createVoteSession({ storage, clock: fakeClock() });
    const { wallet, log } = recordingWallet(account.toLowerCase(), { sign: async () => secret });
    expect(await obtainDerivedSecret(session, wallet)).toEqual({ ok: true, secret, source: "signed", warnings: [] });
    expect(log).toEqual([{ method: "signMessage", account, message: DERIVED_KEY_MESSAGE }]);
    expect(storage.writes).toEqual([{ key: oracle.derivedKeyStorageKey, value: secret }]);
    expect(await obtainDerivedSecret(session, wallet)).toMatchObject({ ok: true, source: "stored" });
    expect(log).toHaveLength(1);
  });

  it("shares one pending request between concurrent callers for the same account", async () => {
    const session = createVoteSession({ storage: memoryStorage(), clock: fakeClock() });
    let answer: (value: unknown) => void = () => {};
    const { wallet, log } = recordingWallet(account, { sign: () => new Promise((resolve) => (answer = resolve)) });
    const both = Promise.all([obtainDerivedSecret(session, wallet), obtainDerivedSecret(session, wallet)]);
    await Promise.resolve();
    answer(secret);
    expect(await both).toMatchObject([
      { ok: true, secret },
      { ok: true, secret },
    ]);
    expect(log).toHaveLength(1);
  });

  it("keeps the secret another page session stored while this one's prompt was open: both use it, stored once (M-CUT, C1)", async () => {
    /** secp256k1's group order; the oracle's secret in its other valid form recovers to the same account. */
    const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const { r, s, yParity } = parseSignature(secret);
    const otherForm = serializeSignature({
      r,
      s: numberToHex(ORDER - hexToBigInt(s), { size: 32 }),
      yParity: 1 - yParity,
    });
    expect(otherForm.toLowerCase()).not.toBe(secret.toLowerCase());
    expect(await recoverMessageAddress({ message: DERIVED_KEY_MESSAGE, signature: otherForm })).toBe(account);
    const storage = memoryStorage();
    const tab = (answer: Hex) => {
      let open: () => void = () => {};
      const gate = new Promise<void>((resolve) => (open = resolve));
      const { wallet, log } = recordingWallet(account, {
        sign: async () => {
          await gate;
          return answer;
        },
      });
      return { session: createVoteSession({ storage, clock: fakeClock() }), wallet, log, open: () => open() };
    };
    const one = tab(secret);
    const two = tab(otherForm);
    const first = obtainDerivedSecret(one.session, one.wallet);
    const second = obtainDerivedSecret(two.session, two.wallet);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([one.log.length, two.log.length]).toEqual([1, 1]);
    one.open();
    expect(await first).toEqual({ ok: true, secret, source: "signed", warnings: [] });
    two.open();
    expect(await second).toEqual({ ok: true, secret, source: "signed", warnings: [] });
    expect(storage.writes).toEqual([{ key: oracle.derivedKeyStorageKey, value: secret }]);
    expect([one.log.length, two.log.length]).toEqual([1, 1]);
  });

  it("returns a rejection as a value and asks again next time; refuses an empty signature (C1)", async () => {
    const storage = memoryStorage();
    const session = createVoteSession({ storage, clock: fakeClock() });
    let answer: () => Promise<unknown> = async () => {
      throw rejection();
    };
    const { wallet, log } = recordingWallet(account, { sign: () => answer() });
    expect(await obtainDerivedSecret(session, wallet)).toEqual({ ok: false, error: "rejected" });
    answer = async () => "0x";
    expect(await obtainDerivedSecret(session, wallet)).toEqual({ ok: false, error: "invalid-signature" });
    expect(storage.writes).toEqual([]);
    answer = async () => oracle.otherDerivedSecret;
    expect(await obtainDerivedSecret(session, wallet)).toMatchObject({
      ok: true,
      warnings: [{ kind: "derived-key-signer-mismatch", recovered: oracle.otherAccount }],
    });
    expect(log).toHaveLength(3);
  });
});

describe("POST (C18, C10): the oracle's bodies under axios 1.5.1", () => {
  const session = () => createVoteSession({ storage: memoryStorage(), clock: fakeClock() });

  it("signs the justification's JSON with the derived key and posts the oracle's body, byte for byte", async () => {
    for (const row of oracle.rows) {
      const voteIDs = [...row.voteIDs].reverse().map(BigInt);
      const request = { round: BigInt(row.appeal), disputeId: BigInt(row.disputeID), text: row.justification, voteIDs };
      expect(justificationJson(request)).toBe(row.json);
      expect(await key.signMessage({ message: row.json })).toBe(row.signature);
      const seen = serve(json(200, JSON.parse(row.json)));
      const { wallet, log } = recordingWallet(account, {});
      const posted = await postJustification(session(), config, wallet, {
        ...request,
        chainId: row.chainId,
        account: account.toLowerCase() as Hex,
        key,
        mayRegister: true,
      });
      expect(posted).toEqual({ result: { ok: true, registered: false }, asked: false });
      expect(seen).toMatchObject([{ url: row.url, method: "POST", contentType: row.contentType, body: row.body }]);
      expect(JSON.parse(seen[0]?.body ?? "").justification).toEqual(JSON.parse(row.json));
      expect(log).toEqual([]);
    }
  });

  const registration = oracle.registration;
  const registrationRequest = {
    chainId: 100 as const,
    disputeId: 1678n,
    round: 0n,
    account,
    voteIDs: [2n, 0n],
    text: registration.object.justification,
    key,
  };

  it("registers when the service answers that no key is registered: the oracle's message and second body (C10)", async () => {
    const seen = serve(json(400, { error: registration.notRegistered }), json(200, registration.object));
    const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted).toEqual({ result: { ok: true, registered: true }, asked: true });
    expect(registrationMessage(key.address)).toBe(registration.confirmMessage);
    expect(log).toEqual([{ method: "signMessage", account, message: registration.confirmMessage }]);
    expect(seen.map((request) => request.body)).toEqual([registration.firstBody, registration.secondBody]);
    expect(
      getAddress(
        await recoverMessageAddress({
          message: registration.confirmMessage,
          signature: registration.confirmSignature as Hex,
        }),
      ),
    ).toBe(account);
  });

  it("registers when the service answers that another key is registered (C10)", async () => {
    serve(json(400, { error: SENDER_MISMATCH }), json(200, {}));
    const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({ ok: true, registered: true });
    expect(log).toHaveLength(1);
  });

  const noRegistration: [string, Response | "network error"][] = [
    ["another 400 text", json(400, { error: "stand-in refusal: the seats are not open" })],
    ["a 400 without an error text", new Response("not json", { status: 400 })],
    ["a 400 that names derived without the quotes", json(400, { error: "stand-in: derived key unknown" })],
    ["a 500", json(500, { error: "stand-in: no 'derived' key registered" })],
    ["a 403", json(403, { error: "derived" })],
  ];
  for (const [name, answer] of noRegistration)
    it(`asks no second signature after ${name}: a value, the vote goes on (C10)`, async () => {
      const seen = serve(answer);
      const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
      const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
      expect(posted).toMatchObject({ result: { ok: false, step: "post", error: "refused" }, asked: false });
      expect(log).toEqual([]);
      expect(seen).toHaveLength(1);
    });

  it("asks no second signature when this send already asked one", async () => {
    serve(json(400, { error: registration.notRegistered }));
    const { wallet, log } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: false });
    expect(posted).toEqual({
      result: { ok: false, step: "post", error: "refused", status: 400, message: registration.notRegistered },
      asked: false,
    });
    expect(log).toEqual([]);
  });

  it("asks the registration signature only while the wallet shows the payload's account: else no prompt, a value (M-G3)", async () => {
    const seen = serve(json(400, { error: registration.notRegistered }));
    const { wallet, log } = recordingWallet("0x0000000000000000000000000000000000000b0b", {
      sign: async () => registration.confirmSignature,
    });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted).toEqual({
      result: { ok: false, step: "registration-signature", error: "invalid-wallet" },
      asked: false,
    });
    expect(log).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("returns a rejected registration signature as a value and posts nothing more", async () => {
    const seen = serve(json(400, { error: registration.notRegistered }));
    const { wallet } = recordingWallet(account, {
      sign: async () => {
        throw rejection();
      },
    });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted).toEqual({ result: { ok: false, step: "registration-signature", error: "rejected" }, asked: true });
    expect(seen).toHaveLength(1);
  });

  it("returns a registration the service refuses as a value", async () => {
    serve(
      json(400, { error: registration.notRegistered }),
      json(400, { error: "stand-in refusal of the registration" }),
    );
    const { wallet } = recordingWallet(account, { sign: async () => registration.confirmSignature });
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({
      ok: false,
      step: "registration",
      error: "refused",
      status: 400,
      message: "stand-in refusal of the registration",
    });
  });

  it("returns a network failure as a value", async () => {
    serve("network error");
    const { wallet } = recordingWallet(account, {});
    const posted = await postJustification(session(), config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({ ok: false, step: "post", error: "network-error" });
  });

  it(`gives up after ${JUSTIFICATION_TIMEOUT_MS} ms and aborts the request (C9)`, async () => {
    const seen = serve("hang");
    const clock = fakeClock(0, JUSTIFICATION_TIMEOUT_MS);
    const s = createVoteSession({ storage: memoryStorage(), clock });
    const { wallet } = recordingWallet(account, {});
    const posted = await postJustification(s, config, wallet, { ...registrationRequest, mayRegister: true });
    expect(posted.result).toEqual({ ok: false, step: "post", error: "timeout" });
    expect(clock.elapsed()).toBe(JUSTIFICATION_TIMEOUT_MS);
    expect(seen[0]?.signal?.aborted).toBe(true);
  });

  it("returns unavailable with no request when no service is configured", async () => {
    const seen = serve();
    const { wallet } = recordingWallet(account, {});
    const posted = await postJustification(session(), { rpcUrls: {}, contracts: {} }, wallet, {
      ...registrationRequest,
      mayRegister: true,
    });
    expect(posted.result).toEqual({ ok: false, step: "service", error: "unavailable" });
    expect(seen).toEqual([]);
  });
});

describe("justification draft (M-CUT key, cleared once voted)", () => {
  const KEY = `@kleros/court/100/${account}/1678/justification-draft`;

  it("keeps the text as typed under the draft key and reads it in any key casing", () => {
    const storage = memoryStorage();
    expect(writeJustificationDraft(storage, 100, account.toLowerCase(), 1678n, "  draft\n")).toBeUndefined();
    expect(storage.writes).toEqual([{ key: KEY, value: "  draft\n" }]);
    expect(readJustificationDraft(storage, 100, account, 1678n)).toBe("  draft\n");
    const lower = memoryStorage({ [KEY.toLowerCase()]: "old app" });
    expect(readJustificationDraft(lower, 100, account, 1678n)).toBe("old app");
    expect(readJustificationDraft(memoryStorage(), 100, account, 1678n)).toBe("");
  });

  it("removes the key for an empty text and on clear, under every casing", () => {
    const storage = memoryStorage({ [KEY]: "a", [KEY.toLowerCase()]: "b", other: "c" });
    expect(clearJustificationDraft(storage, 100, account, 1678n)).toBeUndefined();
    expect([...storage.items.keys()]).toEqual(["other"]);
    const typed = memoryStorage({ [KEY]: "a" });
    writeJustificationDraft(typed, 100, account, 1678n, "");
    expect(typed.items.size).toBe(0);
  });

  it("returns storage failures as warnings", () => {
    expect(writeJustificationDraft(memoryStorage({}, { failWrites: true }), 100, account, 1678n, "x")).toEqual({
      kind: "storage-write-failed",
      item: "justification-draft",
    });
    expect(clearJustificationDraft(undefined, 100, account, 1678n)).toEqual({
      kind: "storage-unavailable",
      item: "justification-draft",
    });
    expect(readJustificationDraft(memoryStorage(), 5, account, 1678n)).toBe("");
  });
});

describe("round justifications (C13, D-35)", () => {
  const base = { chainId: 100, disputeId: 1678n, votesLengths: [3n, 7n], period: Period.vote };
  const row = (voteID: unknown, justification: unknown, created_at?: unknown, group: unknown = "1678-0") => ({
    id: `x-${String(voteID)}`,
    disputeIDAndAppeal: group,
    voteID,
    justification,
    ...(created_at === undefined ? {} : { created_at }),
  });

  it("reads nothing for a round whose tally is not final", async () => {
    const seen = serve();
    expect(await readRoundJustifications(config, { ...base, round: 1n })).toEqual({
      ok: false,
      error: "round-not-final",
    });
    expect(seen).toEqual([]);
  });

  it("reads a final round: at most one row per seat (the latest), rows checked one by one", async () => {
    const seen = serve(
      json(200, {
        payload: {
          justifications: [
            row(2, "first", "2026-11-01T10:00:00+00:00"),
            row(0, "only"),
            row(2, "second", "2026-11-02T10:00:00+00:00"),
            row(2, "older", "2026-10-30T10:00:00+00:00"),
            row("1", "as text", null),
            row(1, "later in the answer, same time", null),
            row(3, "a seat the round does not have"),
            row(0, 7),
            row(0, "another round", undefined, "1678-1"),
            row(-1, "negative"),
            "not a row",
          ],
        },
      }),
    );
    const read = await readRoundJustifications(config, { ...base, round: 0n });
    expect(seen).toMatchObject([
      { url: `${URL}/get-justifications?chainId=100&disputeId=1678&round=0`, method: "GET" },
    ]);
    expect(read).toEqual({
      ok: true,
      justifications: [
        { voteID: 0n, text: "only" },
        { voteID: 1n, text: "later in the answer, same time" },
        { voteID: 2n, text: "second", createdAt: "2026-11-02T10:00:00+00:00" },
      ],
      skipped: 8,
    });
  });

  it("keeps the latest row of a seat to the last digit of its time, in any order and offset (C13)", async () => {
    serve(
      json(200, {
        payload: {
          justifications: [
            row(0, "latest", "2026-11-18T00:00:00.123999+00:00"),
            row(0, "earlier", "2026-11-18T00:00:00.123001+00:00"),
            row(1, "earlier", "2026-11-18T00:00:00.123001+00:00"),
            row(1, "latest", "2026-11-18T00:00:00.123999+00:00"),
            row(2, "latest", "2026-11-18T00:00:00.5+00:00"),
            row(2, "earlier", "2026-11-18T00:00:00.123456+00:00"),
            row(3, "same time", "2026-11-18T00:00:00.120+00:00"),
            row(3, "same time, later in the answer", "2026-11-18T00:00:00.12+00:00"),
            row(4, "same time", "2026-11-18T01:00:00.25+01:00"),
            row(4, "same time, later in the answer", "2026-11-18T00:00:00.250Z"),
            row(5, "latest", "2026-11-18T01:00:00.000002+01:00"),
            row(5, "earlier", "2026-11-18T00:00:00.000001+00:00"),
            row(6, "latest", "2026-11-18T00:00:01+00:00"),
            row(6, "earlier", "2026-11-18T00:00:00.999999+00:00"),
            row(7, "dated", "2026-11-18T00:00:00+00:00"),
            row(7, "no time", null),
            row(8, "earlier", "2026-11-18T00:00:00+00:00"),
            row(8, "latest", "2026-11-18T00:00:00.000001+00:00"),
          ],
        },
      }),
    );
    const read = await readRoundJustifications(config, { ...base, votesLengths: [9n, 7n], round: 0n });
    if (!read.ok) throw new Error(read.error);
    expect(read.justifications.map((justification) => justification.text)).toEqual([
      "latest",
      "latest",
      "latest",
      "same time, later in the answer",
      "same time, later in the answer",
      "latest",
      "latest",
      "dated",
      "latest",
    ]);
    expect(read.justifications.map((justification) => justification.voteID)).toEqual([
      0n,
      1n,
      2n,
      3n,
      4n,
      5n,
      6n,
      7n,
      8n,
    ]);
    expect(read.skipped).toBe(9);
  });

  it("reads the current round once the dispute is in the appeal period", async () => {
    serve(json(200, { payload: { justifications: [] } }));
    expect(await readRoundJustifications(config, { ...base, round: 1n, period: Period.appeal })).toEqual({
      ok: true,
      justifications: [],
      skipped: 0,
    });
  });

  const failures: [string, Response | "network error", unknown][] = [
    ["a 500", json(500, { error: "db" }), { ok: false, error: "service-error", status: 500 }],
    ["a body that is not JSON", new Response("<html>", { status: 200 }), { ok: false, error: "invalid-response" }],
    ["no payload", json(200, { justifications: [] }), { ok: false, error: "invalid-response" }],
    ["a network failure", "network error", { ok: false, error: "network-error" }],
  ];
  for (const [name, answer, expected] of failures)
    it(`returns ${name} as an error, distinct from an empty round`, async () => {
      serve(answer);
      expect(await readRoundJustifications(config, { ...base, round: 0n })).toEqual(expected);
    });

  it(`gives up after ${JUSTIFICATION_TIMEOUT_MS} ms (C9)`, async () => {
    serve("hang");
    const sleep = async (ms: number) => {
      expect(ms).toBe(JUSTIFICATION_TIMEOUT_MS);
    };
    expect(await readRoundJustifications(config, { ...base, round: 0n }, { sleep })).toEqual({
      ok: false,
      error: "timeout",
    });
  });

  it("returns unavailable without a service, and invalid-request for values that are not a dispute's", async () => {
    const seen = serve();
    expect(await readRoundJustifications({ rpcUrls: {}, contracts: {} }, { ...base, round: 0n })).toEqual({
      ok: false,
      error: "unavailable",
    });
    for (const request of [
      { ...base, round: 2n },
      { ...base, round: 0n, chainId: 5 },
      { ...base, round: -1n },
      { ...base, round: 0n, votesLengths: [] },
      { ...base, round: 0n, votesLengths: [1] },
      null,
    ])
      expect(await readRoundJustifications(config, request as never)).toMatchObject({
        ok: false,
        error: "invalid-request",
      });
    expect(seen).toEqual([]);
  });
});
