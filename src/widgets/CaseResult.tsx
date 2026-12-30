import { stakeTokenId, type CaseFigures, type CourtChainId } from "../core/index.ts";
import { formatAmountUpTo, nativeUnit, withUnit } from "../ui/index.ts";

interface CaseResultProps {
  readonly chainId: CourtChainId;
  readonly figures: Extract<CaseFigures, { kind: "pending" | "result" }>;
}

/** What a juror gained or lost in a closed case, or that not every seat of the juror's is paid yet. */
export function CaseResult({ chainId, figures }: CaseResultProps) {
  if (figures.kind === "pending") return <>Payout pending</>;
  const eth = withUnit(formatAmountUpTo(figures.eth, 4, true), nativeUnit(chainId).symbol);
  const pnk = withUnit(formatAmountUpTo(figures.pnk, 0, true), stakeTokenId(chainId));
  return (
    <>
      Result:{" "}
      <b className="text-klerosUIComponentsPrimaryText font-semibold">
        {eth}, {pnk}
      </b>
    </>
  );
}
