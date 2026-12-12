import { describe, expect, it } from "vitest";
import { coreWalletDouble, heldAnswer } from "../test/wallet/coreWalletDouble.ts";
import { observeSend, type SendEvent } from "./sendObserver.ts";

const A = "0x00000000000000000000000000000000000A11cE";
const B = "0x0000000000000000000000000000000000000B0b";
const HASH = `0x${"ab".repeat(32)}` as const;
const OTHER_HASH = `0x${"cd".repeat(32)}` as const;
const TO = "0x1000000000000000000000000000000000000001";
const request = (account: `0x${string}`) => ({ account, chainId: 1, to: TO, data: "0x" }) as const;

/** An observer over `wallet` with the events it reports. */
function observed(wallet: Parameters<typeof observeSend>[0]) {
  const observer = observeSend(wallet);
  const events: SendEvent[] = [];
  observer.subscribe((event) => events.push(event));
  return { observer, events };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("observeSend: one press's wallet and the events of its own requests", () => {
  it("reads the account live from the adapter, so a switch shows at the next read (a copy made once would not)", () => {
    const double = coreWalletDouble(A);
    const { observer } = observed(double.wallet);
    expect(observer.wallet.account).toBe(A);
    double.switchAccount(B);
    expect(observer.wallet.account).toBe(B);
  });

  it("reports opened when the adapter marks its transaction, then the validated hash", async () => {
    const answer = heldAnswer();
    const double = coreWalletDouble(A, { send: () => answer.promise });
    const { observer, events } = observed(double.wallet);
    const sent = observer.wallet.sendTransaction(request(A));
    expect(events).toEqual([{ kind: "opened" }]);
    expect(double.wallet.hasOpenRequest(1, A)).toBe(true);
    answer.resolve(HASH);
    expect(await sent).toBe(HASH);
    await settle();
    expect(events).toEqual([{ kind: "opened" }, { kind: "answered", hash: HASH }]);
  });

  it("reports an answer that is not a transaction hash without a hash", async () => {
    const double = coreWalletDouble(A, { send: async () => "a-wallet-id" });
    const { observer, events } = observed(double.wallet);
    await observer.wallet.sendTransaction(request(A));
    await settle();
    expect(events).toEqual([{ kind: "opened" }, { kind: "answered" }]);
  });

  it("reports a request held past core's wait to its own press only, and nothing of another press or signature", async () => {
    const held = heldAnswer();
    const answers = [held.promise, Promise.resolve(OTHER_HASH)];
    const double = coreWalletDouble(A, {
      send: () => answers.shift() ?? Promise.reject(new Error("unexpected")),
      sign: async () => "0xsigned",
    });
    const first = observed(double.wallet);
    const second = observed(double.wallet);
    void first.observer.wallet.sendTransaction(request(A));
    await second.observer.wallet.sendTransaction(request(A));
    await double.wallet.signMessage({ account: A, message: "elsewhere" });
    await settle();
    expect(first.events).toEqual([{ kind: "opened" }]);
    expect(second.events).toEqual([{ kind: "opened" }, { kind: "answered", hash: OTHER_HASH }]);
    held.resolve(HASH);
    await settle();
    expect(first.events).toEqual([{ kind: "opened" }, { kind: "answered", hash: HASH }]);
    expect(second.events).toHaveLength(2);
  });

  it("reports a signature it forwarded as returned, with no value in the event", async () => {
    const signature = `0x${"11".repeat(65)}`;
    const double = coreWalletDouble(A, { sign: async () => signature });
    const { observer, events } = observed(double.wallet);
    expect(await observer.wallet.signMessage({ account: A, message: "commit" })).toBe(signature);
    await settle();
    expect(events).toEqual([{ kind: "signature-returned" }]);
    expect(JSON.stringify(events)).not.toContain("11".repeat(65));
  });

  it("opens nothing for a transaction the adapter refuses before marking it (another account)", async () => {
    const double = coreWalletDouble(A, { send: async () => HASH });
    const { observer, events } = observed(double.wallet);
    await expect(observer.wallet.sendTransaction(request(B))).rejects.toThrow();
    await settle();
    expect(events).toEqual([]);
    expect(double.wallet.hasOpenRequest(1, B)).toBe(false);
  });

  it("forwards the chain read unmarked and reports nothing for it", async () => {
    const never = heldAnswer();
    const double = coreWalletDouble(A, { chainId: () => never.promise });
    const { observer, events } = observed(double.wallet);
    void observer.wallet.getChainId();
    await settle();
    expect(double.wallet.hasOpenRequest(1, A)).toBe(false);
    expect(events).toEqual([]);
  });
});
