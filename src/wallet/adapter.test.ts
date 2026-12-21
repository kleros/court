import { getAddress, stringToHex, type Hex } from "viem";
import { getAccount, reconnect } from "wagmi/actions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAtlasSession, signInToAtlas } from "../core/atlas.ts";
import { ATLAS_CONFIG, scriptedAtlas } from "../core/testing/atlas-fixture.ts";
import { WrongAccountError } from "../core/staking-send.ts";
import { callWallet, createVoteSession } from "../core/vote.ts";
import { rejection } from "../core/testing/vote-fixture.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import {
  createConnectedTestWallet,
  createReturningTestWallet,
  OTHER_ACCOUNT,
  TEST_ACCOUNT,
  TEST_HASH,
  TEST_SIGNATURE,
} from "../test/wallet/testWallet.ts";
import { createCoreWallet, type SettledRequest } from "./adapter.ts";
import { walletConnection } from "./connection.ts";
import { networkSwitch } from "./switchChain.ts";

const TO = "0x00000000000000000000000000000000000c0de0";
const DATA: Hex = "0x12345678";
const SITE = { host: "court.invalid", origin: "https://court.invalid" };

/** A transaction from the test account on chain 1. */
const transaction = (overrides: { account?: Hex; chainId?: number } = {}) => ({
  account: TEST_ACCOUNT as Hex,
  chainId: 1,
  to: TO as Hex,
  data: DATA,
  ...overrides,
});

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the account core reads", () => {
  it("is the connected account, in EIP-55, and follows a change in the wallet on the same object", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    expect(core.account).toBe(TEST_ACCOUNT);
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    expect(core.account).toBe(getAddress(OTHER_ACCOUNT));
  });

  it("is empty after a disconnect, and an Atlas sign-in then answers no-account without asking the wallet", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    await wallet.disconnect();
    const asked = wallet.requests.length;
    expect(core.account).toBe("");
    const atlas = scriptedAtlas();
    const result = await signInToAtlas(createAtlasSession({ fetch: atlas.fetch }), ATLAS_CONFIG, core, SITE);
    expect(result).toEqual({ ok: false, error: "no-account" });
    expect(wallet.requests).toHaveLength(asked);
    expect(atlas.sent).toEqual([]);
  });
});

describe("the chain core reads before a send", () => {
  it("is the wallet's own chain at the call, also when the wallet moved without telling wagmi", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    wallet.setChainSilently(100);
    expect(wallet.config.state.connections.get(wallet.config.state.current ?? "")?.chainId).toBe(1);
    await expect(core.getChainId()).resolves.toBe(100);
  });

  it("is a rejection without a connected wallet, so core answers wallet-error rather than wrong-chain", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    await wallet.disconnect();
    await expect(core.getChainId()).rejects.toThrow("No wallet is connected.");
    expect(await callWallet(createVoteSession(), () => core.getChainId())).toMatchObject({
      ok: false,
      error: "wallet-error",
    });
  });
});

describe("a signature", () => {
  it("asks personal_sign for the request's account, not the one the wallet lists first, with its message, and returns the wallet's answer as it is", async () => {
    const wallet = await createConnectedTestWallet({ sign: () => "0xdead" });
    const core = createCoreWallet(wallet.config);
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    await expect(core.signMessage({ account: TEST_ACCOUNT, message: "Sign in" })).resolves.toBe("0xdead");
    expect(wallet.requests.filter((request) => request.method === "personal_sign")).toEqual([
      { method: "personal_sign", params: [stringToHex("Sign in"), TEST_ACCOUNT] },
    ]);
  });

  it("declined in the wallet reaches core as rejected", async () => {
    const wallet = await createConnectedTestWallet({
      sign: () => {
        throw rejection();
      },
    });
    const core = createCoreWallet(wallet.config);
    const answer = await callWallet(createVoteSession(), () =>
      core.signMessage({ account: TEST_ACCOUNT, message: "Sign in" }),
    );
    expect(answer).toMatchObject({ ok: false, error: "rejected" });
  });
});

describe("a transaction", () => {
  it("goes out from the request's account on the request's chain and returns the wallet's hash", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    await expect(core.sendTransaction({ ...transaction(), value: 5n })).resolves.toBe(TEST_HASH);
    expect(wallet.requests.filter((request) => request.method === "eth_sendTransaction")).toEqual([
      {
        method: "eth_sendTransaction",
        params: [expect.objectContaining({ from: TEST_ACCOUNT, to: TO, data: DATA, value: "0x5" })],
      },
    ]);
  });

  it("for one chain, while the wallet is on another without having told wagmi, is refused by viem's chain check and never reaches the wallet", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    wallet.setChainSilently(100);
    await expect(core.sendTransaction(transaction({ chainId: 1 }))).rejects.toMatchObject({
      cause: { name: "ChainMismatchError" },
    });
    expect(wallet.count("eth_sendTransaction")).toBe(0);
  });

  it("for an account the wallet no longer shows is refused before any wallet request, also while the wallet still lists it", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    wallet.changeAccount([OTHER_ACCOUNT, TEST_ACCOUNT]);
    const asked = wallet.requests.length;
    const refusal = core.sendTransaction(transaction());
    await expect(refusal).rejects.toThrow("The wallet does not show the account this transaction is for.");
    await expect(refusal).rejects.toBeInstanceOf(WrongAccountError);
    expect(wallet.requests).toHaveLength(asked);
  });

  it("with no wallet connected is refused before any wallet request", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    await wallet.disconnect();
    const asked = wallet.requests.length;
    await expect(core.sendTransaction(transaction())).rejects.toThrow();
    expect(wallet.requests).toHaveLength(asked);
  });

  it("refused by the wallet layer reaches core as wallet-error, declined in the wallet as rejected", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    const session = createVoteSession();
    expect(
      await callWallet(session, () => core.sendTransaction(transaction({ account: OTHER_ACCOUNT as Hex }))),
    ).toMatchObject({ ok: false, error: "wallet-error" });
    wallet.holdNext("eth_sendTransaction").reject(rejection());
    expect(await callWallet(session, () => core.sendTransaction(transaction()))).toMatchObject({
      ok: false,
      error: "rejected",
    });
  });
});

describe("the requests waiting in the wallet", () => {
  it("hold a transaction under the request's chain and account, in any letter case, until the wallet answers; the answer is reported once", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    const settled: SettledRequest[] = [];
    core.onSettled((request) => settled.push(request));
    // The wallet is on 100 without having told wagmi, whose connection still shows 1.
    wallet.setChainSilently(100);
    const held = wallet.holdNext("eth_sendTransaction");
    const sent = core.sendTransaction(transaction({ account: TEST_ACCOUNT.toLowerCase() as Hex, chainId: 100 }));
    expect(core.hasOpenRequest(100, TEST_ACCOUNT)).toBe(true);
    expect(core.hasOpenRequest(100, TEST_ACCOUNT.toUpperCase().replace("0X", "0x"))).toBe(true);
    expect(core.hasOpenRequest(1, TEST_ACCOUNT)).toBe(false);
    expect(core.hasOpenRequest(100, OTHER_ACCOUNT)).toBe(false);
    expect(core.openRequests()).toEqual([
      { id: 1, kind: "transaction", chainId: 100, account: TEST_ACCOUNT.toLowerCase() },
    ]);
    held.release();
    await expect(sent).resolves.toBe(TEST_HASH);
    expect(core.hasOpenRequest(100, TEST_ACCOUNT)).toBe(false);
    expect(settled).toEqual([
      { id: 1, kind: "transaction", chainId: 100, account: TEST_ACCOUNT.toLowerCase(), ok: true, value: TEST_HASH },
    ]);
  });

  it("report a declined request with the wallet's error, and core gets that same error", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    const settled: SettledRequest[] = [];
    core.onSettled((request) => settled.push(request));
    wallet.holdNext("eth_sendTransaction").reject(rejection());
    const error: unknown = await core.sendTransaction(transaction()).catch((caught: unknown) => caught);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ kind: "transaction", ok: false });
    expect(settled[0]?.ok === false && settled[0].error).toBe(error);
    expect(core.openRequests()).toEqual([]);
  });

  it("hold a signature on the chain the connection is on when it is asked, after a change in the wallet too", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    wallet.changeChain(100);
    const held = wallet.holdNext("personal_sign");
    const signed = core.signMessage({ account: TEST_ACCOUNT, message: "Sign in" });
    expect(core.openRequests()).toEqual([{ id: 1, kind: "signature", chainId: 100, account: TEST_ACCOUNT }]);
    held.release();
    await expect(signed).resolves.toBe(TEST_SIGNATURE);
    expect(core.openRequests()).toEqual([]);
  });

  it("hold a signature on the connection's chain as the wallet reported it, one the app cannot use too, which connectionChainId gives", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    wallet.changeChain(0);
    expect(core.connectionChainId()).toBe(0);
    const held = wallet.holdNext("personal_sign");
    const signed = core.signMessage({ account: TEST_ACCOUNT, message: "Sign in" });
    expect(core.openRequests()).toEqual([{ id: 1, kind: "signature", chainId: 0, account: TEST_ACCOUNT }]);
    held.release();
    await expect(signed).resolves.toBe(TEST_SIGNATURE);
    await wallet.disconnect();
    expect(core.connectionChainId()).toBeUndefined();
  });

  it("do not include a refused transaction or a chain read", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    const changes = vi.fn();
    core.subscribe(changes);
    await core.sendTransaction(transaction({ account: OTHER_ACCOUNT as Hex })).catch(() => undefined);
    await core.getChainId();
    expect(changes).not.toHaveBeenCalled();
    expect(core.openRequests()).toEqual([]);
  });

  it("keep the same list between changes and tell subscribers of each change", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    const changes = vi.fn();
    const unsubscribe = core.subscribe(changes);
    const before = core.openRequests();
    expect(core.openRequests()).toBe(before);
    const held = wallet.holdNext("eth_sendTransaction");
    const sent = core.sendTransaction(transaction());
    const during = core.openRequests();
    expect(during).not.toBe(before);
    expect(core.openRequests()).toBe(during);
    held.release();
    await sent;
    expect(changes).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("are unchanged by a listener that throws, and so is core's answer", async () => {
    const wallet = await createConnectedTestWallet();
    const core = createCoreWallet(wallet.config);
    core.subscribe(() => {
      throw new Error("listener failed");
    });
    core.onSettled(() => {
      throw new Error("listener failed");
    });
    const held = wallet.holdNext("eth_sendTransaction");
    const answer = callWallet(createVoteSession(), () => core.sendTransaction(transaction()));
    await vi.waitFor(() => {
      expect(core.hasOpenRequest(1, TEST_ACCOUNT)).toBe(true);
    });
    held.release();
    expect(await answer).toEqual({ ok: true, value: TEST_HASH });
    expect(core.openRequests()).toEqual([]);
  });
});

describe("a returning wallet while wagmi reconnects", () => {
  let returning: Awaited<ReturnType<typeof createReturningTestWallet>> | undefined;
  let reconnecting: Promise<unknown> | undefined;

  afterEach(async () => {
    // wagmi starts no other reconnect until this one has finished.
    returning?.authorizeRemembered();
    returning?.endProbe();
    await reconnecting;
    returning = undefined;
    reconnecting = undefined;
  });

  async function restoredWhileProbing() {
    returning = await createReturningTestWallet();
    const wallet = returning;
    const core = createCoreWallet(wallet.config);
    reconnecting = reconnect(wallet.config);
    expect(core.account).toBe("");
    wallet.authorizeRemembered();
    await vi.waitFor(() => {
      expect(core.account).toBe(TEST_ACCOUNT);
    });
    expect(wallet.config.state.status).toBe("reconnecting");
    return { wallet, core };
  }

  it("is judged by one rule over each wagmi account read: the connection read back from storage is no wallet, the restored one is", async () => {
    returning = await createReturningTestWallet();
    const { config } = returning;
    reconnecting = reconnect(config);
    const stored = getAccount(config);
    expect(stored).toMatchObject({ status: "reconnecting", address: TEST_ACCOUNT });
    returning.authorizeRemembered();
    await vi.waitFor(() => {
      expect(walletConnection(getAccount(config))?.address).toBe(TEST_ACCOUNT);
    });
    expect(walletConnection(stored)).toBeUndefined();
  });

  it("reads as connected once its connection is restored, while wagmi still checks the other installed wallet", async () => {
    const { core } = await restoredWhileProbing();
    await expect(core.getChainId()).resolves.toBe(100);
  });

  it("sends a transaction made then through the restored wallet", async () => {
    const { wallet, core } = await restoredWhileProbing();
    await expect(core.sendTransaction(transaction({ chainId: 100 }))).resolves.toBe(TEST_HASH);
    expect(wallet.count("eth_sendTransaction")).toBe(1);
  });

  it("asks the restored wallet for a network switch made then", async () => {
    const { wallet, core } = await restoredWhileProbing();
    await expect(networkSwitch(wallet.config).switchTo(1)).resolves.toEqual({ ok: true });
    await expect(wallet.remembered.getChainId()).resolves.toBe(1);
    await expect(core.getChainId()).resolves.toBe(1);
  });
});
