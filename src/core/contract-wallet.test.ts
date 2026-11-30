// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isContractWallet, showSameBrowserLine } from "./contract-wallet.ts";
import { Period } from "./dispute.ts";
import { fixtureConfig } from "./testing/rpc-fixture.ts";

const account = "0x00000000000000000000000000000000000a11ce";

function withCode(code: unknown | Error) {
  return fixtureConfig([], {
    handle: ({ method }) => {
      if (method !== "eth_getCode") return undefined;
      if (code instanceof Error) throw code;
      return code;
    },
  });
}

describe("isContractWallet (D-20, as today's banner)", () => {
  it("is true for an account with code on the court's read RPC", async () => {
    const { config, calls } = withCode("0x6080604052");
    expect(await isContractWallet(config, 100, account)).toBe(true);
    expect(calls).toEqual([{ chainId: 100, method: "eth_getCode" }]);
  });

  it("is false for no code and for an EIP-7702 delegated account (0xef0100...)", async () => {
    expect(await isContractWallet(withCode("0x").config, 1, account)).toBe(false);
    expect(await isContractWallet(withCode(`0xef0100${"ab".repeat(20)}`).config, 1, account)).toBe(false);
    expect(await isContractWallet(withCode(`0xEF0100${"AB".repeat(20)}`).config, 1, account)).toBe(false);
  });

  it("is false when the read fails, answers something that is not code, or the account is not an address", async () => {
    expect(await isContractWallet(withCode(new Error("down")).config, 1, account)).toBe(false);
    expect(await isContractWallet(withCode(null).config, 1, account)).toBe(false);
    expect(await isContractWallet(withCode("0x123").config, 1, account)).toBe(false);
    expect(await isContractWallet(withCode("0x60").config, 1, "0x1234")).toBe(false);
    expect(await isContractWallet(withCode("0x60").config, 10200, account)).toBe(false);
  });
});

describe("showSameBrowserLine (D-20)", () => {
  it("shows for a contract wallet in a hidden-votes court during the commit period only", () => {
    expect(showSameBrowserLine({ contractWallet: true, hiddenVotes: true, period: Period.commit })).toBe(true);
    expect(showSameBrowserLine({ contractWallet: false, hiddenVotes: true, period: Period.commit })).toBe(false);
    expect(showSameBrowserLine({ contractWallet: true, hiddenVotes: false, period: Period.commit })).toBe(false);
    expect(showSameBrowserLine({ contractWallet: true, hiddenVotes: true, period: Period.vote })).toBe(false);
  });
});
