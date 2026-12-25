import type { Config } from "wagmi";
import { getAccount, sendTransaction, signMessage } from "wagmi/actions";
import { WrongAccountError, type VoteWallet } from "../core/index.ts";
import { walletConnection } from "./connection.ts";

/** A request waiting in the wallet. */
export interface OpenRequest {
  readonly id: number;
  readonly kind: "signature" | "transaction";
  readonly chainId: number;
  /** As the request named it. */
  readonly account: string;
}

type Answer = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: unknown };

/** A request with the wallet's answer, also when it comes after core stopped waiting for it. */
export type SettledRequest = OpenRequest & Answer;

/**
 * The wallet as core takes it (VoteWallet, and its parts AtlasWallet and StakeWallet), plus the requests waiting in the
 * wallet. A wallet request has no cancel, so a request stays open until the wallet answers it, however long core
 * waited; a reload forgets it.
 */
export interface CoreWallet extends VoteWallet {
  /** The chain of the wallet's connection in wagmi's state, as the wallet reported it, a chain the app cannot use
   * included; undefined without a connection. A signature is marked on it. */
  connectionChainId(): number | undefined;
  /** True while a request for this chain and account (any letter case) waits in the wallet. */
  hasOpenRequest(chainId: number, account: string): boolean;
  /** The requests waiting in the wallet: the same array until one opens or settles. */
  openRequests(): readonly OpenRequest[];
  /** Calls `listener` whenever a request opens or settles; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Calls `listener` with each request's answer when it settles; returns the unsubscribe. */
  onSettled(listener: (settled: SettledRequest) => void): () => void;
}

/** A listener's failure changes neither the request nor what is open. */
function callEach<T extends unknown[]>(listeners: ReadonlySet<(...args: T) => void>, ...args: T): void {
  for (const listener of listeners) {
    try {
      listener(...args);
    } catch {
      // Ignored, see above.
    }
  }
}

/**
 * One object over the wagmi config, read at every call: core reads `account` at each of its checks, so it is a live
 * getter, never a snapshot.
 */
export function createCoreWallet(config: Config): CoreWallet {
  let open: readonly OpenRequest[] = [];
  let nextId = 1;
  const changed = new Set<() => void>();
  const settledListeners = new Set<(settled: SettledRequest) => void>();

  /** Keeps a request open from the wallet call until wagmi's promise settles, and returns that promise unchanged. */
  function marked<T>(kind: OpenRequest["kind"], chainId: number, account: string, call: () => Promise<T>): Promise<T> {
    const entry: OpenRequest = { id: nextId++, kind, chainId, account };
    open = [...open, entry];
    callEach(changed);
    const answer = call();
    const settle = (result: Answer) => {
      open = open.filter((candidate) => candidate !== entry);
      callEach(changed);
      callEach(settledListeners, { ...entry, ...result });
    };
    answer.then(
      (value) => settle({ ok: true, value }),
      (error: unknown) => settle({ ok: false, error }),
    );
    return answer;
  }

  const connectionChainId = () => walletConnection(getAccount(config))?.chainId;

  return {
    get account() {
      return walletConnection(getAccount(config))?.address ?? "";
    },

    getChainId() {
      const connection = walletConnection(getAccount(config));
      if (connection === undefined) return Promise.reject(new Error("No wallet is connected."));
      // The connector's own chain at the call, not wagmi's state: core checks it right before each send.
      return connection.connector.getChainId();
    },

    signMessage({ account, message }) {
      // Core checks the account right before each signature; wagmi checks the account is on the connection, and the
      // wallet refuses one it does not hold. A personal_sign names no chain: it is marked on the connection's chain.
      const chainId = connectionChainId();
      const call = () => signMessage(config, { account, message });
      // Without a connection wagmi refuses before any prompt, so there is nothing to mark.
      return chainId === undefined ? call() : marked("signature", chainId, account, call);
    },

    sendTransaction({ account, chainId, to, data, value }) {
      // wagmi accepts any account on the connection's list, which can still hold the account the wallet showed before a
      // switch: the transaction goes out only from the account the wallet shows now (no await before the call). The
      // refusal is a WrongAccountError, so a stake send can say nothing was sent.
      const connection = walletConnection(getAccount(config));
      if (connection === undefined || connection.address.toLowerCase() !== account.toLowerCase())
        return Promise.reject(new WrongAccountError("The wallet does not show the account this transaction is for."));
      // No connector: wagmi takes the connection from its state, and viem checks the wallet is on `chainId`.
      return marked("transaction", chainId, account, () =>
        sendTransaction(config, { account, chainId, to, data, value }),
      );
    },

    connectionChainId,

    hasOpenRequest(chainId, account) {
      const lower = account.toLowerCase();
      return open.some((entry) => entry.chainId === chainId && entry.account.toLowerCase() === lower);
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
}
