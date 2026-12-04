// @vitest-environment node
import { describe, expect, it } from "vitest";
import { addresses, calldata, fixtureConfig, MULTICALL3, words } from "./testing/rpc-fixture.ts";
import { E18, gnosisAnswers, gnosisSpec } from "./testing/token-fixture.ts";
import {
  checkConvert,
  convertAvailable,
  convertChain,
  readTokens,
  showDepositButton,
  stakePressAction,
  stakeTokenId,
  type GnosisTokens,
} from "./tokens.ts";

const ACCOUNT = "0x00000000000000000000000000000000000a11ce";
const CHECKSUMMED = "0x00000000000000000000000000000000000A11cE";

/** A Gnosis read for the pure rules. */
const gnosis = (fields: Partial<GnosisTokens> & { xPNK?: bigint; stPNK?: bigint } = {}): GnosisTokens => {
  const { xPNK = 0n, stPNK = 0n, ...rest } = fields;
  return {
    chainId: 100,
    account: CHECKSUMMED,
    blockNumber: 1n,
    balances: { xPNK, stPNK },
    allowance: 0n,
    stakedTokens: 0n,
    lockedTokens: 0n,
    lockInsolventTransfers: true,
    convertAvailable: stPNK,
    ...rest,
  };
};

describe("readTokens: one block, errors as values (P21, C12, C16)", () => {
  it("reads xPNK, stPNK, the allowance to stPNK, the applied stake and locked tokens and the transfer lock flag on Gnosis in one aggregate at one block", async () => {
    const spec = gnosisSpec({ xPnk: 5n, stPnk: 3000n * E18, allowance: 2n, staked: 1200n * E18, locked: 2000n * E18 });
    const { config, calls } = fixtureConfig(gnosisAnswers(spec), { blockNumber: 0x2an });
    const result = await readTokens(config, 100, ACCOUNT);
    expect(result).toEqual({
      ok: true,
      read: {
        chainId: 100,
        account: CHECKSUMMED,
        blockNumber: 0x2an,
        balances: { xPNK: 5n, stPNK: 3000n * E18 },
        allowance: 2n,
        stakedTokens: 1200n * E18,
        lockedTokens: 2000n * E18,
        lockInsolventTransfers: true,
        convertAvailable: 1000n * E18,
      },
    });
    const ethCalls = calls.filter((call) => call.method === "eth_call");
    expect(ethCalls).toHaveLength(1);
    expect(ethCalls[0]?.to).toBe(MULTICALL3);
    expect(ethCalls[0]?.block).toBe("0x2a");
    expect(calls.filter((call) => call.method === "eth_blockNumber")).toHaveLength(1);
  });

  it("reads the PNK balance on Ethereum at one block", async () => {
    const { config, calls } = fixtureConfig(
      [{ chainId: 1, to: addresses[1].pinakion, data: calldata("balanceOf(address)", ACCOUNT), result: words(7n) }],
      { blockNumber: 0x30n },
    );
    expect(await readTokens(config, 1, ACCOUNT)).toEqual({
      ok: true,
      read: { chainId: 1, account: CHECKSUMMED, blockNumber: 0x30n, balances: { PNK: 7n } },
    });
    expect(calls.find((call) => call.method === "eth_call")?.block).toBe("0x30");
  });

  it("is read-failed, never a 0, when any call of the aggregate fails", async () => {
    const answers = gnosisAnswers(gnosisSpec({ xPnk: 5n })).filter((answer) => !answer.data.startsWith("0xdd62ed3e"));
    const { config } = fixtureConfig(answers);
    expect(await readTokens(config, 100, ACCOUNT)).toMatchObject({ ok: false, error: "read-failed" });
  });

  it("is read-failed when the request fails", async () => {
    const { config } = fixtureConfig(gnosisAnswers(gnosisSpec()), { failAggregate: () => true });
    expect(await readTokens(config, 100, ACCOUNT)).toMatchObject({ ok: false, error: "read-failed" });
    const { config: ethereum } = fixtureConfig([]);
    expect(await readTokens(ethereum, 1, ACCOUNT)).toMatchObject({ ok: false, error: "read-failed" });
  });

  it("refuses the zero address, a non-address and a non-number chain with no request", async () => {
    const { config, calls } = fixtureConfig([]);
    for (const [chainId, account] of [
      [100, "0x0000000000000000000000000000000000000000"],
      [100, "0x1234"],
      [100, undefined],
      ["100", ACCOUNT],
    ] as const)
      expect(await readTokens(config, chainId, account)).toEqual({ ok: false, error: "invalid-request" });
    expect(calls).toHaveLength(0);
  });

  it("is unsupported-chain on Sepolia, Chiado and any other chain", async () => {
    const { config, calls } = fixtureConfig([]);
    for (const chainId of [11155111, 10200, 5])
      expect(await readTokens(config, chainId, ACCOUNT)).toEqual({ ok: false, error: "unsupported-chain" });
    expect(calls).toHaveLength(0);
  });

  it("is not-configured when xPNK or the read RPC is missing", async () => {
    const { config } = fixtureConfig([]);
    const noXPnk = {
      ...config,
      contracts: { ...config.contracts, 100: { ...addresses[100], rawPinakion: undefined } },
    };
    expect(await readTokens(noXPnk, 100, ACCOUNT)).toMatchObject({ ok: false, error: "not-configured" });
    const noRpc = { ...config, rpcUrls: { 1: "http://rpc.invalid/1" } };
    expect(await readTokens(noRpc, 100, ACCOUNT)).toMatchObject({ ok: false, error: "not-configured" });
  });
});

describe("convertAvailable: what the transfer gate lets withdraw burn (xKlerosLiquid.sol:1766-1771)", () => {
  it("is the balance minus the larger of the applied stake and the locked tokens while the lock is on", () => {
    expect(convertAvailable(3000n, 1000n, 2000n, true)).toBe(1000n);
    expect(convertAvailable(3000n, 2500n, 2000n, true)).toBe(500n);
    expect(convertAvailable(3000n, 0n, 0n, true)).toBe(3000n);
  });
  it("is 0, never negative, when the stake or the locked tokens reach the balance", () => {
    expect(convertAvailable(3000n, 3000n, 0n, true)).toBe(0n);
    expect(convertAvailable(3000n, 0n, 4000n, true)).toBe(0n);
  });
  it("is the whole balance while the lock is off", () => {
    expect(convertAvailable(3000n, 2500n, 4000n, false)).toBe(3000n);
  });
});

describe("D-49 predicates", () => {
  it("shows the Deposit button for 1 wei of xPNK, and not for none", () => {
    expect(showDepositButton(gnosis({ xPNK: 1n }))).toBe(true);
    expect(showDepositButton(gnosis({ xPNK: 1n, stPNK: 5n * E18 }))).toBe(true);
    expect(showDepositButton(gnosis())).toBe(false);
  });
  it("opens the deposit window from Stake with xPNK and no stPNK, the no-PNK window with neither, else the form", () => {
    expect(stakePressAction(gnosis({ xPNK: 1n }))).toBe("deposit");
    expect(stakePressAction(gnosis())).toBe("no-pnk");
    expect(stakePressAction(gnosis({ stPNK: 1n }))).toBe("stake-form");
    expect(stakePressAction(gnosis({ stPNK: 1n, xPNK: 1n }))).toBe("stake-form");
  });
});

describe("checkConvert (P18)", () => {
  const read = gnosis({ stPNK: 10n * E18, convertAvailable: 4n * E18 });
  it("accepts an amount from 1 wei up to the available amount exactly", () => {
    expect(checkConvert(read, 1n)).toEqual({ ok: true });
    expect(checkConvert(read, 4n * E18)).toEqual({ ok: true });
  });
  it("refuses 0 and negative amounts", () => {
    expect(checkConvert(read, 0n)).toEqual({ ok: false, error: "not-positive" });
    expect(checkConvert(read, -1n)).toEqual({ ok: false, error: "not-positive" });
  });
  it("refuses 1 wei above the available amount", () => {
    expect(checkConvert(read, 4n * E18 + 1n)).toEqual({ ok: false, error: "above-available" });
  });
  it("is invalid-request, never ok, for an amount that is not a bigint or a read without an available amount", () => {
    const throwing = {
      get convertAvailable(): never {
        throw new Error("read");
      },
    };
    for (const [value, amount] of [
      [read, undefined],
      [read, 1],
      [read, "1"],
      [{ ...read, convertAvailable: undefined }, 1n],
      [throwing, 1n],
      [undefined, 1n],
    ] as const)
      expect(checkConvert(value as unknown as GnosisTokens, amount as unknown as bigint)).toEqual({
        ok: false,
        error: "invalid-request",
      });
  });
});

describe("chains and tokens", () => {
  it("reads and sends Convert on Gnosis for a Gnosis or an Ethereum route, and nowhere else (C16)", () => {
    expect(convertChain(100)).toBe(100);
    expect(convertChain(1)).toBe(100);
    for (const chainId of [10200, 11155111, 5, "1", undefined]) expect(convertChain(chainId)).toBe("unsupported-chain");
  });
  it("names the staked token by id: PNK on Ethereum and Sepolia, stPNK on Gnosis and Chiado (C15)", () => {
    expect([1, 11155111, 100, 10200].map((chainId) => stakeTokenId(chainId as 1))).toEqual([
      "PNK",
      "PNK",
      "stPNK",
      "stPNK",
    ]);
  });
});
