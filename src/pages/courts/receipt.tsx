import {
  dismissResult,
  stakeLabel,
  stakeResultWords,
  type SendEntry,
  type SendResult,
  type StakeWordsFormat,
} from "../../data/index.ts";
import { ClosableAlert, shortenAddress, TxLink } from "../../ui/index.ts";
import { exactWithUnit, requestedChange, splitSentence } from "./stakeWindowWords.ts";

/**
 * One press's result as the stake window and Unstake All's window show it: the label, the words, and the lines the
 * alert cannot hold, with its own Close.
 */
export function Receipt({
  entry,
  result,
  unit,
  switchLine,
  onClosed,
}: {
  readonly entry: SendEntry;
  readonly result: SendResult;
  readonly unit: string;
  /** The answer of the last switch, under the wrong-chain result. */
  readonly switchLine: string | undefined;
  /** Runs after the juror closed the result: Unstake All's window closes with it when the result is all it shows. */
  readonly onClosed?: () => void;
}) {
  const format: StakeWordsFormat = { amount: (value) => exactWithUnit(value, unit), account: shortenAddress };
  const words = stakeResultWords(entry, result, "origin", format);
  const { title: first, msg } = splitSentence(words.text);
  // The change the juror asked for tells the result apart from the field's next request; a success names the stake.
  // Unstake All carries no base: its request is the question it answered.
  const change =
    entry.base !== undefined && words.tone !== "success" && result.code !== "wrong-chain"
      ? entry.value - entry.base
      : undefined;
  const hash = words.transaction ? entry.hash : undefined;
  const lines = change !== undefined || hash !== undefined || switchLine !== undefined;
  return (
    <ClosableAlert
      variant={words.tone}
      title={first}
      {...(msg === undefined ? {} : { msg })}
      label={stakeLabel(entry, result, format)}
      role={words.tone === "success" || words.tone === "info" ? "status" : "alert"}
      onClose={() => {
        dismissResult(entry.id);
        onClosed?.();
      }}
    >
      {lines ? (
        <>
          {change === undefined ? null : <p>{requestedChange(change, unit)}</p>}
          {hash === undefined ? null : (
            <p>
              Transaction <TxLink chainId={entry.chainId} hash={hash} />
            </p>
          )}
          {switchLine === undefined ? null : <p className="text-klerosUIComponentsError">{switchLine}</p>}
        </>
      ) : undefined}
    </ClosableAlert>
  );
}
