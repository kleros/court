// @vitest-environment node
import type { Address } from "viem";
import { describe, expect, it } from "vitest";
import { courtChainIds } from "./chains.ts";
import type { CourtConfig } from "./config.ts";
import { evidenceDisplay } from "./evidence-display.ts";
import { DEFAULT_IPFS_GATEWAY } from "./ipfs.ts";

const config: CourtConfig = {
  // Sepolia has no setting: which displays are shown and reviewed does not depend on a chain's RPC.
  rpcUrls: {
    1: "https://rpc-1.invalid/v2/a?b=c&d=e",
    100: "https://rpc-100.invalid",
    10200: "",
  },
  contracts: Object.fromEntries(
    courtChainIds.map((chainId) => [chainId, { klerosLiquid: "0x9c1da9a04925bdfdedf0f6421bc7eea8305f9002" }]),
  ),
  ipfsGateway: DEFAULT_IPFS_GATEWAY,
};

/** Curate's page, which is listed, and one of the lists that uses it on Gnosis. */
const CID = "QmNhJXtMrxeJu4fpchPruGrL93bm2M4VmDZ8pj4x6FqnHJ";
const PAGE = `/ipfs/${CID}/index.html`;
const ADDRESS_TAGS = "0x66260C69d03837016d88c9877e61e08Ef74C59F2";

/** The old token list on Mainnet and the page that replaces what its case files name. */
const TOKEN_LIST = "0xEbcf3bcA271B26ae4B162Ba560e243055Af0E679";
const TOKEN_PAGE = "/ipfs/QmYs17mAJTaQwYeXNTb6n4idoQXmRcAjREeUdjJShNSeKh/index.html";

const OTHER_CONTRACT = "0x00000000000000000000000000000000000Ab1e0";
const OTHER_CID = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";

type Dispute = Parameters<typeof evidenceDisplay>[1];

const show = (file: object, dispute: Partial<Dispute> = {}, settings = config) =>
  evidenceDisplay(settings, { chainId: 100, disputeId: 7n, arbitrated: ADDRESS_TAGS, ...dispute }, file);
const showAddress = (uri: unknown, dispute?: Partial<Dispute>) => show({ evidenceDisplayInterfaceURI: uri }, dispute);

function framedPage(display: ReturnType<typeof evidenceDisplay>): string {
  if (display?.kind !== "frame") throw new Error("The display is not framed.");
  return display.src.slice(0, display.src.lastIndexOf("?"));
}

describe("where a display is shown", () => {
  for (const [form, uri] of [
    ["ipfs://", `ipfs://${CID}/index.html`],
    ["a bare CID", `${CID}/index.html`],
    ["spaces around it", ` ${PAGE} `],
  ] as const)
    it(`in a frame on the file server for a content address: ${form}`, () => {
      expect(framedPage(showAddress(uri))).toBe(`${DEFAULT_IPFS_GATEWAY}${PAGE}`);
    });

  for (const [form, uri] of [
    ["a dot segment", `/ipfs/${CID}/../${OTHER_CID}/index.html`],
    ["an encoded dot segment", `/ipfs/${CID}/%2e%2E/${OTHER_CID}/index.html`],
    ["a dot segment behind an encoded slash", `/ipfs/${CID}/a%2f..%2f..%2f${OTHER_CID}/index.html`],
    ["a path without a CID", "/ipfs/index.html"],
    ["plain http", "http://app.example/display"],
    ["a script address", "javascript:alert(1)"],
    ["a data address", "data:text/html,<p>1</p>"],
    ["an address without a scheme", "//app.example/display"],
    // A link with this address would lead to a page of the court.
    ["https without its slashes", "https:app.example/display"],
    ["a web address that does not parse", "https://"],
    ["blank text", " "],
    ["empty text", ""],
    ["null", null],
    ["no address", undefined],
  ] as const)
    it(`nowhere for ${form}`, () => {
      expect(showAddress(uri)).toBeUndefined();
    });

  for (const [form, url] of [
    ["another website, in its own spelling", "https://App.Example/embed/claims?a=b#c"],
    ["the court's own site", "https://court.kleros.io/1/cases/7"],
    ["the file server, written as a web address", `${DEFAULT_IPFS_GATEWAY}${PAGE}`],
  ] as const)
    it(`elsewhere, with the case file's address and no parameters, for ${form}`, () => {
      expect(showAddress(url)).toEqual({ kind: "elsewhere", url });
      expect(showAddress(` ${url} `)).toEqual({ kind: "elsewhere", url });
    });
});

describe("the parameters of a framed display", () => {
  const withSepolia = { ...config, rpcUrls: { ...config.rpcUrls, 11155111: "https://rpc-11155111.invalid" } };
  const query = (file: object) => {
    const display = show({ evidenceDisplayInterfaceURI: PAGE, ...file }, {}, withSepolia);
    if (display?.kind !== "frame") throw new Error("The display is not framed.");
    expect(display.src.startsWith(`${DEFAULT_IPFS_GATEWAY}${PAGE}?`)).toBe(true);
    return display.src.slice(`${DEFAULT_IPFS_GATEWAY}${PAGE}?`.length);
  };

  // Written out in full, because the pages decode the text by hand and depend on its order and on every escape.
  const AS_JSON =
    "%7B%22disputeID%22%3A%227%22%2C%22chainID%22%3A100%2C%22arbitratorContractAddress%22%3A%220x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002%22%2C%22arbitratorJsonRpcUrl%22%3A%22https%3A%2F%2Frpc-100.invalid%22%2C%22arbitratorChainID%22%3A100%2C%22arbitrableContractAddress%22%3A%220x66260C69d03837016d88c9877e61e08Ef74C59F2%22%2C%22arbitrableChainID%22%3A100%2C%22arbitrableJsonRpcUrl%22%3A%22https%3A%2F%2Frpc-100.invalid%22%7D";
  const AS_SEARCH =
    "disputeID=7&chainID=100&arbitratorContractAddress=0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002&arbitratorJsonRpcUrl=https%3A%2F%2Frpc-100.invalid&arbitratorChainID=100&arbitrableContractAddress=0x66260C69d03837016d88c9877e61e08Ef74C59F2&arbitrableChainID=100&arbitrableJsonRpcUrl=https%3A%2F%2Frpc-100.invalid";

  it('are encoded JSON when the file has no _v, or "0"', () => {
    expect(query({})).toBe(AS_JSON);
    expect(query({ _v: "0" })).toBe(AS_JSON);
  });

  for (const _v of [0, null, "", "1.0.0"])
    it(`are search parameters for any other _v: ${JSON.stringify(_v)}`, () => {
      expect(query({ _v })).toBe(AS_SEARCH);
    });

  for (const [ids, file, arbitrator, arbitrable] of [
    ["null", { arbitratorChainID: null, arbitrableChainID: null }, "100", "100"],
    ["a number", { arbitratorChainID: 1 }, "1", "1"],
    ["a text", { arbitratorChainID: "1" }, '"1"', '"1"'],
    ["one of each", { arbitratorChainID: "100", arbitrableChainID: 1 }, '"100"', "1"],
    ["only the second", { arbitrableChainID: "1" }, "100", '"1"'],
  ] as const)
    it(`name the file's chains as it writes them, else the dispute's, with our RPC for each: ${ids}`, () => {
      const rpc = (id: string) =>
        id.includes("100") ? "https://rpc-100.invalid" : "https://rpc-1.invalid/v2/a?b=c&d=e";
      expect(decodeURIComponent(query(file))).toBe(
        `{"disputeID":"7","chainID":100,"arbitratorContractAddress":"0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002",` +
          `"arbitratorJsonRpcUrl":"${rpc(arbitrator)}","arbitratorChainID":${arbitrator},` +
          `"arbitrableContractAddress":"${ADDRESS_TAGS}",` +
          `"arbitrableChainID":${arbitrable},"arbitrableJsonRpcUrl":"${rpc(arbitrable)}"}`,
      );
    });

  it("hold no RPC for a chain without one: null in JSON, nothing in search parameters", () => {
    // 421614 has no setting, 10200 an empty one; neither gets Sepolia's.
    const file = { arbitratorChainID: "10200", arbitrableChainID: "421614" };
    expect(JSON.parse(decodeURIComponent(query(file)))).toMatchObject({
      arbitratorJsonRpcUrl: null,
      arbitrableJsonRpcUrl: null,
    });
    const search = new URLSearchParams(query({ ...file, _v: "1.0.0" }));
    expect(search.get("arbitratorJsonRpcUrl")).toBe("");
    expect(search.get("arbitrableJsonRpcUrl")).toBe("");
  });
});

describe("a reviewed display", () => {
  const reviewed = (file: object, dispute?: Partial<Dispute>) => {
    const display = show({ evidenceDisplayInterfaceURI: PAGE, ...file }, dispute);
    return display?.kind === "frame" ? display.reviewed : undefined;
  };

  it("is a listed page, for any contract on any chain, whatever chains the case file names", () => {
    for (const chainId of courtChainIds)
      for (const arbitrated of [ADDRESS_TAGS, OTHER_CONTRACT] as const)
        for (const file of [
          {},
          { evidenceDisplayInterfaceURI: `ipfs://${CID}/index.html` },
          { arbitratorChainID: 1, arbitrableChainID: "137" },
        ])
          expect(reviewed(file, { chainId, arbitrated })).toBe(true);
  });

  for (const [form, uri] of [
    ["another file of the same CID", `/ipfs/${CID}/other.html`],
    ["the directory itself", `/ipfs/${CID}`],
    ["the directory with a slash", `/ipfs/${CID}/`],
    ["an encoded letter in the file's name", `/ipfs/${CID}/%69ndex.html`],
    ["another letter case in the file's name", `/ipfs/${CID}/Index.html`],
    ["a query of its own", `${PAGE}?a=b`],
    ["a fragment of its own", `${PAGE}#a`],
    ["a longer path", `${PAGE}/a`],
    ["another CID", `/ipfs/${OTHER_CID}/index.html`],
    ["another letter case in the CID", PAGE.replace("QmNhJX", "QmNHJX")],
  ] as const)
    it(`is not a page that differs from the listed one: ${form}`, () => {
      expect(reviewed({ evidenceDisplayInterfaceURI: uri })).toBe(false);
    });
});

describe("the old token list", () => {
  it("gets its replacement page on every chain and in every letter case, whatever its file names", () => {
    for (const chainId of courtChainIds)
      for (const arbitrated of [TOKEN_LIST, TOKEN_LIST.toLowerCase() as Address] as const)
        for (const uri of [PAGE, "https://tokens.example/", "http://tokens.example/"])
          expect(framedPage(showAddress(uri, { chainId, arbitrated }))).toBe(`${DEFAULT_IPFS_GATEWAY}${TOKEN_PAGE}`);
  });

  it("has a reviewed display on every chain", () => {
    for (const chainId of courtChainIds)
      expect(showAddress("https://tokens.example/", { chainId, arbitrated: TOKEN_LIST })).toMatchObject({
        reviewed: true,
      });
  });

  it("has no display when its file names none", () => {
    expect(show({}, { chainId: 1, arbitrated: TOKEN_LIST })).toBeUndefined();
  });

  it("is the only contract whose page is replaced", () => {
    for (const chainId of [1, 100] as const)
      for (const arbitrated of [ADDRESS_TAGS, OTHER_CONTRACT] as const)
        expect(framedPage(showAddress(PAGE, { chainId, arbitrated }))).toBe(`${DEFAULT_IPFS_GATEWAY}${PAGE}`);
  });
});
