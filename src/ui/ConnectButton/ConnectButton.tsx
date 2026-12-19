import { Button } from "@kleros/ui-components-library";

export interface ConnectButtonProps {
  /** The wallet is restoring, being checked at load, or its window is opening: shown busy and not pressable. */
  busy: boolean;
  /** Not pressable (busy, or Connect is not available here). */
  isDisabled: boolean;
  onPress: () => void;
  /** The library's small Button, as in the header. */
  small?: boolean;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * Connect Wallet, the same wherever it shows (the header, a page's connect prompt, a Stake place): busy as "Connecting".
 * The library names a Button with children by its `text`, so the name says "Connecting" while busy; the label stays as
 * children, which the busy mark hides, so the button keeps its width when the wallet settles.
 */
export function ConnectButton({ busy, isDisabled, onPress, small, className }: Readonly<ConnectButtonProps>) {
  return (
    <Button
      text={busy ? "Connecting" : "Connect Wallet"}
      small={small}
      isLoading={busy}
      isDisabled={isDisabled}
      onPress={onPress}
      className={className}
    >
      <span>Connect Wallet</span>
    </Button>
  );
}
