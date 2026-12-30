import type { ReactNode } from "react";
import { BUTTON_LABEL, Button, FormStack, Modal, StrokeIcon, WindowHead } from "../../ui/index.ts";

export type UnstakeWindowActions =
  | {
      readonly kind: "ask";
      /** While `isLoading` (the press runs) No is disabled, because it would leave the press. */
      readonly yes: { readonly isDisabled: boolean; readonly isLoading: boolean; readonly onPress: () => void };
    }
  | {
      readonly kind: "switch";
      readonly label: string;
      readonly isLoading: boolean;
      readonly onPress: () => void;
    }
  /** A result shows: the one Close of the window. */
  | { readonly kind: "close" };

interface UnstakeWindowProps {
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
}

/** No, Close, Escape and a press outside close it. */
export function UnstakeWindowView({
  title,
  titlePending = false,
  onClose,
  results,
  children,
  actions,
}: Readonly<UnstakeWindowProps>) {
  let buttons: ReactNode;
  switch (actions.kind) {
    case "ask":
      buttons = (
        <>
          <Button variant="secondary" text="No" isDisabled={actions.yes.isLoading} onPress={onClose} />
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
          <Button variant="secondary" text="No" onPress={onClose} />
          <Button
            text={actions.label}
            isDisabled={actions.isLoading}
            isLoading={actions.isLoading}
            onPress={actions.onPress}
          >
            <span className={BUTTON_LABEL}>{actions.label}</span>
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
      className="w-120"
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
