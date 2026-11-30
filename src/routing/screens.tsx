import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { chainName, chainShortName, courtChainIds, type CourtChainId } from "../core/index.ts";
import { Button, Modal } from "../ui/index.ts";
import type { NetworkSwitch, SwitchResult } from "../wallet/index.ts";

/** The 404 inside the frame; the chain line only where the URL names a court chain. */
export function NotFound({ chainId }: { readonly chainId?: CourtChainId }) {
  return (
    <main>
      <h1>Page not found</h1>
      {chainId !== undefined && <p>{chainName(chainId)}</p>}
    </main>
  );
}

/** A case link whose number is not a case number. The segment itself is never shown. */
export function InvalidCase({ chainId }: { readonly chainId: CourtChainId }) {
  return (
    <main>
      <h1>Case not found</h1>
      <p>{chainName(chainId)}</p>
    </main>
  );
}

const FAILURE_TEXT: Record<Exclude<SwitchResult, { readonly ok: true }>["reason"], string> = {
  rejected: "The switch was declined in the wallet.",
  failed: "The wallet could not switch networks.",
  "no-wallet": "No wallet is connected.",
  pending: "A network switch is already waiting in the wallet.",
};

/**
 * Switch buttons for `chainIds`, each asking the connected wallet once through the app's network switch, with the
 * outcome of the last press shown as text. Nothing is asked without a press.
 */
function SwitchButtons({
  networkSwitch,
  chainIds,
  label,
}: {
  readonly networkSwitch: NetworkSwitch;
  readonly chainIds: readonly CourtChainId[];
  readonly label: (chainId: CourtChainId) => string;
}) {
  const switching = useSyncExternalStore(networkSwitch.subscribe, networkSwitch.switching);
  const [failure, setFailure] = useState<string | undefined>();
  const press = async (chainId: CourtChainId) => {
    setFailure(undefined);
    const result = await networkSwitch.switchTo(chainId);
    if (!result.ok) setFailure(FAILURE_TEXT[result.reason]);
  };
  return (
    <>
      {chainIds.map((chainId) => (
        // The library keeps a Button's text on one line, so a long label would run out of the dialog on a phone. The
        // label is shown as children that may wrap; `text` stays the button's accessible name.
        <Button
          key={chainId}
          text={label(chainId)}
          isLoading={switching === chainId}
          onPress={() => void press(chainId)}
        >
          <span className="whitespace-normal">{label(chainId)}</span>
        </Button>
      ))}
      {switching !== null && <p role="status">Confirm the switch in your wallet.</p>}
      {failure !== undefined && <p role="alert">{failure}</p>}
    </>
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
 * Close (its button, Escape or a click outside the dialog) to see the page on the wallet's chain.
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
      fluid
      className="p-6"
    >
      <h2>{title}</h2>
      <p>
        This page shows {chainName(pageChain)}. Your wallet is on {chainName(walletChain)}.
      </p>
      <SwitchButtons
        networkSwitch={networkSwitch}
        chainIds={[pageChain]}
        label={(chainId) => `Switch wallet to ${chainName(chainId)}`}
      />
      <Button text="Close" onPress={onClose} />
    </Modal>
  );
}

/** The wallet is on a network Court does not run on: one switch button per court chain. */
export function UnsupportedNetwork({
  walletChain,
  networkSwitch,
}: {
  /** The wallet's chain, undefined when it named none. */
  readonly walletChain: number | undefined;
  readonly networkSwitch: NetworkSwitch;
}) {
  return (
    <main>
      <h1>Unsupported network</h1>
      <p>
        {walletChain === undefined
          ? "Your wallet is on a network Kleros Court does not support."
          : `Your wallet is on network ${String(walletChain)}, which Kleros Court does not support.`}
      </p>
      <SwitchButtons networkSwitch={networkSwitch} chainIds={courtChainIds} label={chainShortName} />
    </main>
  );
}
