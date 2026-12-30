import type { ReactNode } from "react";
import { Period, stakeTokenId } from "../../core/index.ts";
import { showsFailure, useCaseFigure, type CaseHeader, type CaseSnapshot } from "../../data/index.ts";
import { useSubject } from "../../routing/index.ts";
import {
  FailedFigure,
  formatAmountText,
  formatAmountUpTo,
  nativeUnit,
  PageHead,
  Skeleton,
  StatusBadge,
  StrokeIcon,
  withUnit,
} from "../../ui/index.ts";
import { useConnect } from "../../wallet/index.ts";

export interface CaseHeadProps {
  readonly chainLabel: string;
  readonly caseId: bigint;
  /** The chain the page left for the wallet's, when it did: the same number is another case there. */
  readonly followedFromLabel: string | undefined;
  /** The viewer's figure, after the case's number. */
  readonly figure?: ReactNode;
  readonly resolved?: boolean;
  /** What a visitor can do in the case, at the head's right; the badge of a resolved case stands there instead. */
  readonly actions?: ReactNode;
  /** Lines under the title, over the periods. */
  readonly below?: ReactNode;
  /** The head's lower part: the periods, or what stands for them. */
  readonly children: ReactNode;
}

export function CaseHead({
  chainLabel,
  caseId,
  followedFromLabel,
  figure,
  resolved = false,
  actions,
  below,
  children,
}: CaseHeadProps) {
  const id = caseId.toString();
  return (
    <PageHead
      title="Case Details"
      chain={chainLabel}
      actions={
        resolved ? (
          <StatusBadge tone="accent" dot={false}>
            <span className="inline-flex items-center gap-1">
              <StrokeIcon name="check" className="text-klerosUIComponentsSecondaryPurple size-3" /> Resolved
            </span>
          </StatusBadge>
        ) : (
          actions
        )
      }
      below={below}
      lower={children}
    >
      {followedFromLabel !== undefined && (
        <p className="text-klerosUIComponentsPrimaryText order-first basis-full text-base">
          This is case {id} on {chainLabel}. It is a different case from case {id} on {followedFromLabel}.
        </p>
      )}
      <span className="flex flex-wrap items-center gap-x-1">
        <b className="text-klerosUIComponentsPrimaryText font-semibold">Case #{id}</b>
        {figure}
      </span>
    </PageHead>
  );
}

/** The figure's words; undefined for an account without a seat in a closed case, which has no figure. */
function figureWords({ chainId }: CaseSnapshot, { figures }: CaseHeader): ReactNode {
  const token = stakeTokenId(chainId);
  switch (figures.kind) {
    case "estimate":
      return withUnit(formatAmountText(figures.atStake, 0), `${token} Locked`);
    case "pending":
      return "Payout pending";
    case "result": {
      const eth = withUnit(formatAmountUpTo(figures.eth, 4, true), nativeUnit(chainId).symbol);
      const pnk = withUnit(formatAmountUpTo(figures.pnk, 0, true), token);
      return (
        <>
          Result:{" "}
          <b className="text-klerosUIComponentsPrimaryText font-semibold">
            {eth}, {pnk}
          </b>
        </>
      );
    }
    case "not-drawn":
      return undefined;
  }
}

/** The viewer's own figure in the case: the PNK it locks while the case runs, what the viewer gained or lost after. */
export function ViewerFigure({ snapshot }: { readonly snapshot: CaseSnapshot }) {
  const { account } = useSubject();
  const { waiting } = useConnect();
  const closed = snapshot.dispute.period === Period.execution;
  const read = useCaseFigure(
    snapshot,
    account,
    closed ? "Your result could not load" : `${stakeTokenId(snapshot.chainId)} locked could not load`,
  );
  let figure: ReactNode;
  if (account === undefined && !waiting) figure = "Connect your wallet";
  else if (showsFailure(read))
    figure = (
      <FailedFigure text="Not loaded" title={read.errorTitle} retryLabel="Retry figure" onRetry={read.onRetry} />
    );
  else if (read.data === undefined) figure = <Skeleton className="h-4 w-28" />;
  else figure = figureWords(snapshot, read.data);
  if (figure === undefined) return null;
  return (
    <>
      <span>|</span>
      <span>{figure}</span>
    </>
  );
}
