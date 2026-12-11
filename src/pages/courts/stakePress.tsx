import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { stakePressAction } from "../../core/index.ts";
import { showsFailure, useTokens, type ReadSubject } from "../../data/index.ts";
import { paths } from "../../routing/index.ts";
import { Button, FailedFigure } from "../../ui/index.ts";

/** The chain whose Stake press is decided by the account's tokens (stakePressAction): Gnosis. */
const GNOSIS = 100;
const TOKENS_FAILED = "Your token balances could not load.";

/** One Stake control: its button, and the line under it after a failed press. */
export interface StakeControl {
  readonly button: ReactNode;
  /** Once Stake was pressed while the token read had failed: the failure with its Retry, for under this Stake. */
  readonly failure: ReactNode;
}

/**
 * A Stake control's press. On Gnosis it waits for the account's token balances and decides by them: any stPNK opens the
 * stake window; xPNK and no stPNK, or no PNK at all, go to the Tokens page and never reach a send. A press while the
 * read failed opens nothing and shows its failure under this Stake. Elsewhere no token read is made: the press opens
 * the window.
 */
export function useStakePress(subject: ReadSubject, open: () => void): StakeControl {
  const navigate = useNavigate();
  const gnosis = subject.chainId === GNOSIS;
  const tokens = useTokens(gnosis ? subject : { chainId: subject.chainId, account: undefined }, TOKENS_FAILED);
  const [pressedFailed, setPressedFailed] = useState(false);
  const read = gnosis ? tokens.data : undefined;
  const failed = gnosis && showsFailure(tokens);
  const isLoading = gnosis && read === undefined && !failed;
  const press = () => {
    // A press while the balances load does nothing: a loading Button still fires its press.
    if (!gnosis) open();
    else if (read?.chainId === GNOSIS) {
      if (stakePressAction(read) === "stake-form") open();
      else void navigate(paths.tokens(subject.chainId));
    } else if (failed) setPressedFailed(true);
  };
  return {
    // Named by aria-label: the library hides a loading Button's text, and its name with it.
    button: <Button text="Stake" aria-label="Stake" isLoading={isLoading} onPress={press} />,
    failure:
      pressedFailed && failed ? (
        <FailedFigure
          sentence
          text={TOKENS_FAILED}
          title={TOKENS_FAILED}
          retryLabel="Retry token balances"
          onRetry={tokens.onRetry}
          className="text-sm"
        />
      ) : null,
  };
}
