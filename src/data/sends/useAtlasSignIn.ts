import { useCallback, useSyncExternalStore } from "react";
import { signInToAtlas, type AtlasWallet } from "../../core/index.ts";
import type { CoreWallet } from "../../wallet/index.ts";
import { atlasSignOuts, notifyAtlasSignIn, onAtlasSignOut } from "../atlasSignIn.ts";
import { useServices } from "../ServicesProvider.tsx";
import { deliverAtlas, holdAtlasResult, sameAccount, startAtlasPress, useAtlasPending } from "./atlasOutcomes.ts";
import { signInLine } from "./atlasWords.ts";
import { OPEN_REQUEST_NOTICE } from "./useSendLock.ts";

/** A wallet request of `account` waits on the connection's chain: the one a new signature would be marked on. */
function requestOpen(wallet: CoreWallet, account: string): boolean {
  const chainId = wallet.connectionChainId();
  return chainId !== undefined && wallet.hasOpenRequest(chainId, account);
}

/**
 * The Atlas sign-in's one press. Nothing starts, and no entry is made, while the wallet shows another account or none
 * (core signs in the account the wallet shows), a wallet request of the account waits on the connection's chain, or an
 * Atlas press of the account runs. No signature is asked either while such a request waits, which may have opened
 * during the nonce and chain reads: the press then fails. A sign-out of the account (Disconnect) ends the press: the
 * wallet is then asked nothing more and core stores nothing, also once the wallet shows the account again; a press
 * that reaches the chain read after the sign-out, or still waits on it then, ends there with nothing shown. A disabled
 * Sign In is not the only guard: after a wallet-timeout core is free while the wallet still holds the signature. That
 * result is delivered once the wallet answers the signature (inline, as a toast or not at all, decided then), so until
 * the answer the view shows the open request alone. If the wallet has left the account by the timeout, the result ends
 * then with nothing shown: the account's return never brings it back.
 */
export function useAtlasSignIn(): {
  readonly press: (press: { readonly origin: string; readonly account: string }) => void;
} {
  const services = useServices();
  const press = useCallback(
    ({ origin, account }: { readonly origin: string; readonly account: string }) => {
      if (!sameAccount(account, services.wallet.account) || requestOpen(services.wallet, account)) return;
      const id = startAtlasPress({ account, label: "sign-in", origin });
      if (id === undefined) return;
      const site = { host: window.location.host, origin: window.location.origin };
      const signOuts = atlasSignOuts(account);
      // The press's own view of the wallet, which keeps the signature it forwards. After a sign-out it shows no account.
      let signature: Promise<unknown> | undefined;
      let signedOutAtChain = false;
      let stopChainRead = () => {};
      const signedOut = () => {
        signedOutAtChain = true;
        return new Error("The account signed out.");
      };
      const wallet: AtlasWallet = {
        get account() {
          return atlasSignOuts(account) === signOuts ? services.wallet.account : "";
        },
        getChainId() {
          if (atlasSignOuts(account) !== signOuts) return Promise.reject(signedOut());
          return new Promise((resolve, reject) => {
            stopChainRead = onAtlasSignOut(account, () => {
              reject(signedOut());
            });
            void services.wallet.getChainId().then(resolve, reject).finally(stopChainRead);
          });
        },
        signMessage(request) {
          if (requestOpen(services.wallet, account))
            return Promise.reject(new Error("Another request of the account waits in the wallet."));
          signature = services.wallet.signMessage(request);
          return signature;
        },
      };
      void signInToAtlas(services.atlas, services.config, wallet, site).then(async (result) => {
        stopChainRead();
        if (
          !result.ok &&
          result.error === "wallet-timeout" &&
          signature !== undefined &&
          sameAccount(account, services.wallet.account)
        ) {
          holdAtlasResult(id);
          await signature.catch(() => undefined);
        }
        deliverAtlas(id, signedOutAtChain ? "none" : signInLine(result), services.wallet.account);
        notifyAtlasSignIn();
      });
    },
    [services],
  );
  return { press };
}

/**
 * Sign In's lock: disabled while an Atlas press of the account runs or a wallet request of the account waits on the
 * connection's chain, with OPEN_REQUEST_NOTICE whenever that request waits (a running press's own signature
 * included). The chain is read at every render: a chain change re-renders the view through useWallet.
 */
export function useAtlasSignInLock(account: string): {
  readonly disabled: boolean;
  readonly notice?: string;
} {
  const { wallet } = useServices();
  const pending = useAtlasPending(account);
  const subscribe = useCallback((listener: () => void) => wallet.subscribe(listener), [wallet]);
  const open = useSyncExternalStore(subscribe, () => requestOpen(wallet, account));
  if (open) return { disabled: true, notice: OPEN_REQUEST_NOTICE };
  return { disabled: pending !== undefined };
}
