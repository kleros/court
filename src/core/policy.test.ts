// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourtConfig } from "./config.ts";
import { loadPolicy } from "./policy.ts";

// Expected values are written from master's loadPolicy (src/bootstrap/dataloader.js:348-372) and the field reads of
// its consumers; a live gateway is the lab stage's oracle, not this file's.

const GATEWAY = "http://gateway.invalid";
const config: CourtConfig = { rpcUrls: {}, contracts: {}, ipfsGateway: GATEWAY };
const CID = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const URI = `/ipfs/${CID}/policy.json`;
const URL_ = `${GATEWAY}/ipfs/${CID}/policy.json`;

const invalidCourtData = {
  description: "Please contact the governance team.",
  name: "Invalid Court Data",
  summary: "The data for this court is not formatted correctly or has been tampered since the time of its submission.",
};

/** Stubs the global fetch with one answer for every call. */
function gateway(body: string | (() => never), status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    typeof body === "function" ? body() : new Response(status === 204 ? null : body, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const json = (value: unknown) => JSON.stringify(value);

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadPolicy: master's value", () => {
  it("returns the gateway's JSON as it is, from the gateway URL, with axios's Accept header", async () => {
    const policy = { name: "General Court", description: "d", summary: "s", requiredSkills: "r", extra: [1] };
    const fetch = gateway(json(policy));
    expect(await loadPolicy(config, URI)).toEqual({ policy, problems: [] });
    expect(fetch).toHaveBeenCalledWith(URL_, { headers: { Accept: "application/json, text/plain, */*" } });
  });

  it("gives undefined for an empty URI, logs master's line and fetches nothing", async () => {
    const fetch = gateway("{}");
    expect(await loadPolicy(config, "")).toEqual({ policy: undefined, problems: [], error: "No URI provided" });
    expect(consoleError).toHaveBeenCalledWith("No URI provided");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gives Invalid Court Data, without fetching, for a URI that is not content-addressed", async () => {
    const fetch = gateway("{}");
    for (const uri of ["https://example.com/policy.json", "/ipns/k51qzi5uqu5dgutdk6i1ynyzg", "whatever", "   "])
      expect(await loadPolicy(config, uri)).toEqual({
        policy: invalidCourtData,
        problems: [],
        error: `Policy URI is not content-addressed: ${uri}`,
      });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gives Invalid Court Data, without fetching, for a URI with a dot-segment after the CID (T33#1)", async () => {
    const fetch = gateway("{}");
    const uri = `/ipfs/${CID}/../../ipns/example.invalid`;
    expect(await loadPolicy(config, uri)).toEqual({
      policy: invalidCourtData,
      problems: [],
      error: `Policy URI is not content-addressed: ${uri}`,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gives Invalid Court Data when the GET fails or the status is not 200", async () => {
    gateway("not found", 404);
    expect(await loadPolicy(config, URI)).toEqual({
      policy: invalidCourtData,
      problems: [],
      error: "Request failed with status code 404",
    });
    gateway(json({ name: "Partial" }), 206);
    expect(await loadPolicy(config, URI)).toEqual({
      policy: invalidCourtData,
      problems: [],
      error: `HTTP Error: Unable to fetch file at ${URL_}. Returned status code 206`,
    });
    gateway(() => {
      throw new TypeError("Failed to fetch");
    });
    expect(await loadPolicy(config, URI)).toEqual({ policy: invalidCourtData, problems: [], error: "Network Error" });
  });

  it("gives a new Invalid Court Data object each time, as master", async () => {
    gateway("", 500);
    const first = await loadPolicy(config, URI);
    const second = await loadPolicy(config, URI);
    expect(first.policy).toEqual(second.policy);
    expect(first.policy).not.toBe(second.policy);
  });

  it("rejects instead of showing Invalid Court Data when the config has no gateway", async () => {
    const fetch = gateway("{}");
    await expect(loadPolicy({ rpcUrls: {}, contracts: {} }, URI)).rejects.toThrow("No IPFS gateway configured");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("loadPolicy: schema problems (reported, never applied)", () => {
  it.each([
    ["a body that is not JSON", "<html>Welcome to the root!</html>", "<html>Welcome to the root!</html>"],
    ["an empty body", "", ""],
    ["a JSON array", json([{ name: "x" }]), [{ name: "x" }]],
    ["JSON null", "null", null],
    ["a JSON number", "5", 5],
    ["a JSON string", json("General Court"), "General Court"],
  ])("reports %s as not an object and still returns it", async (_label, body, policy) => {
    gateway(body);
    expect(await loadPolicy(config, URI)).toEqual({ policy, problems: [{ problem: "not an object" }] });
  });

  it("reports a missing, non-string or empty name", async () => {
    const cases: [unknown, unknown][] = [
      [{ description: "d" }, { field: "name", problem: "missing" }],
      [{ name: {} }, { field: "name", problem: "not a string" }],
      [{ name: 5 }, { field: "name", problem: "not a string" }],
      [{ name: null }, { field: "name", problem: "not a string" }],
      [{ name: ["x"] }, { field: "name", problem: "not a string" }],
      [{ name: "" }, { field: "name", problem: "empty" }],
      [{ name: "  " }, { field: "name", problem: "empty" }],
    ];
    for (const [policy, problem] of cases) {
      gateway(json(policy));
      expect(await loadPolicy(config, URI)).toEqual({ policy, problems: [problem] });
    }
  });

  it("reports description, summary and requiredSkills only when present and not a string", async () => {
    gateway(json({ name: "Court", summary: 5, description: true, requiredSkills: { basename: "a/b" } }));
    expect((await loadPolicy(config, URI)).problems).toEqual([
      { field: "description", problem: "not a string" },
      { field: "summary", problem: "not a string" },
      { field: "requiredSkills", problem: "not a string" },
    ]);
    gateway(json({ name: "Court", summary: null }));
    expect((await loadPolicy(config, URI)).problems).toEqual([{ field: "summary", problem: "not a string" }]);
    gateway(json({ name: "Court" }));
    expect((await loadPolicy(config, URI)).problems).toEqual([]);
    gateway(json({ name: "Court", description: "", summary: "", requiredSkills: "" }));
    expect((await loadPolicy(config, URI)).problems).toEqual([]);
  });

  it("checks no other field and reads only own fields", async () => {
    const policy = { name: "Court", rules: 5, title: {}, constructor: 1 };
    gateway(json(policy));
    expect(await loadPolicy(config, URI)).toEqual({ policy, problems: [] });
    gateway('{"__proto__":{"name":"x"}}');
    expect((await loadPolicy(config, URI)).problems).toEqual([{ field: "name", problem: "missing" }]);
  });

  it("keeps duplicate keys as JSON.parse does (the last one wins), as master's axios", async () => {
    gateway('{"name":"First","name":"Second"}');
    expect(await loadPolicy(config, URI)).toEqual({ policy: { name: "Second" }, problems: [] });
  });
});
