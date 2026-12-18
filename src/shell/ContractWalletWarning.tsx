import { useEffect, useState } from "react";
import { isCourtChainId, type CourtChainId } from "../core/index.ts";
import { useContractWallet } from "../data/index.ts";
import { AlertMessage, Button, StrokeIcon } from "../ui/index.ts";
import { useWallet } from "../wallet/index.ts";

/**
 * The key a close is stored under, per account: the one returning users already hold, so a warning they closed stays
 * closed.
 */
const dismissalKey = (account: string) => `@kleros/court/alert/smart-contract-wallet-warning:${account.toLowerCase()}`;

/** True when the warning was closed for `account`: the key holds JSON false. Anything else, or storage that throws, is not. */
function readDismissed(storage: Storage | undefined, account: string): boolean {
  try {
    const stored = storage?.getItem(dismissalKey(account));
    return stored !== null && stored !== undefined && JSON.parse(stored) === false;
  } catch {
    return false;
  }
}

function writeDismissed(storage: Storage | undefined, account: string): void {
  try {
    storage?.setItem(dismissalKey(account), JSON.stringify(false));
  } catch {
    // The warning closes for this page; a browser that refuses the write shows it again on the next visit.
  }
}

function WarningFor({
  account,
  chainId,
  storage,
}: {
  readonly account: `0x${string}`;
  readonly chainId: CourtChainId;
  readonly storage: Storage | undefined;
}) {
  const contractWallet = useContractWallet(chainId, account);
  const [dismissed, setDismissed] = useState(() => readDismissed(storage, account));
  // A close in another tab closes it here too: any storage event reads the account's key again, never the
  // event's own key or value. It only closes: a close the browser refused to store, or another tab clearing the
  // storage, leaves a closed warning closed.
  useEffect(() => {
    const onStorage = () => {
      if (readDismissed(storage, account)) setDismissed(true);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [storage, account]);
  if (!contractWallet || dismissed) return null;
  // The close control sits beside the warning in one region named Warning, because AlertMessage has no close control of
  // its own.
  return (
    <section aria-label="Warning" className="relative">
      <AlertMessage
        variant="warning"
        title="Warning"
        msg="You are using a smart contract wallet. This is not recommended."
        className="w-full pr-12"
      />
      <Button
        text="Close"
        onPress={() => {
          writeDismissed(storage, account);
          setDismissed(true);
        }}
        className="hover:bg-klerosUIComponentsMediumBlue absolute top-2 right-2 size-8 bg-transparent p-0"
      >
        <StrokeIcon name="cross" className="text-klerosUIComponentsSecondaryText size-4" />
      </Button>
    </section>
  );
}

/**
 * The smart-contract-wallet warning, under the header while a connected account on a court chain has contract code
 * (core's rule: not an EIP-7702 delegation, and not on a failed read). No read and no warning without a wallet. Closing
 * it keeps it closed for that account on every chain and in every open tab.
 */
export function ContractWalletWarning({ storage }: { readonly storage: Storage | undefined }) {
  const wallet = useWallet();
  if (wallet.kind !== "connected" || wallet.chainId === undefined || !isCourtChainId(wallet.chainId)) return null;
  // A new account gets its own dismissal state.
  return (
    <WarningFor
      key={wallet.address.toLowerCase()}
      account={wallet.address}
      chainId={wallet.chainId}
      storage={storage}
    />
  );
}
