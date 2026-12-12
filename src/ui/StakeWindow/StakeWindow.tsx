import { Button, Modal } from "@kleros/ui-components-library";
import { cn, FormStack, Skeleton } from "@kleros/ui-components-library/kit";
import type { FormEvent, ReactNode } from "react";
import { AmountText } from "../AmountText/index.ts";
import { ButtonLabel } from "../ButtonLabel/index.ts";
import { FailedFigure } from "../FailedFigure/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";
import { WindowHead } from "../WindowHead/index.ts";

/** The window's three figures: loading, failed with nothing loaded, or shown (dimmed when not refreshed). */
export type StakeWindowFigures =
  | { readonly state: "loading" }
  | {
      readonly state: "failed";
      /** The read's failure title, announced once. */
      readonly title: string;
      readonly onRetry: () => void;
    }
  | {
      readonly state: "shown";
      /** Wallet balance minus the total staked; negative when the balance fell below it. */
      readonly available: bigint;
      /** None when this court's figures were not read: shown as "-". */
      readonly minStake?: bigint;
      readonly totalStaked: bigint;
      /** Kept from an earlier read that could not be refreshed. */
      readonly muted: boolean;
    };

/** The window's press control: Stake, which submits the form, or the switch of the wallet's network. */
export type StakeWindowPrimary =
  | { readonly kind: "submit"; readonly label: string; readonly isDisabled: boolean; readonly isLoading: boolean }
  | { readonly kind: "switch"; readonly label: string; readonly onPress: () => void; readonly isLoading: boolean };

export interface StakeWindowProps {
  /** The title as text; while the court's name loads, the text before it ("Stake PNK in"). */
  title: string;
  /** The court's name is still loading: a Skeleton follows the title. */
  titlePending?: boolean;
  /** The stake token ("PNK", "stPNK"). */
  unit: string;
  /** X, Back, Escape and a press outside. */
  onClose: () => void;
  /** Results of earlier presses, right under the head. */
  results?: ReactNode;
  figures: StakeWindowFigures;
  /** A line under the figures (updating, not refreshed). */
  figuresNote?: ReactNode;
  /** The field and the notes under it; none while the figures load or failed. */
  children?: ReactNode;
  primary: StakeWindowPrimary;
  /** Every press of the form (Stake, Enter in the field) comes here, with the form, its default prevented. */
  onSubmit: (form: HTMLFormElement) => void;
  /** Extra classes, merged last. */
  className?: string;
}

const CAP = "text-klerosUIComponentsSecondaryText text-xs font-semibold tracking-widest uppercase font-stretch-125%";

function Figure({
  value,
  unit,
  muted,
  className,
}: {
  readonly value: bigint | undefined;
  readonly unit: string;
  readonly muted: boolean;
  readonly className?: string;
}) {
  if (value === undefined) return <span className="text-xl font-semibold">-</span>;
  return (
    <AmountText
      value={value}
      symbol={unit}
      fractionDigits={0}
      className={cn("text-xl", muted && "text-klerosUIComponentsSecondaryText", className)}
    />
  );
}

/** One figure's value slot in every state of the read. */
function FigureSlot({
  figures,
  value,
  unit,
  announce,
}: {
  readonly figures: StakeWindowFigures;
  readonly value: (shown: Extract<StakeWindowFigures, { state: "shown" }>) => bigint | undefined;
  readonly unit: string;
  /** The failure is announced by one figure only: the three show one read. */
  readonly announce: boolean;
}) {
  if (figures.state === "loading") return <Skeleton className="h-7 w-24" />;
  if (figures.state === "failed")
    return (
      <FailedFigure
        text={`${unit} not loaded`}
        title={announce ? figures.title : []}
        retryLabel="Retry staking figures"
        onRetry={figures.onRetry}
      />
    );
  return <Figure value={value(figures)} unit={unit} muted={figures.muted} />;
}

/**
 * The stake window: the core Modal at 480 px with the window head (scales, the title, the X); the results of earlier
 * presses; Available to Stake, Min Stake and Total Staked, whole tokens; then the form: the field and its notes, Back
 * and the press control in the kit FormStack's actions (Back first). Back, X, Escape and a press outside close it.
 */
export function StakeWindow({
  title,
  titlePending = false,
  unit,
  onClose,
  results,
  figures,
  figuresNote,
  children,
  primary,
  onSubmit,
  className,
}: Readonly<StakeWindowProps>) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit(event.currentTarget);
  };
  const failed = figures.state === "failed";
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
      <WindowHead icon={<StrokeIcon name="scales" />} title={title} titlePending={titlePending} onClose={onClose} />
      {results === undefined ? null : <div className="flex flex-col gap-2 px-4 py-4 sm:px-8">{results}</div>}
      <div className="bg-klerosUIComponentsMediumPurple flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-8 sm:py-4">
        <span className={CAP}>Available to Stake</span>
        <FigureSlot figures={figures} value={(shown) => shown.available} unit={unit} announce />
        <small className="text-klerosUIComponentsSecondaryText basis-full text-sm">
          ({unit} in your wallet - {unit} already staked)
        </small>
      </div>
      <dl className={cn("grid px-4 py-3 sm:px-8 sm:py-4", failed ? "gap-3 sm:grid-cols-2" : "grid-cols-2")}>
        <div className="flex flex-col gap-1">
          <dt className={CAP}>Min Stake</dt>
          <dd>
            <FigureSlot figures={figures} value={(shown) => shown.minStake} unit={unit} announce={false} />
          </dd>
        </div>
        <div
          className={cn(
            "border-klerosUIComponentsStroke flex flex-col gap-1",
            failed ? "max-sm:border-t max-sm:pt-3 sm:border-l sm:pl-6" : "border-l pl-6",
          )}
        >
          <dt className={CAP}>Total Staked</dt>
          <dd>
            <FigureSlot figures={figures} value={(shown) => shown.totalStaked} unit={unit} announce={false} />
          </dd>
        </div>
      </dl>
      {figuresNote === undefined ? null : <div className="px-4 pb-4 sm:px-8">{figuresNote}</div>}
      <form onSubmit={submit} noValidate className="px-4 pt-2 pb-4 sm:px-8 sm:pb-6">
        <FormStack
          actions={
            <>
              <Button variant="secondary" text="Back" onPress={onClose} />
              {primary.kind === "submit" ? (
                <Button
                  type="submit"
                  text={primary.label}
                  isDisabled={primary.isDisabled}
                  isLoading={primary.isLoading}
                >
                  <ButtonLabel label={primary.label} />
                </Button>
              ) : (
                <Button
                  text={primary.label}
                  onPress={primary.onPress}
                  isDisabled={primary.isLoading}
                  isLoading={primary.isLoading}
                >
                  <ButtonLabel label={primary.label} />
                </Button>
              )}
            </>
          }
        >
          {figures.state === "loading" ? <Skeleton className="h-20 w-full" /> : children}
        </FormStack>
      </form>
    </Modal>
  );
}
