// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { rejection, stubGateway, utf8 } from "../test/gateway-double.ts";
import type { CourtConfig } from "./config.ts";
import { DEFAULT_IPFS_GATEWAY, fetchFile, isContentAddressed, isSafeNavigationUrl, toHttpUrl } from "./ipfs.ts";

const config: CourtConfig = { rpcUrls: {}, contracts: {}, ipfsGateway: DEFAULT_IPFS_GATEWAY };

//Mainnet General Court policy
const CID_V0 = "Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB";

//IPFS docs example
const CID_V1 = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const GATEWAY_URL = `${DEFAULT_IPFS_GATEWAY}/ipfs/${CID_V0}`;

describe("toHttpUrl", () => {
  it("resolves all common IPFS URI forms to the gateway", () => {
    expect(toHttpUrl(config, `/ipfs/${CID_V0}`)).toBe(GATEWAY_URL);
    expect(toHttpUrl(config, `ipfs/${CID_V0}`)).toBe(GATEWAY_URL);
    expect(toHttpUrl(config, `ipfs://${CID_V0}`)).toBe(GATEWAY_URL);
    expect(toHttpUrl(config, `ipfs:${CID_V0}`)).toBe(GATEWAY_URL);
    expect(toHttpUrl(config, `ipfs://ipfs/${CID_V0}`)).toBe(GATEWAY_URL);
  });

  it("resolves legacy fs: forms to the gateway", () => {
    expect(toHttpUrl(config, `fs:/ipfs/${CID_V0}`)).toBe(GATEWAY_URL);
    expect(toHttpUrl(config, `fs://ipfs/${CID_V0}`)).toBe(GATEWAY_URL);
  });

  it("resolves bare hashes to the gateway", () => {
    expect(toHttpUrl(config, CID_V0)).toBe(GATEWAY_URL);
    expect(toHttpUrl(config, `${CID_V0}/file.json`)).toBe(`${GATEWAY_URL}/file.json`);
  });

  it("returns absolute http(s) URLs unchanged", () => {
    const curateURL = "https://curate.kleros.io/tcr/1/0x6e31D83B0c696f7D57241d3DffD0f2B628D14C67";
    expect(toHttpUrl(config, curateURL)).toBe(curateURL);
    expect(toHttpUrl(config, "http://google.com")).toBe("http://google.com");
  });

  it("returns undefined for empty or non-string input", () => {
    expect(toHttpUrl(config, "")).toBeUndefined();
    expect(toHttpUrl(config, "   ")).toBeUndefined();
    expect(toHttpUrl(config, null)).toBeUndefined();
    expect(toHttpUrl(config, undefined)).toBeUndefined();
    expect(toHttpUrl(config, 42)).toBeUndefined();
  });

  it("ignores surrounding whitespace", () => {
    expect(toHttpUrl(config, ` /ipfs/${CID_V0} `)).toBe(GATEWAY_URL);
    expect(toHttpUrl(config, " https://curate.kleros.io ")).toBe("https://curate.kleros.io");
  });
});

describe("isContentAddressed", () => {
  it("accepts all common IPFS URI forms", () => {
    expect(isContentAddressed(`/ipfs/${CID_V0}`)).toBe(true);
    expect(isContentAddressed(`ipfs/${CID_V0}`)).toBe(true);
    expect(isContentAddressed(`ipfs://${CID_V1}`)).toBe(true);
    expect(isContentAddressed(`ipfs:${CID_V0}`)).toBe(true);
    expect(isContentAddressed(`fs:/ipfs/${CID_V0}`)).toBe(true);
  });

  it("accepts bare CIDv0 and base32 CIDv1 hashes, with or without a path", () => {
    expect(isContentAddressed(CID_V0)).toBe(true);
    expect(isContentAddressed(CID_V1)).toBe(true);
    expect(isContentAddressed(`${CID_V0}/file.json`)).toBe(true);
  });

  it("rejects host-anchored and mutable URIs", () => {
    expect(isContentAddressed(`https://cdn.kleros.link/ipfs/${CID_V1}`)).toBe(false);
    expect(isContentAddressed("http://example.com")).toBe(false);
    expect(isContentAddressed("ipns://k51qzi5uqu5dgutdk6i1ynyzg")).toBe(false);
    expect(isContentAddressed("/ipns/k51qzi5uqu5dgutdk6i1ynyzg")).toBe(false);
  });

  it("rejects strings that only resemble hashes", () => {
    expect(isContentAddressed("Qmtooshort")).toBe(false);
    expect(isContentAddressed(`${CID_V0}X`)).toBe(false);
    expect(isContentAddressed("whatever")).toBe(false);
    expect(isContentAddressed("some random text")).toBe(false);
  });

  it("bounds a base32 CIDv1 to 50 to 199 characters after its first", () => {
    const accepted = [49, 50, 199, 200].map((length) => isContentAddressed(`/ipfs/b${"a".repeat(length)}/file.json`));
    expect(accepted).toEqual([false, true, true, false]);
  });

  it("rejects accepted prefixes that are not followed by a CID", () => {
    expect(isContentAddressed("/ipfs/whatever")).toBe(false);
    expect(isContentAddressed("ipfs:whatever")).toBe(false);
    expect(isContentAddressed("ipfs::whatever")).toBe(false);
    expect(isContentAddressed("fs:/ipfs/whatever")).toBe(false);
  });

  it("rejects empty or non-string input", () => {
    expect(isContentAddressed("")).toBe(false);
    expect(isContentAddressed(null)).toBe(false);
    expect(isContentAddressed(undefined)).toBe(false);
  });
});

// T33#1: a URI whose path after the CID holds a dot-segment is not content-addressed. A dot-segment is `.` or
// `..`, with `%2e` (any case) for a dot; segments are separated by `/` and `\`; tabs and newlines are dropped, then
// trailing controls and spaces, and the path ends at the first `?` or `#`.

describe("isContentAddressed: T33#1 dot-segments", () => {
  const rejected = [
    `/ipfs/${CID_V0}/../../ipns/example.invalid`,
    `/ipfs/${CID_V0}/%2e%2e/%2E%2E/ipns/example.invalid`,
    `/ipfs/${CID_V0}/..\\..\\ipns\\example.invalid`,
    `/ipfs/${CID_V0}/../..`,
    `ipfs://${CID_V1}/../../ipns/example.invalid`,
    `${CID_V0}/.%2e/%2e./ipns/x`,
    `${CID_V0}/%2E%2e/%2e%2E/x`,
    // Tabs and newlines anywhere, and controls at the end, are dropped; the path ends at `?` or `#`.
    `${CID_V0}/.\n./.\t./ipns/x`,
    `${CID_V0}/.\r.`,
    `${CID_V0}/..\u0001`,
    `${CID_V0}/..\u0000`,
    `${CID_V0}/..?x=1`,
    `${CID_V0}/..#top`,
    // Dot-segments between names, and `..` followed by the same CID.
    `${CID_V0}/.`,
    `${CID_V0}/./file.json`,
    `${CID_V0}/a/../file.json`,
    `${CID_V0}/a/%2e%2e/file.json`,
    `${CID_V0}/a/%2E/file.json`,
    `/ipfs/${CID_V0}/../${CID_V0}/file.json`,
    `${CID_V0}/a\\..\\file.json`,
  ];

  it.each(rejected)("rejects %j: dot-segment after the CID (T33#1)", (uri) => {
    expect(isContentAddressed(uri)).toBe(false);
  });

  // No segment is `.` or `..` (dots inside a name, `%2e%2e%2e`, empty segments), or the dots come after `?` or `#`.
  const kept = [
    `${CID_V0}/...`,
    `${CID_V0}/.hidden`,
    `${CID_V0}/a..b.json`,
    `${CID_V0}/..a`,
    `${CID_V0}/a%2eb.json`,
    `${CID_V0}/%2e%2e%2e`,
    `${CID_V0}/my file.pdf`,
    `${CID_V0}/100%.pdf`,
    `${CID_V0}//file.json`,
    `${CID_V0}?filename=x.html`,
    `${CID_V0}?x=/../../ipns/y`,
    `${CID_V0}#/../../ipns/y`,
    `${CID_V0}/file.json?a=..#..`,
    `${CID_V1}/evidence.json`,
  ];

  it.each(kept)("keeps %j: no dot-segment after the CID", (uri) => {
    expect(isContentAddressed(uri)).toBe(true);
  });

  it("gives the same answer for every IPFS prefix of the same path, and never accepts a stem that is not a CID", () => {
    const prefixes = ["", "/ipfs/", "ipfs/", "ipfs://", "ipfs:", "ipfs://ipfs/", "fs:/ipfs/", "fs://ipfs/", " /ipfs/"];
    const cids = [CID_V0, CID_V1, "Qmtooshort", "whatever"];
    const segments = ["", ".", "..", "%2e", "%2E.", ".%2e", "...", "a", "a.b", "%2e%2e%2e", " ", ".\t.", "..\u0001"];
    const tails = ["", "/", "?q=/..", "#/..", "/file.json"];
    const prefixDependent: string[] = [];
    const acceptedWithoutCid: string[] = [];
    let accepted = 0;
    for (const cid of cids)
      for (const first of segments)
        for (const second of segments)
          for (const separator of ["/", "\\"])
            for (const tail of tails) {
              const path = `${cid}${separator}${first}${separator}${second}${tail}`;
              const answer = isContentAddressed(path);
              for (const prefix of prefixes) {
                const uri = `${prefix}${path}`;
                const result = isContentAddressed(uri);
                if (result !== answer) prefixDependent.push(uri);
                if (result && cid !== CID_V0 && cid !== CID_V1) acceptedWithoutCid.push(uri);
                if (result) accepted++;
              }
            }
    expect(prefixDependent).toEqual([]);
    expect(acceptedWithoutCid).toEqual([]);
    expect(accepted).toBeGreaterThan(1000);
  });
});

// T33#1, `%2f` (any case) as a separator too: a dot-segment formed with it is not content-addressed. Not refused:
// `%5c` (any case), `%252e`, `..;`, and `%2f` without a dot-segment.

describe("isContentAddressed: T33#1 dot-segments formed by %2f", () => {
  // Gnosis court 0 policy directory.
  const A = "QmTsPLwhozEqjWnYKsnamZiJW47LFT7LzkQhKw5ygQxqyH";

  const rejected = [
    // `..` twice (literal or `%2e`), joined by `%2f` or `%2F`, then a path.
    `/ipfs/${A}/..%2f..%2fipfs/${CID_V0}`,
    `/ipfs/${A}/..%2F..%2Fipfs/${CID_V0}`,
    `/ipfs/${A}/%2e%2e%2f%2e%2e%2fipfs/${CID_V0}`,
    `/ipfs/${A}/..%2f..%2fipns/${CID_V0}`,
    // Case variants.
    `/ipfs/${A}/%2E%2E%2F%2E%2E%2Fipfs/${CID_V0}`,
    `/ipfs/${A}/..%2f..%2Fipfs/${CID_V0}`,
    `/ipfs/${A}/.%2e%2F.%2E%2fipfs/${CID_V0}`,
    `/ipfs/${A}/%2E.%2f%2e.%2Fipfs/${CID_V0}`,
    // With literal separators too.
    `/ipfs/${A}/..%2f../ipfs/${CID_V0}`,
    `/ipfs/${A}/%2E%2E%2F../ipfs/${CID_V0}`,
    `/ipfs/${A}/..%2f..%2f../ipfs/${CID_V0}`,
    // One level, other prefixes, a query, and a tab.
    `ipfs://${A}/..%2f${CID_V0}`,
    `${A}/..%2F`,
    `fs:/ipfs/${A}/x/..%2f..%2f..%2fipfs/${CID_V0}`,
    `ipfs://${CID_V1}/%2e%2e%2F%2E%2e%2fipns/example.invalid`,
    `/ipfs/${A}/..%2f..%2fipfs/${CID_V0}?filename=x.json`,
    `/ipfs/${A}/..%2\tf..%2fipfs/${CID_V0}`,
    // Dot-segments between names.
    `${CID_V0}/a%2f..%2ffile.json`,
    `${CID_V0}/.%2ffile.json`,
    `${CID_V0}/a%2F%2e%2E%2Ffile.json`,
    `/ipfs/${CID_V0}/a/b%2f..`,
  ];

  it.each(rejected)("rejects %j: dot-segment after the CID (T33#1)", (uri) => {
    expect(isContentAddressed(uri)).toBe(false);
  });

  // `%5c` (any case), `%252e`, `..;`, and `%2f` without a dot-segment.
  const kept = [
    `/ipfs/${A}/..%5c..%5cipfs/${CID_V0}`,
    `/ipfs/${A}/..%5C..%5Cipfs/${CID_V0}`,
    `/ipfs/${A}/%252e%252e/%252e%252e/ipfs/${CID_V0}`,
    `/ipfs/${A}/..;/..;/ipfs/${CID_V0}`,
    `${CID_V0}/a%2fb.json`,
    `${CID_V0}/a%2Fb%2Fc.json`,
    `${CID_V0}/...%2ffile.json`,
    `${CID_V0}/a..%2fb`,
    `${CID_V0}/..a%2Fb`,
    `${CID_V0}/%252f..%252f`,
    `${CID_V0}?x=..%2f..%2fipfs`,
    `${CID_V0}#..%2f..`,
  ];

  it.each(kept)("keeps %j: no dot-segment after the CID", (uri) => {
    expect(isContentAddressed(uri)).toBe(true);
  });

  it("gives the same answer for every IPFS prefix, separator form and %2e/%2f letter case of the same path, and never accepts a stem that is not a CID", () => {
    const prefixes = ["", "/ipfs/", "ipfs://", "ipfs:", "fs:/ipfs/", " /ipfs/"];
    const cids = [CID_V0, CID_V1, "Qmtooshort"];
    const segments = ["", ".", "..", "%2e", "%2E.", ".%2e", "...", "a", "%2e%2e%2e", ".\t.", "..%2f..", ".%2F"];
    const separators = ["/", "\\", "%2f", "%2F"];
    const tails = ["", "/x", "?q=%2f..", "%2fx"];
    const differing: string[] = [];
    const acceptedWithoutCid: string[] = [];
    let accepted = 0;
    for (const cid of cids)
      for (const first of segments)
        for (const second of segments)
          for (const tail of tails) {
            const answer = isContentAddressed(`${cid}/${first}/${second}/${tail}`);
            for (const prefix of prefixes)
              for (const separator of separators)
                for (const inner of separators) {
                  const uri = `${prefix}${cid}/${first}${separator}${second}${inner}${tail}`;
                  const result = isContentAddressed(uri);
                  const lower = uri.replace(/%2[ef]/gi, (code) => code.toLowerCase());
                  const upper = uri.replace(/%2[ef]/gi, (code) => code.toUpperCase());
                  if (result !== answer || isContentAddressed(lower) !== result || isContentAddressed(upper) !== result)
                    differing.push(uri);
                  if (result && cid !== CID_V0 && cid !== CID_V1) acceptedWithoutCid.push(uri);
                  if (result) accepted++;
                }
          }
    expect(differing).toEqual([]);
    expect(acceptedWithoutCid).toEqual([]);
    expect(accepted).toBeGreaterThan(1000);
  });
});

describe("toHttpUrl and the gateway setting", () => {
  it("uses the configured gateway", () => {
    expect(toHttpUrl({ ...config, ipfsGateway: "http://127.0.0.1:8080" }, `/ipfs/${CID_V0}`)).toBe(
      `http://127.0.0.1:8080/ipfs/${CID_V0}`,
    );
  });

  it("throws only when it needs the gateway and none is configured", () => {
    const noGateway: CourtConfig = { rpcUrls: {}, contracts: {} };
    expect(() => toHttpUrl(noGateway, `/ipfs/${CID_V0}`)).toThrow("No IPFS gateway configured");
    expect(() => toHttpUrl({ ...noGateway, ipfsGateway: "" }, "whatever")).toThrow("No IPFS gateway configured");
    expect(toHttpUrl(noGateway, "https://curate.kleros.io")).toBe("https://curate.kleros.io");
    expect(toHttpUrl(noGateway, " ")).toBeUndefined();
  });

  it("keeps the previous app's quirks: a non-IPFS string still maps to the gateway; only lowercase http(s) is absolute", () => {
    expect(toHttpUrl(config, "whatever")).toBe(`${DEFAULT_IPFS_GATEWAY}/ipfs/whatever`);
    expect(toHttpUrl(config, "HTTPS://example.com")).toBe(`${DEFAULT_IPFS_GATEWAY}/ipfs/HTTPS://example.com`);
    expect(toHttpUrl(config, "Qmtooshort/file.json")).toBe(`${DEFAULT_IPFS_GATEWAY}/ipfs/Qmtooshort/file.json`);
  });

  it("maps a dot-segment URI under the gateway unchanged (T33#1 is isContentAddressed's check)", () => {
    expect(toHttpUrl(config, `/ipfs/${CID_V0}/../../ipns/x`)).toBe(`${GATEWAY_URL}/../../ipns/x`);
  });

  it("is https://cdn.kleros.link", () => {
    expect(DEFAULT_IPFS_GATEWAY).toBe("https://cdn.kleros.link");
  });
});

describe("isSafeNavigationUrl", () => {
  it("accepts https URLs only", () => {
    expect(isSafeNavigationUrl("https://cdn.kleros.link/ipfs/x")).toBe(true);
    expect(isSafeNavigationUrl(" https://curate.kleros.io ")).toBe(true);
    expect(isSafeNavigationUrl("HTTPS://EXAMPLE.COM")).toBe(true);
    expect(isSafeNavigationUrl("http://example.com")).toBe(false);
    expect(isSafeNavigationUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeNavigationUrl("data:text/html,x")).toBe(false);
    expect(isSafeNavigationUrl("vbscript:x")).toBe(false);
    expect(isSafeNavigationUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeNavigationUrl("/ipfs/x")).toBe(false);
    expect(isSafeNavigationUrl("")).toBe(false);
    expect(isSafeNavigationUrl(null)).toBe(false);
    expect(isSafeNavigationUrl(42)).toBe(false);
  });

  it("rejects an https URL with a user name or a password", () => {
    expect(isSafeNavigationUrl("https://name@site.invalid/")).toBe(false);
    expect(isSafeNavigationUrl("https://a:b@site.invalid/")).toBe(false);
    expect(isSafeNavigationUrl("https://:b@site.invalid/")).toBe(false);
    expect(isSafeNavigationUrl("https://site.invalid/a@b:c")).toBe(true);
  });
});

describe("fetchFile", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function answer(body: string, status = 200, contentType = "text/plain") {
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response(status === 204 ? null : body, { status, headers: { "Content-Type": contentType } }),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("sends a GET with axios's default Accept header", async () => {
    const fetch = answer("{}");
    await fetchFile("https://gateway.invalid/ipfs/x");
    expect(fetch).toHaveBeenCalledWith("https://gateway.invalid/ipfs/x", {
      headers: { Accept: "application/json, text/plain, */*" },
    });
  });

  it("parses JSON whatever the content type, and keeps any other body as text", async () => {
    answer('{"name":"General Court"}', 200, "text/html");
    expect(await fetchFile("u")).toEqual({ status: 200, data: { name: "General Court" } });
    answer(" [1, 2] ");
    expect(await fetchFile("u")).toEqual({ status: 200, data: [1, 2] });
    answer("null");
    expect(await fetchFile("u")).toEqual({ status: 200, data: null });
    answer("<html>Welcome to the root!</html>", 200, "application/json");
    expect(await fetchFile("u")).toEqual({ status: 200, data: "<html>Welcome to the root!</html>" });
    answer("");
    expect(await fetchFile("u")).toEqual({ status: 200, data: "" });
  });

  it("decodes the body as XHR responseText does: byte-order mark, then Content-Type charset, then UTF-8", async () => {
    const text = '{"name":"Corte Española","summary":"ñ €"}';
    const policy = { name: "Corte Española", summary: "ñ €" };
    const utf16le = (s: string) =>
      new Uint8Array([...s].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8]));
    const utf16be = (s: string) => utf16le(s).map((_, i, b) => b[i ^ 1] as number);
    const utf8 = (s: string) => new TextEncoder().encode(s);
    const join = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((part) => [...part]));
    const bytes = (body: Uint8Array<ArrayBuffer>, contentType?: string) => {
      const headers: Record<string, string> = contentType === undefined ? {} : { "Content-Type": contentType };
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof globalThis.fetch>(async () => new Response(body, { headers })),
      );
      return fetchFile("u").then((file) => file.data);
    };
    const BOM_8 = new Uint8Array([0xef, 0xbb, 0xbf]);
    const BOM_16LE = new Uint8Array([0xff, 0xfe]);
    const BOM_16BE = new Uint8Array([0xfe, 0xff]);
    expect(await bytes(join(BOM_16LE, utf16le(text)), "application/json")).toEqual(policy);
    expect(await bytes(join(BOM_16BE, utf16be(text)), "application/json")).toEqual(policy);
    expect(await bytes(join(BOM_8, utf8(text)), "application/json")).toEqual(policy);
    expect(await bytes(join(BOM_16LE, utf16le(text)), "application/json; charset=utf-8")).toEqual(policy);
    expect(await bytes(join(BOM_16LE), "application/json")).toBe("");
    expect(await bytes(utf16le(text), "application/json; charset=utf-16le")).toEqual(policy);
    expect(await bytes(utf16le(text), 'application/json; charset="UTF-16"')).toEqual(policy);
    expect(await bytes(utf8(text), "application/json; charset=iso-8859-1")).toEqual({
      name: "Corte EspaÃ±ola",
      summary: "Ã± â‚¬",
    });
    expect(await bytes(utf8(text), "application/json; charset=foo")).toEqual(policy);
    expect(await bytes(utf8(text), "application/json; charset=")).toEqual(policy);
    expect(await bytes(utf8(text))).toEqual(policy);
    expect(await bytes(join(utf8('{"name":"a'), new Uint8Array([0xff]), utf8('b"}')), "application/json")).toEqual({
      name: "a\ufffdb",
    });
  });

  it("rejects with Network Error when the body download fails", async () => {
    const body = new ReadableStream({
      pull(controller) {
        controller.error(new TypeError("network error"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>(async () => new Response(body)),
    );
    await expect(fetchFile("u")).rejects.toThrow(new Error("Network Error"));
  });

  describe("per-file byte cap (T22#2)", () => {
    // 24 MiB: at least 10x the largest real file a case-file load fetched (2,097,849 bytes as a CAR).
    const CAP = 24 * 1024 * 1024;
    const MiB = new Uint8Array(1024 * 1024).fill(0x61);

    /** A lazy body of `total` bytes of "a" in 1 MiB chunks; counts what the reader pulled and whether it cancelled. */
    function lazyBody(total: number) {
      const seen = { pulled: 0, cancelled: false };
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (seen.pulled >= total) return controller.close();
          const chunk = MiB.subarray(0, Math.min(MiB.length, total - seen.pulled));
          seen.pulled += chunk.length;
          controller.enqueue(chunk);
        },
        cancel() {
          seen.cancelled = true;
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof globalThis.fetch>(async () => new Response(body)),
      );
      return seen;
    }

    it("stops reading a body past 24 MiB and rejects with the size error", async () => {
      const seen = lazyBody(CAP + 16 * MiB.length);
      await expect(fetchFile("u")).rejects.toThrow(new Error(`File larger than ${CAP} bytes`));
      expect(seen.cancelled).toBe(true);
      expect(seen.pulled).toBeLessThanOrEqual(CAP + 2 * MiB.length);
    });

    it("loads a body of exactly 24 MiB", async () => {
      lazyBody(CAP);
      const file = await fetchFile("u");
      expect(file.status).toBe(200);
      expect(file.data as string).toHaveLength(CAP);
    });
  });

  it("resolves any 2xx, so the caller can refuse what is not 200", async () => {
    answer("{}", 206);
    expect(await fetchFile("u")).toEqual({ status: 206, data: {} });
    answer("", 204);
    expect(await fetchFile("u")).toEqual({ status: 204, data: "" });
  });

  it("rejects with axios's texts", async () => {
    answer("not found", 404);
    await expect(fetchFile("u")).rejects.toThrow(new Error("Request failed with status code 404"));
    answer("", 500);
    await expect(fetchFile("u")).rejects.toThrow(new Error("Request failed with status code 500"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(fetchFile("u")).rejects.toThrow(new Error("Network Error"));
  });

  it("takes a signal that ends the request, or the download of its body, as a failed one", async () => {
    for (const plan of ["never", { chunks: [[0, utf8("{}")]], ends: false }] as const) {
      const { requests } = stubGateway(() => plan);
      const controller = new AbortController();
      const file = rejection(fetchFile("u", controller.signal));
      await new Promise((resolve) => setTimeout(resolve, 5));
      controller.abort();
      expect(await file).toEqual(new Error("Network Error"));
      expect(requests[0]?.init?.signal).toBe(controller.signal);
    }
  });
});
