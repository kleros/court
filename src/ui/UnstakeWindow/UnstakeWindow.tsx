import { Button, Modal } from "@kleros/ui-components-library";
import { cn, FormStack } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { ButtonLabel } from "../ButtonLabel/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";
import { WindowHead } from "../WindowHead/index.ts";

/** The window's buttons: No and Yes, No and the switch of the wallet's network in Yes's place, or Close alone. */
export type UnstakeWindowActions =
  | {
      readonly kind: "ask";
      readonly yes: { readonly isDisabled: boolean; readonly isLoading: boolean; readonly onPress: () => void };
      /** No is disabled while the press it would leave is being sent. */
      readonly noDisabled: boolean;
    }
  | {
      readonly kind: "switch";
      readonly label: string;
      readonly isLoading: boolean;
      readonly onPress: () => void;
      readonly noDisabled: boolean;
    }
  /** A result shows: the one Close of the window. */
  | { readonly kind: "close" };

export interface UnstakeWindowProps {
  /** The title as text; while the court's name loads, the text before it ("Unstake from"). */
  title: string;
  /** The court's name is still loading: a Skeleton follows the title. */
  titlePending?: boolean;
  /** No, Close, Escape and a press outside. */
  onClose: () => void;
  /** Results of earlier presses, right under the head. */
  results?: ReactNode;
  /** The question and what it would do, or the result's own lines. */
  children?: ReactNode;
  actions: UnstakeWindowActions;
  /** Extra classes, merged last. */
  className?: string;
}

/**
 * Unstake All's window: the core Modal at 480 px with the window head (the alert mark and the title, no X), the
 * results of earlier presses, the body, then its buttons in the kit FormStack's actions row (No first). No, Close,
 * Escape and a press outside close it.
 */
export function UnstakeWindow({
  title,
  titlePending = false,
  onClose,
  results,
  children,
  actions,
  className,
}: Readonly<UnstakeWindowProps>) {
  let buttons: ReactNode;
  switch (actions.kind) {
    case "ask":
      buttons = (
        <>
          <Button variant="secondary" text="No" isDisabled={actions.noDisabled} onPress={onClose} />
          {/* Named by aria-label: the library hides a loading Button's text, and its name with it. */}
          <Button
            text="Yes"
            aria-label="Yes"
            isDisabled={actions.yes.isDisabled}
            isLoading={actions.yes.isLoading}
            onPress={actions.yes.onPress}
          />
        </>
      );
      break;
    case "switch":
      buttons = (
        <>
          <Button variant="secondary" text="No" isDisabled={actions.noDisabled} onPress={onClose} />
          <Button
            text={actions.label}
            isDisabled={actions.isLoading}
            isLoading={actions.isLoading}
            onPress={actions.onPress}
          >
            <ButtonLabel label={actions.label} />
          </Button>
        </>
      );
      break;
    case "close":
      buttons = <Button text="Close" onPress={onClose} />;
      break;
    default:
      return unreachable(actions);
  }
  return (
    <Modal
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable
      fluid
      ariaLabel={title}
      className={cn("w-120", className)}
    >
      <WindowHead icon={<StrokeIcon name="alert" />} title={title} titlePending={titlePending} />
      {results === undefined ? null : <div className="flex flex-col gap-2 px-4 pt-4 sm:px-8">{results}</div>}
      <div className="px-4 pt-4 pb-4 sm:px-8 sm:pb-6">
        <FormStack actions={buttons}>{children}</FormStack>
      </div>
    </Modal>
  );
}

function unreachable(value: never): never {
  throw new Error(`No buttons for ${JSON.stringify(value)}`);
}
