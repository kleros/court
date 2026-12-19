import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { Wallet } from "./setup.ts";
import { useWalletWaits } from "./walletWaits.ts";

/** Why Connect cannot be pressed: no project id, or a dashboard setting that turned on an embedded wallet. */
export type ConnectUnavailable = "not-configured" | "embedded-wallet";

/** What the last press ended with, when it showed no window: an embedded wallet, or a window that failed to open. */
export type ConnectRefusal = "embedded-wallet" | "failed";

/** The document's Connect, as every Connect Wallet control shows it. */
export interface ConnectControl {
  /**
   * While the wallet restores or is checked at load: a wallet may still appear, so a page shows its loading state, not a
   * prompt to connect. A connection the user starts does not count.
   */
  readonly waiting: boolean;
  /** While the wallet restores or is checked at load, and while a press's window opens: not pressable. */
  readonly busy: boolean;
  /** Not pressable: busy, or Connect is not available here (the notice says why). */
  readonly disabled: boolean;
  /** What the frame's banner says: why Connect is unavailable, else why the last press opened no window. */
  readonly notice: ConnectUnavailable | ConnectRefusal | undefined;
  /** Opens the wallet's Connect window on `chainId`, the page's chain. */
  readonly press: (chainId: number) => void;
}

const ConnectContext = createContext<ConnectControl | undefined>(undefined);

/** Once per document: a dashboard setting that keeps Connect off is reported the first time it shows. */
let embeddedWalletReported = false;

interface ConnectProviderProps {
  readonly wallet: Wallet;
  /** Reports the embedded-wallet refusal, once per document; injected, so the wallet layer holds no reporting code. */
  readonly onEmbeddedWallet: () => void;
  readonly children?: ReactNode;
}

/**
 * One Connect for the document, so the header's control and every page's show the same busy state and a refusal shows
 * one notice in the frame, whichever control was pressed. A press opens the window only through the wallet's connect.
 * A connection the user started stays open in wagmi after the window closes (a pairing waits until it expires), so it
 * does not make Connect busy: a press opens the window again.
 */
export function ConnectProvider({ wallet, onEmbeddedWallet, children }: ConnectProviderProps) {
  const waits = useWalletWaits(wallet.config);
  const [opening, setOpening] = useState(false);
  const [refusal, setRefusal] = useState<ConnectRefusal | undefined>();
  const press = useCallback(
    (chainId: number) => {
      setOpening(true);
      setRefusal(undefined);
      void wallet.connect.open(chainId).then((result) => {
        setOpening(false);
        if (result.ok) return;
        if (result.reason === "embedded-wallet") {
          if (!embeddedWalletReported) onEmbeddedWallet();
          embeddedWalletReported = true;
          setRefusal("embedded-wallet");
        } else if (result.reason === "failed") setRefusal("failed");
      });
    },
    [wallet, onEmbeddedWallet],
  );
  const unavailable: ConnectUnavailable | undefined = !wallet.canConnect
    ? "not-configured"
    : refusal === "embedded-wallet"
      ? "embedded-wallet"
      : undefined;
  const control = useMemo(
    () => ({
      waiting: waits,
      busy: waits || opening,
      disabled: waits || opening || unavailable !== undefined,
      notice: unavailable ?? refusal,
      press,
    }),
    [waits, opening, unavailable, refusal, press],
  );
  return <ConnectContext.Provider value={control}>{children}</ConnectContext.Provider>;
}

/** The document's Connect (ConnectProvider). */
export function useConnect(): ConnectControl {
  const control = useContext(ConnectContext);
  if (control === undefined) throw new Error("useConnect needs the ConnectProvider above it.");
  return control;
}
