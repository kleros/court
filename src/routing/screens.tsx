import { useLayoutEffect, useSyncExternalStore, type RefObject } from "react";
import { chainName, chainShortName, courtChainIds, type CourtChainId } from "../core/index.ts";
import { Button, Modal, Page, PageHead, SCREEN_PAGE, SwitchButtons } from "../ui/index.ts";
import type { NetworkSwitch } from "../wallet/index.ts";

/** The 404 inside the frame, naming the chain it is shown on. */
export function NotFound({ chainId }: { readonly chainId: CourtChainId }) {
  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <PageHead title="Page not found" chain={chainName(chainId)} />
    </Page>
  );
}

/** A case link whose number is not a case number. The segment itself is never shown. */
export function InvalidCase({ chainId }: { readonly chainId: CourtChainId }) {
  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <PageHead title="Case not found" chain={chainName(chainId)} />
    </Page>
  );
}

/** The network switch's buttons for `chainIds`, each asking the connected wallet once. */
function NetworkSwitchButtons({
  networkSwitch,
  chainIds,
  label,
}: {
  readonly networkSwitch: NetworkSwitch;
  readonly chainIds: readonly CourtChainId[];
  readonly label: (chainId: CourtChainId) => string;
}) {
  const switching = useSyncExternalStore(networkSwitch.subscribe, networkSwitch.switching);
  return (
    <SwitchButtons
      chains={chainIds.map((chainId) => ({ chainId, label: label(chainId) }))}
      switching={switching}
      onSwitch={(chainId) => networkSwitch.switchTo(chainId)}
    />
  );
}

interface GateProps {
  readonly pageChain: CourtChainId;
  readonly walletChain: CourtChainId;
  readonly networkSwitch: NetworkSwitch;
  /** Shows the page on the wallet's chain instead. */
  readonly onClose: () => void;
  /** The page behind the dialog, made inert while the dialog is open; null on the case page, which shows none. */
  readonly background: RefObject<HTMLElement | null> | null;
}

/**
 * The dialog shown when the wallet is on another court chain than the page: one Switch action to the page's chain, and
 * Close (its button, Escape or a press outside the dialog, the header included) to see the page on the wallet's chain.
 */
export function ChainGate({ pageChain, walletChain, networkSwitch, onClose, background }: GateProps) {
  const title = `Switch to ${chainName(pageChain)}`;
  useLayoutEffect(() => {
    const page = background?.current;
    page?.setAttribute("inert", "");
    return () => page?.removeAttribute("inert");
  }, [background]);
  return (
    <Modal
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      ariaLabel={title}
      // A fluid Modal keeps a 16 px gutter on each side by itself.
      fluid
      className="w-120"
    >
      <div className="grid gap-4 px-4 pt-4 pb-4 lg:px-8 lg:pt-6 lg:pb-6">
        <h2 className="text-xl font-semibold text-balance">{title}</h2>
        <p className="text-sm">
          This page shows {chainName(pageChain)}. Your wallet is on {chainName(walletChain)}.
        </p>
        <NetworkSwitchButtons
          networkSwitch={networkSwitch}
          chainIds={[pageChain]}
          label={(chainId) => `Switch wallet to ${chainName(chainId)}`}
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" text="Close" onPress={onClose} />
        </div>
      </div>
    </Modal>
  );
}

/** The wallet is on a network Court does not run on: one switch button per court chain, inside the frame. */
export function UnsupportedNetwork({
  walletChain,
  pageChain,
  networkSwitch,
}: {
  /** The wallet's chain, undefined when it named none. */
  readonly walletChain: number | undefined;
  /** The chain the page is shown on, which the page head names. */
  readonly pageChain: CourtChainId;
  readonly networkSwitch: NetworkSwitch;
}) {
  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <PageHead title="Unsupported network" chain={chainName(pageChain)}>
        <p>
          {walletChain === undefined
            ? "Your wallet is on a network Kleros Court does not support."
            : `Your wallet is on network ${String(walletChain)}, which Kleros Court does not support.`}
        </p>
      </PageHead>
      <NetworkSwitchButtons networkSwitch={networkSwitch} chainIds={courtChainIds} label={chainShortName} />
    </Page>
  );
}
