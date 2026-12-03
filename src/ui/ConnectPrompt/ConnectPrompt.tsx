import { Card } from "@kleros/ui-components-library";
import { cn, EmptyState } from "@kleros/ui-components-library/kit";
import { ConnectButton } from "../ConnectButton/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface ConnectPromptProps {
  /** The document's Connect is busy (its window is opening): shown as "Connecting" and not pressable. */
  busy: boolean;
  /** Not pressable (busy, or Connect is not available here). */
  isDisabled: boolean;
  /** Opens the wallet's Connect window. */
  onPress: () => void;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * A page's one prompt without a wallet, where the juror's own figures would be: a card with the wallet icon, "Connect
 * your wallet" and Connect Wallet. The page draws it only once wagmi has settled with no wallet, so it never flashes
 * while a remembered wallet restores.
 */
export function ConnectPrompt({ busy, isDisabled, onPress, className }: Readonly<ConnectPromptProps>) {
  return (
    <Card fluid className={cn("relative min-w-0 overflow-hidden", className)}>
      <EmptyState
        icon={<StrokeIcon name="wallet" className="text-klerosUIComponentsSecondaryPurple size-8" />}
        title="Connect your wallet"
        action={
          <div className="pt-2">
            <ConnectButton busy={busy} isDisabled={isDisabled} onPress={onPress} />
          </div>
        }
      />
    </Card>
  );
}
