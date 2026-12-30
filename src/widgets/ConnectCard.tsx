import type { CourtChainId } from "../core/index.ts";
import { ConnectButton, EmptyCard } from "../ui/index.ts";
import { useConnect } from "../wallet/index.ts";

/** What a page shows without a wallet in place of the juror's own data. */
export function ConnectCard({ chainId }: { readonly chainId: CourtChainId }) {
  const connect = useConnect();
  return (
    <EmptyCard
      icon="wallet"
      title="Connect your wallet"
      action={
        <div className="pt-2">
          <ConnectButton busy={connect.busy} isDisabled={connect.disabled} onPress={() => connect.press(chainId)} />
        </div>
      }
    />
  );
}
