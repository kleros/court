import { Button } from "@kleros/ui-components-library";
import { Inline, Stack } from "@kleros/ui-components-library/kit";
import { useState } from "react";
import { LiveNotice } from "../LiveNotice/index.ts";

/** A switch's answer, as the app's network switch gives it. */
export type SwitchAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: "rejected" | "failed" | "no-wallet" | "pending" };

const FAILURE_TEXT: Record<Extract<SwitchAnswer, { readonly ok: false }>["reason"], string> = {
  rejected: "The switch was declined in the wallet.",
  failed: "The wallet could not switch networks.",
  "no-wallet": "No wallet is connected.",
  pending: "A network switch is already waiting in the wallet.",
};

export interface SwitchButtonsProps {
  /** One button per chain, in this order. */
  chains: readonly { readonly chainId: number; readonly label: string }[];
  /** The chain a switch is waiting in the wallet for, or null. */
  switching: number | null;
  /** Asks the wallet to switch once; never rejects. */
  onSwitch: (chainId: number) => Promise<SwitchAnswer>;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * Switch buttons, each asking the connected wallet once, with the waiting switch and the last failure as announced
 * notices. Nothing is asked without a press.
 */
export function SwitchButtons({ chains, switching, onSwitch, className }: Readonly<SwitchButtonsProps>) {
  const [failure, setFailure] = useState<string | undefined>();
  const press = async (chainId: number) => {
    setFailure(undefined);
    const answer = await onSwitch(chainId);
    if (!answer.ok) setFailure(FAILURE_TEXT[answer.reason]);
  };
  return (
    <Stack gap={4} className={className}>
      <Inline gap={2} align="stretch">
        {chains.map(({ chainId, label }) => (
          // The library keeps a Button's text on one line, so a long label would run out of the dialog on a phone. The
          // label is shown as children that may wrap; `text` stays the button's accessible name.
          <Button key={chainId} text={label} isLoading={switching === chainId} onPress={() => void press(chainId)}>
            <span className="whitespace-normal">{label}</span>
          </Button>
        ))}
      </Inline>
      {switching !== null && (
        <LiveNotice variant="info" title="Waiting for your wallet" msg="Confirm the switch in your wallet." />
      )}
      {failure !== undefined && <LiveNotice variant="error" title="The network did not change" msg={failure} />}
    </Stack>
  );
}
