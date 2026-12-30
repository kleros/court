import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailConfirmationOutcome, EmailConfirmationParams } from "../core/index.ts";

// The confirmation is held once per document, in the module: each test imports a fresh copy.
type Module = typeof import("./emailConfirmation.ts");
let confirmation: Module;

beforeEach(async () => {
  vi.resetModules();
  confirmation = await import("./emailConfirmation.ts");
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const ADDRESS = "0x00000000000000000000000000000000000A11cE";
const TOKEN = "sentinel-token-7f3a";

/** Opens `url` in this document as a link would, then runs boot step 2. */
function captureAt(url: string) {
  window.history.replaceState({ prior: "entry state" }, "", url);
  const before = window.history.length;
  confirmation.captureEmailConfirmation(window);
  return { lengthBefore: before };
}

const here = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

/** What `run` receives for the held link, through the operation's only call. */
async function heldParams(): Promise<EmailConfirmationParams | undefined> {
  const entryId = confirmation.emailConfirmationEntry();
  if (entryId === undefined) return undefined;
  let received: EmailConfirmationParams | undefined;
  await confirmation.startEmailConfirmation(entryId, (params) => {
    received = params;
    return Promise.resolve({ outcome: "failed" });
  });
  return received;
}

const HASH_LINK = `#/settings/email-confirmation?address=${ADDRESS}&token=${TOKEN}`;
const SEARCH_LINK = `?address=${ADDRESS}&token=${TOKEN}`;
const OK = { ok: true, address: ADDRESS, token: TOKEN };

describe("boot step 2: the email confirmation link", () => {
  for (const [url, cleaned, held] of [
    [`/1/${HASH_LINK}`, "/1/", OK],
    [`/1/${SEARCH_LINK}#/settings/email-confirmation`, "/1/", OK],
    [`/${HASH_LINK}`, "/", OK],
    [`/1/?utm=x${HASH_LINK}`, "/1/?utm=x", { ok: false }],
    [`/1/${SEARCH_LINK}&x=1#/settings/email-confirmation`, "/1/?x=1", OK],
    [`/100${HASH_LINK}`, "/100", OK],
    [`/1/courts${HASH_LINK}`, "/1/courts", undefined],
    [`/1/${SEARCH_LINK}`, "/1/", undefined],
  ] as const) {
    it(`${url.replace(ADDRESS, "A").replace(TOKEN, "T")}: address bar ${cleaned}, ${held === undefined ? "nothing held" : held.ok ? "the link held" : "a link without values held"}`, async () => {
      const { lengthBefore } = captureAt(url);
      expect(here()).toBe(cleaned);
      expect(window.history).toHaveLength(lengthBefore);
      expect(window.history.state).toEqual({ prior: "entry state" });
      expect(JSON.stringify(window.history.state)).not.toContain(TOKEN);
      expect(window.location.href).not.toContain(TOKEN);
      expect(window.location.href).not.toContain(ADDRESS);
      expect(await heldParams()).toEqual(held);
    });
  }

  it("leaves a URL without the link or the pair as it is", () => {
    const replace = vi.spyOn(window.history, "replaceState");
    captureAt("/1/courts?address=x#/elsewhere");
    expect(replace).toHaveBeenCalledTimes(1);
    expect(here()).toBe("/1/courts?address=x#/elsewhere");
    expect(confirmation.emailConfirmationEntry()).toBeUndefined();
  });

  it("throws when the address bar cannot be rewritten", () => {
    window.history.replaceState(null, "", `/1/${HASH_LINK}`);
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new Error("The browser refused.");
    });
    expect(() => confirmation.captureEmailConfirmation(window)).toThrow();
  });

  it("marks the entry with an id that says nothing about the link", () => {
    captureAt(`/1/${HASH_LINK}`);
    const entryId = confirmation.emailConfirmationEntry() ?? "";
    expect(entryId).toMatch(/^[0-9a-f-]{36}$/);
    expect(entryId).not.toContain(TOKEN);
  });
});

describe("startEmailConfirmation", () => {
  const confirmed: EmailConfirmationOutcome = { outcome: "expired" };

  it("runs once for the owning entry with the link's values and gives every later call the same promise", async () => {
    captureAt(`/1/${HASH_LINK}`);
    const entryId = confirmation.emailConfirmationEntry() ?? "";
    const run = vi.fn((params: EmailConfirmationParams) => {
      void params;
      return Promise.resolve(confirmed);
    });
    const first = confirmation.startEmailConfirmation(entryId, run);
    const second = confirmation.startEmailConfirmation(entryId, run);
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(OK);
    expect(await first).toEqual(confirmed);
  });

  it("answers undefined for another entry's id, and runs nothing", () => {
    captureAt(`/1/${HASH_LINK}`);
    const run = vi.fn(() => Promise.resolve(confirmed));
    expect(confirmation.startEmailConfirmation("another-entry", run)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it("answers undefined when the document holds no confirmation", () => {
    captureAt("/1/");
    const run = vi.fn(() => Promise.resolve(confirmed));
    expect(confirmation.startEmailConfirmation("any", run)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it("passes a held link without values to the run as it is", async () => {
    captureAt(`/1/?utm=x${HASH_LINK}`);
    expect(await heldParams()).toEqual({ ok: false });
  });
});
