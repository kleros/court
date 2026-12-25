// @vitest-environment node
import { sha256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { REVIEWED_SCRIPTS, reviewedScript } from "./dynamic-script-manifest.ts";
import { isContentAddressed, toIpfsPath } from "./ipfs.ts";

// Digests and paths below are written out from copies of the files checked against their CIDs, not taken from the
// module under test.

const DR_DEFAULT = "QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj";
const DR_DEFAULT_SHA256 = "0x8efafea3fa9bd1261cf1b5b7588156f7176f396a5310787d9665517fec8346fd";
const LINGUO_GNOSIS = "QmPAHCRtSU844fdjNoEws8AgTpzzwsYwMF2wydtpvXAcoZ/linguo-script.js";
const WITH_SLASH = "QmRnwMuc7kGipQkjzPY9jhcttRhebPRYwEvBVGTjmkMwe9/";
const POH_GOVERNOR = "QmdpXXmNxmdmLqZCabRUC9bZ65c2BN54EuUTRi5SdtiHQ4";
const OVERRIDE_1621 = "Qmf1k727vP7qZv21MDB8vwL6tfVEKPCUQAiw8CTfHStkjf";

const pathOf = (chainId: CourtChainId, uri: unknown, disputeId = 7n) => reviewedScript(chainId, disputeId, uri)?.path;

describe("the reviewed list", () => {
  it("is exactly the reviewed (chain, path, digest) rows", () => {
    const rows = REVIEWED_SCRIPTS.flatMap(({ path, sha256, chains }) =>
      chains.map((chain) => `${chain}:${path}:${sha256}`),
    );
    // Computed independently from the reviewed list and each file's bytes, checked against its CID.
    expect(sha256(toBytes(rows.sort().join("\n")))).toBe(
      "0xd2ed6ffb17216adfb58447b15270fdc48e2d120619c2ad10f1be986d2e6b8c0b",
    );
  });

  it("has one row per file, each with a path a link can match, a digest a file can have and court chains", () => {
    expect(REVIEWED_SCRIPTS).toHaveLength(31);
    expect(REVIEWED_SCRIPTS.flatMap((script) => script.chains)).toHaveLength(43);
    expect(new Set(REVIEWED_SCRIPTS.map((script) => script.path)).size).toBe(31);
    for (const { path, sha256, chains } of REVIEWED_SCRIPTS) {
      expect(toIpfsPath(path)).toBe(path);
      expect(isContentAddressed(path)).toBe(true);
      expect(sha256).toMatch(/^0x[0-9a-f]{64}$/);
      expect(chains.length).toBeGreaterThan(0);
      expect(chains.every(isCourtChainId)).toBe(true);
    }
  });
});

describe("reviewedScript", () => {
  it("finds a link in every spelling of its path, with the row's digest", () => {
    for (const uri of [`/ipfs/${DR_DEFAULT}`, `ipfs://${DR_DEFAULT}`, DR_DEFAULT, `  /ipfs/${DR_DEFAULT} `])
      expect(reviewedScript(1, 7n, uri)).toMatchObject({ path: DR_DEFAULT, sha256: DR_DEFAULT_SHA256 });
    expect(pathOf(100, `/ipfs/${WITH_SLASH}`)).toBe(WITH_SLASH);
  });

  it("finds nothing for another chain, another spelling of the path or a value that is not a link", () => {
    expect(pathOf(100, `/ipfs/${LINGUO_GNOSIS}`)).toBe(LINGUO_GNOSIS);
    expect(pathOf(1, `/ipfs/${LINGUO_GNOSIS}`)).toBeUndefined();
    for (const path of [
      DR_DEFAULT.toLowerCase(),
      `${DR_DEFAULT}/`,
      `${DR_DEFAULT}?x`,
      `${DR_DEFAULT}#x`,
      `${DR_DEFAULT}/?`,
      WITH_SLASH.slice(0, -1),
      LINGUO_GNOSIS.toUpperCase(),
    ])
      expect(pathOf(100, `/ipfs/${path}`)).toBeUndefined();
    for (const value of [undefined, null, 5, true, [DR_DEFAULT], { path: DR_DEFAULT }, "", "__proto__", "constructor"])
      expect(reviewedScript(1, 7n, value)).toBeUndefined();
  });

  it("gives Mainnet dispute 1621 its replacement, only when its own link is listed", () => {
    expect(reviewedScript(1, 1621n, `/ipfs/${POH_GOVERNOR}`)).toMatchObject({
      path: OVERRIDE_1621,
      sha256: "0x7685e20154ed18efd228475fac1c53757fdff237a5672fd8cd7cbb50d1a1aa1c",
    });
    expect(pathOf(1, `/ipfs/${LINGUO_GNOSIS}`, 1621n)).toBeUndefined();
    expect(pathOf(100, `/ipfs/${POH_GOVERNOR}`, 1621n)).toBe(POH_GOVERNOR);
    expect(pathOf(1, `/ipfs/${POH_GOVERNOR}`, 1620n)).toBe(POH_GOVERNOR);
  });
});
