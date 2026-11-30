// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CourtConfig } from "./config.ts";
import { loadEvidence } from "./evidence.ts";

// Expected values are written from master's evidenceFetcher and normalizeEvidenceJSON
// (src/bootstrap/dataloader.js:412-483) as the evidence-page rules (a)-(f) change them
// (newest first, one page, item states, the card's fields, the 65,536-byte cap, 6 GETs at a time); a live subgraph and
// gateway are the lab stage's oracle, not this file's.

const GATEWAY = "http://gateway.invalid";
const SUBGRAPH = "http://subgraph.invalid/1";
const config: CourtConfig = {
  rpcUrls: {},
  contracts: {},
  displaySubgraphUrls: { 1: SUBGRAPH },
  ipfsGateway: GATEWAY,
};
const CID_A = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";
const CID_B = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";

const row = (URI: unknown, sender = ALICE, creationTime = "1700000000") => ({ URI, sender, creationTime });

type Answer = { readonly status?: number; readonly body: string } | "network error";

/** Stubs fetch: POSTs get the subgraph answer for `rows`; GETs get `files[url]` (an unlisted URL fails the test). */
function serve(rows: unknown[], files: Record<string, Answer> = {}) {
  const gets: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = String(input);
    if (init?.method === "POST") {
      expect(url).toBe(SUBGRAPH);
      return Response.json({ data: { dispute: { evidenceGroup: { evidence: rows } } } });
    }
    gets.push(url);
    expect(init).toEqual({ headers: { Accept: "application/json, text/plain, */*" }, signal: expect.any(AbortSignal) });
    const answer = files[url];
    if (answer === undefined) throw new Error(`unexpected GET ${url}`);
    if (answer === "network error") throw new TypeError("Failed to fetch");
    const status = answer.status ?? 200;
    return new Response(status === 204 ? null : answer.body, { status });
  });
  vi.stubGlobal("fetch", fetch);
  return { fetch, gets };
}

const file = (body: unknown, status?: number) => ({ status, body: JSON.stringify(body) });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadEvidence", () => {
  it("fetches each file from the gateway, lists newest first by submittedAt and keeps the card's fields", async () => {
    const a = { title: "A", description: "first", fileURI: "/ipfs/x/a.pdf", fileTypeExtension: "pdf" };
    const b = { name: "B", description: "second" };
    const { gets } = serve([row(`ipfs://${CID_B}`), row(`/ipfs/${CID_A}/evidence.json`, BOB, "1700000100")], {
      [`${GATEWAY}/ipfs/${CID_A}/evidence.json`]: file(a),
      [`${GATEWAY}/ipfs/${CID_B}`]: file(b),
    });
    expect(await loadEvidence(config, 1, 7n)).toEqual([
      {
        state: "loaded",
        evidenceJSON: a,
        uri: `/ipfs/${CID_A}/evidence.json`,
        submittedAt: "1700000100",
        submittedBy: BOB,
        hasSubgraphRow: true,
      },
      {
        state: "loaded",
        evidenceJSON: b,
        uri: `ipfs://${CID_B}`,
        submittedAt: "1700000000",
        submittedBy: ALICE,
        hasSubgraphRow: true,
      },
    ]);
    expect(gets).toEqual([`${GATEWAY}/ipfs/${CID_A}/evidence.json`, `${GATEWAY}/ipfs/${CID_B}`]);
  });

  it("keeps a URI that is not content-addressed (T33#1 dot-segments included) as a not-content-addressed item in its place, unfetched; a URI that is not text is undecodable", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dot = `/ipfs/${CID_A}/../../ipns/example.invalid`;
    const { gets } = serve(
      [
        row("https://example.com/evidence.json"),
        row(`/ipfs/${CID_A}`),
        row(dot),
        row("/ipns/k51qzi5uqu5dgutdk6i1ynyzg"),
        row(null),
        null,
      ],
      { [`${GATEWAY}/ipfs/${CID_A}`]: file({ name: "kept" }) },
    );
    const items = await loadEvidence(config, 1, 7n);
    expect(items.map((item) => [item.state, item.uri, item.submittedBy])).toEqual([
      ["not-content-addressed", "https://example.com/evidence.json", ALICE],
      ["loaded", `/ipfs/${CID_A}`, ALICE],
      ["not-content-addressed", dot, ALICE],
      ["not-content-addressed", "/ipns/k51qzi5uqu5dgutdk6i1ynyzg", ALICE],
      ["undecodable", undefined, ALICE],
      ["undecodable", undefined, undefined],
    ]);
    expect(items[1]).toMatchObject({ evidenceJSON: { name: "kept" } });
    expect(gets).toEqual([`${GATEWAY}/ipfs/${CID_A}`]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("a URI that cannot be turned into text is an undecodable item; the other rows load", async () => {
    // The subgraph answer is JSON, so `{"toString":null}` reaches the row as an object whose toString is not callable.
    serve([row({ toString: null }), row(`/ipfs/${CID_A}`, BOB)], {
      [`${GATEWAY}/ipfs/${CID_A}`]: file({ name: "valid" }),
    });
    expect(await loadEvidence(config, 1, 7n)).toEqual([
      { state: "undecodable", uri: undefined, submittedAt: "1700000000", submittedBy: ALICE, hasSubgraphRow: true },
      {
        state: "loaded",
        evidenceJSON: { name: "valid" },
        uri: `/ipfs/${CID_A}`,
        submittedAt: "1700000000",
        submittedBy: BOB,
        hasSubgraphRow: true,
      },
    ]);
  });

  it("turns a failed GET into a failed item with master's text, in place", async () => {
    const url = (n: number) => `${GATEWAY}/ipfs/${CID_A}/${n}.json`;
    serve(
      [1, 2, 3, 4].map((n) => row(`/ipfs/${CID_A}/${n}.json`, ALICE, `${1700000000 + n}`)),
      {
        [url(1)]: { status: 404, body: "not found" },
        [url(2)]: "network error",
        [url(3)]: file({ name: "partial" }, 206),
        [url(4)]: file({ name: "ok" }),
      },
    );
    const at = (n: number) => ({
      uri: `/ipfs/${CID_A}/${n}.json`,
      submittedAt: `${1700000000 + n}`,
      submittedBy: ALICE,
    });
    expect(await loadEvidence(config, 1, 7n)).toEqual([
      { state: "loaded", evidenceJSON: { name: "ok" }, ...at(4), hasSubgraphRow: true },
      {
        state: "failed",
        error: `HTTP Error: Unable to fetch file at ${url(3)}. Returned status code 206. Requested URI: ${url(3)}`,
        ...at(3),
        hasSubgraphRow: true,
      },
      { state: "failed", error: `Network Error. Requested URI: ${url(2)}`, ...at(2), hasSubgraphRow: true },
      {
        state: "failed",
        error: `Request failed with status code 404. Requested URI: ${url(1)}`,
        ...at(1),
        hasSubgraphRow: true,
      },
    ]);
  });

  it("turns a file above the 65,536-byte evidence file cap into a too-large item and loads the others", async () => {
    const CAP = 65_536;
    const big = `${GATEWAY}/ipfs/${CID_A}/big.json`;
    const small = `${GATEWAY}/ipfs/${CID_B}`;
    serve([row(`/ipfs/${CID_A}/big.json`), row(`/ipfs/${CID_B}`, BOB)], { [small]: { body: '{"title":"small"}' } });
    const inner = globalThis.fetch;
    const bigBody = new Uint8Array(CAP + 1).fill(0x20);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async (input, init) =>
        String(input) === big ? new Response(bigBody) : inner(input, init),
      ),
    );
    expect(await loadEvidence(config, 1, 7n)).toEqual([
      {
        state: "too-large",
        uri: `/ipfs/${CID_A}/big.json`,
        submittedAt: "1700000000",
        submittedBy: ALICE,
        hasSubgraphRow: true,
      },
      {
        state: "loaded",
        evidenceJSON: { title: "small" },
        uri: `/ipfs/${CID_B}`,
        submittedAt: "1700000000",
        submittedBy: BOB,
        hasSubgraphRow: true,
      },
    ]);
  });

  it("keeps at most 6 file GETs in flight, starts the first 6 together and lists the first 100 of 150 rows", async () => {
    const uris = Array.from({ length: 150 }, (_, n) => `/ipfs/${CID_A}/${n}.json`);
    const rows = uris.map((uri) => row(uri));
    const inflight = { open: 0, peak: 0, gets: 0, firstTick: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async (input, init) => {
        if (init?.method === "POST") return Response.json({ data: { dispute: { evidenceGroup: { evidence: rows } } } });
        inflight.gets++;
        inflight.peak = Math.max(inflight.peak, ++inflight.open);
        if (inflight.gets <= 6) inflight.firstTick = inflight.open;
        await new Promise((resolve) => setTimeout(resolve, 0));
        inflight.open--;
        return Response.json({ title: Number(/\/(\d+)\.json$/.exec(String(input))?.[1]) });
      }),
    );
    const items = await loadEvidence(config, 1, 7n);
    expect(inflight).toEqual({ open: 0, peak: 6, gets: 100, firstTick: 6 });
    expect(items.map((item) => (item.state === "loaded" ? item.evidenceJSON : item))).toEqual(
      uris.slice(0, 100).map((_, n) => ({ title: n })),
    );
    expect(items.map((item) => item.uri)).toEqual(uris.slice(0, 100));
  });

  it("copies a PoH `evidence` field into `fileURI` only when fileURI is not truthy (normalizeEvidenceJSON), keeping the card's fields", async () => {
    const bodies = [
      { name: "PoH", evidence: "/ipfs/QmPoH/video.mp4" },
      { name: "both", evidence: "/ipfs/QmE", fileURI: "/ipfs/QmF" },
      { name: "empty fileURI", evidence: "/ipfs/QmE", fileURI: "" },
      { name: "no file", evidence: "" },
      ["evidence", "array"],
    ];
    serve(
      bodies.map((_, n) => row(`/ipfs/${CID_A}/${n}.json`)),
      Object.fromEntries(bodies.map((body, n) => [`${GATEWAY}/ipfs/${CID_A}/${n}.json`, file(body)])),
    );
    const files = await loadEvidence(config, 1, 7n);
    expect(files.map((item) => (item.state === "loaded" ? item.evidenceJSON : item.state))).toEqual([
      { name: "PoH", fileURI: "/ipfs/QmPoH/video.mp4" },
      { name: "both", fileURI: "/ipfs/QmF" },
      { name: "empty fileURI", fileURI: "/ipfs/QmE" },
      { name: "no file" },
      "invalid",
    ]);
  });

  it("a body that is not JSON (an empty one included) is a not-json item; JSON that is not an object is invalid", async () => {
    const url = (n: number) => `${GATEWAY}/ipfs/${CID_A}/${n}`;
    serve(
      [0, 1, 2, 3].map((n) => row(`${CID_A}/${n}`)),
      {
        [url(0)]: { body: "<html>Welcome to the root!</html>" },
        [url(1)]: { body: "" },
        [url(2)]: { body: "null" },
        [url(3)]: { body: "42" },
      },
    );
    const files = await loadEvidence(config, 1, 7n);
    expect(files.map((item) => item.state)).toEqual(["not-json", "not-json", "invalid", "invalid"]);
  });

  it("returns an empty list for a dispute without evidence", async () => {
    serve([]);
    expect(await loadEvidence(config, 1, 7n)).toEqual([]);
  });

  it("rejects when the list cannot be read, as master's fetcher throws into SWR", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: { dispute: null } })),
    );
    await expect(loadEvidence(config, 1, 7n)).rejects.toThrow("The display subgraph of chain 1 has no dispute 7");
  });

  it("rejects instead of dropping or failing every item when the config has no gateway", async () => {
    const { gets } = serve([row(`/ipfs/${CID_A}`)]);
    await expect(loadEvidence({ ...config, ipfsGateway: undefined }, 1, 7n)).rejects.toThrow(
      "No IPFS gateway configured",
    );
    expect(gets).toEqual([]);
  });
});
