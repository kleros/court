import { AlertMessage, Button } from "@kleros/ui-components-library";
import { cn } from "@kleros/ui-components-library/kit";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export interface ContractWalletBannerProps {
  /** The user closed the warning. */
  onClose: () => void;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * The warning shown to an account that is a smart contract wallet: the library's AlertMessage and a close control beside
 * it in one region named Warning, because AlertMessage has no close control of its own.
 */
export function ContractWalletBanner({ onClose, className }: Readonly<ContractWalletBannerProps>) {
  return (
    <section aria-label="Warning" className={cn("relative", className)}>
      <AlertMessage
        variant="warning"
        title="Warning"
        msg="You are using a smart contract wallet. This is not recommended."
        className="w-full pr-12"
      />
      <Button
        text="Close"
        onPress={onClose}
        className="hover:bg-klerosUIComponentsMediumBlue absolute top-2 right-2 size-8 bg-transparent p-0"
      >
        <StrokeIcon name="cross" className="text-klerosUIComponentsSecondaryText size-4" />
      </Button>
    </section>
  );
}
