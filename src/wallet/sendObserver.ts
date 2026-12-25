import type { VoteWallet } from "../core/index.ts";
import type { CoreWallet } from "./adapter.ts";

/** What one press's observer reports; each event comes from a wallet call that press made through it. */
export type SendEvent =
  /** Its transaction request waits in the wallet: the adapter marked it (a request refused before that opens nothing). */
  | { readonly kind: "opened" }
  /**
   * The wallet answered its transaction request, also after core stopped waiting. `hash` only when the answer is a
   * transaction hash (0x and 64 hex digits, the rule core sends by): some wallets answer with an id of their own.
   */
  | { readonly kind: "answered"; readonly hash?: `0x${string}` }
  /** The wallet answered a signature request it forwarded. The signature is not in the event and is never kept. */
  | { readonly kind: "signature-returned" };

/** One press's view of the wallet: the wallet to hand core for that press, and the events of its own requests. */
export interface SendObserver {
  readonly wallet: VoteWallet;
  /** Calls `listener` with each event from now on; returns the unsubscribe. */
  subscribe(listener: (event: SendEvent) => void): () => void;
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * An observer over `wallet` for one press. It forwards each call and follows the promise it forwarded, so another
 * request's answer (another press, a signature elsewhere) never reaches it. `account` is read from the adapter at every
 * read, as core reads it at each of its checks: a copy made once would keep the account of the moment it was made.
 */
export function observeSend(wallet: CoreWallet): SendObserver {
  const listeners = new Set<(event: SendEvent) => void>();
  const emit = (event: SendEvent) => {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A listener's failure never changes the request or what the other listeners hear.
      }
    }
  };
  return {
    wallet: {
      get account() {
        return wallet.account;
      },
      getChainId: () => wallet.getChainId(),
      signMessage(request) {
        const answer = wallet.signMessage(request);
        answer.then(
          () => emit({ kind: "signature-returned" }),
          () => undefined,
        );
        return answer;
      },
      sendTransaction(request) {
        const before = wallet.openRequests();
        const answer = wallet.sendTransaction(request);
        // The adapter marks a request it sends synchronously, so a request open now and not before is this one.
        if (wallet.openRequests().some((entry) => !before.includes(entry))) emit({ kind: "opened" });
        answer.then(
          (value) =>
            emit(
              typeof value === "string" && TX_HASH.test(value)
                ? { kind: "answered", hash: value as `0x${string}` }
                : { kind: "answered" },
            ),
          () => undefined,
        );
        return answer;
      },
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
