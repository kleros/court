import { useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router";
import { chainShortName, isCourtChainId, type CourtChainId } from "../core/index.ts";
import { samePageOn, writeFallbackChain, type FrameChains } from "../routing/index.ts";
import { ChainMenu } from "../ui/index.ts";
import { networkSwitch, useWallet, type Wallet } from "../wallet/index.ts";
import { useToasts } from "./ToastHost.tsx";
import { useWalletWaits } from "./walletWaits.ts";

/** The chains the menu offers; testnets are never listed. */
const MENU_CHAINS: readonly CourtChainId[] = [1, 100];

/** The words for a switch the wallet did not make, and the key that keeps one such toast on screen. */
const SWITCH_FAILED = {
  key: "switch-chain",
  variant: "error",
  title: "Failed to switch network. Please try again.",
} as const;

/** wagmi's current connection as its connector and account, the wallet a switch request asks; undefined without one. */
function askedWallet(config: Wallet["config"]): string | undefined {
  const { current, connections } = config.state;
  const connection = current === null ? undefined : connections.get(current);
  return connection === undefined ? undefined : `${connection.connector.uid} ${connection.accounts[0]}`;
}

interface ChainControlProps {
  readonly wallet: Wallet;
  readonly storage: Storage | undefined;
  readonly chains: FrameChains;
}

/**
 * The chain plate and its menu. The plate names the header's chain. The menu lists Mainnet and Gnosis Chain minus the
 * connected wallet's chain, or without a wallet minus the page's chain. With a connection a press asks the wallet to
 * switch, and routing then shows the page as for any move of the wallet; a failure is a toast. Without a wallet a press
 * stores the chain for later visits and shows the same page on it in place, asking the wallet nothing.
 */
export function ChainControl({ wallet, storage, chains }: ChainControlProps) {
  const state = useWallet();
  const location = useLocation();
  const navigate = useNavigate();
  const toasts = useToasts();
  const switcher = networkSwitch(wallet.config);
  const switching = useSyncExternalStore(switcher.subscribe, switcher.switching);
  const without = state.kind === "connected" ? state.chainId : chains.pageChain;
  const items = MENU_CHAINS.filter((chainId) => chainId !== without).map((chainId) => ({
    chainId,
    label: chainShortName(chainId),
  }));
  const waits = useWalletWaits(wallet.config);

  const select = async (chainId: number) => {
    if (!isCourtChainId(chainId) || waits) return;
    if (state.kind === "connected") {
      const asked = askedWallet(wallet.config);
      const result = await switcher.switchTo(chainId);
      // A failure is the asked wallet's only while it is still the connected one: after a Disconnect, or with another
      // wallet connected, the page's chain is no longer that request's to report.
      if (!result.ok && askedWallet(wallet.config) === asked) toasts.push(SWITCH_FAILED);
      return;
    }
    writeFallbackChain(storage, chainId);
    const { to, state: carried } = samePageOn(location, chainId);
    void navigate(to, { replace: true, state: carried });
  };

  return (
    <ChainMenu
      label={chainShortName(chains.headerChain)}
      items={items}
      // A switch the wallet never answered outlives a Disconnect; a press without a wallet asks nothing, so it is free.
      isPending={state.kind === "connected" && switching !== null}
      isDisabled={waits}
      onSelect={(chainId) => void select(chainId)}
    />
  );
}
