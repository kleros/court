import type { CoreWallet, OpenRequest, SettledRequest } from "../../wallet/index.ts";

// Test support only: core's wallet as the adapter gives it (src/wallet/adapter.ts), with answers the test sets. It
// marks a signature or transaction request from the call until its answer settles, refuses a transaction for an
// account it does not show before marking it, never marks the chain read, and reads `account` live.

type Request<K extends "signMessage" | "sendTransaction"> = Parameters<CoreWallet[K]>[0];

export interface CoreWalletAnswers {
  readonly chainId?: () => Promise<unknown>;
  readonly sign?: (request: Request<"signMessage">) => Promise<unknown>;
  readonly send?: (request: Request<"sendTransaction">) => Promise<unknown>;
}

/** A wallet showing `account` on `chainId`; every request it gets is logged by method. */
export function coreWalletDouble(account: string, answers: CoreWalletAnswers = {}, chainId = 1) {
  let shown = account;
  let open: readonly OpenRequest[] = [];
  let nextId = 1;
  const changed = new Set<() => void>();
  const settledListeners = new Set<(settled: SettledRequest) => void>();
  const log: string[] = [];

  function marked<T>(
    kind: OpenRequest["kind"],
    requestChain: number,
    from: string,
    call: () => Promise<T>,
  ): Promise<T> {
    const entry: OpenRequest = { id: nextId++, kind, chainId: requestChain, account: from };
    open = [...open, entry];
    for (const listener of changed) listener();
    const answer = call();
    const settle = (result: { ok: true; value: unknown } | { ok: false; error: unknown }) => {
      open = open.filter((candidate) => candidate !== entry);
      for (const listener of changed) listener();
      for (const listener of settledListeners) listener({ ...entry, ...result });
    };
    answer.then(
      (value) => settle({ ok: true, value }),
      (error: unknown) => settle({ ok: false, error }),
    );
    return answer;
  }

  const wallet: CoreWallet = {
    get account() {
      return shown;
    },
    getChainId() {
      log.push("getChainId");
      return answers.chainId?.() ?? Promise.resolve(chainId);
    },
    signMessage(request) {
      log.push("signMessage");
      return marked("signature", chainId, request.account, () =>
        answers.sign ? answers.sign(request) : Promise.reject(new Error("no signature answer")),
      );
    },
    sendTransaction(request) {
      log.push("sendTransaction");
      if (request.account.toLowerCase() !== shown.toLowerCase())
        return Promise.reject(new Error("The wallet does not show the account this transaction is for."));
      return marked("transaction", request.chainId, request.account, () =>
        answers.send ? answers.send(request) : Promise.reject(new Error("no transaction answer")),
      );
    },
    hasOpenRequest(requestChain, from) {
      return open.some((entry) => entry.chainId === requestChain && entry.account.toLowerCase() === from.toLowerCase());
    },
    openRequests: () => open,
    subscribe(listener) {
      changed.add(listener);
      return () => {
        changed.delete(listener);
      };
    },
    onSettled(listener) {
      settledListeners.add(listener);
      return () => {
        settledListeners.delete(listener);
      };
    },
  };
  return {
    wallet,
    log,
    /** The wallet shows another account from now on. */
    switchAccount(next: string) {
      shown = next;
    },
  };
}

/** A promise the test settles: what a wallet request answers once the user acts. */
export function heldAnswer() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  return { promise, resolve, reject };
}
