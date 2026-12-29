import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  Period,
  prepareVote,
  submitVote,
  unsavedText,
  voteInFlight,
  type VoteCheck,
  type VoteCheckRequest,
  type VoteInFlight,
  type VotePlan,
  type VoteSubmitResult,
  type VoteWallet,
} from "../../core/index.ts";
import { isUserRejection, observeSend } from "../../wallet/index.ts";
import type { CaseSnapshot } from "../caseReads.ts";
import type { Services } from "../services.ts";
import { useServices } from "../ServicesProvider.tsx";
import { holdVotes, readVotesAgain, votesPrefix, type VotesRead } from "../voteReads.ts";
import { unreachable } from "./unreachable.ts";
import type { PressStart } from "./useStakeSend.ts";
import {
  deliverVote,
  forgetUnsavedTexts,
  isEarlierOut,
  isVoteRunning,
  reportVote,
  startVote,
  votesAfter,
  warnVoter,
  type VoteProgress,
  type VoteResultCode,
} from "./voteOutcomes.ts";

/** One press of the button that votes, in the check that shows what it sends. */
export interface VotePress {
  /** The plan the check shows. */
  readonly plan: VotePlan;
  /** The justification box as it is now. */
  readonly text: string;
  /** The case as the page shows it. */
  readonly snapshot: CaseSnapshot;
}

/** How often a running press's phase is read: core has no event for it. */
const PROGRESS_MS = 250;

function progressOf(phase: VoteInFlight["phase"], isRequestOpen: boolean, hasOpened: boolean): VoteProgress {
  switch (phase) {
    case "checking":
    case "signing":
      return phase;
    case "justifying":
      return isRequestOpen ? "signing-text" : "saving-text";
    case "sending":
      return "wallet";
    // Without a transaction request of its own, a press only reads the votes cast from elsewhere.
    case "confirming":
      return hasOpened ? "confirming" : "checking";
    default:
      return unreachable(phase);
  }
}

/**
 * The code of a result. That nothing was sent is told by `hasOpened`, never by the error: whether a transaction request
 * of this press opened in the wallet. `wasEarlierOut`: an earlier transaction could still go through at the press, so the
 * votes do not show which of the two cast them. `read`: the votes after the send saw them cast or its transaction fail;
 * undefined after any other end. `isBehind`: the send's own read of the votes came from a node that is behind.
 */
function resultCode(
  result: VoteSubmitResult,
  { round }: VotePlan,
  {
    hasOpened,
    wasEarlierOut,
    read,
    isBehind,
  }: {
    readonly hasOpened: boolean;
    readonly wasEarlierOut: boolean;
    readonly read: VotesRead | undefined;
    readonly isBehind: boolean;
  },
): VoteResultCode {
  const now = read?.votes === undefined ? undefined : votesAfter(read.votes, round);
  if (result.ok) {
    if (now === "open") return "not-told";
    if (!hasOpened) return "already-cast";
    return wasEarlierOut ? "cast" : "sent";
  }
  switch (result.error) {
    case "reverted":
      if (now === "cast") return "cast";
      return now === "open" && read?.hasFailed === false ? "reverted-open" : "reverted";
    case "wallet-error":
      return hasOpened ? "not-told" : "wallet-error";
    case "wallet-timeout":
      return hasOpened ? "timeout-request" : "timeout";
    // An open vote pressed here never ends in the last six.
    case "failed":
    case "invalid-plan":
    case "check-failed":
    case "in-flight":
    case "invalid-signature":
    case "salt-not-stored":
    case "commit-mismatch":
    case "confirm-again":
    case "no-revealable-value":
      return hasOpened ? "not-told" : "not-prepared";
    case "nothing-to-send":
      return now === "open" ? "not-told" : "already-cast";
    case "state-changed": {
      if (isBehind) return "read-failed";
      const { state } = result;
      return state?.round === round && state.period === Period.vote ? "votes-changed" : "period-ended";
    }
    case "justification-required":
      return "text-too-short";
    case "cast-other-value":
      return now === "open" ? "not-told" : result.error;
    case "rejected":
    case "pending":
    case "wrong-account":
    case "wrong-chain":
    case "read-failed":
      return result.error;
    default:
      return unreachable(result);
  }
}

/** A press from core's send to its last result, whether or not its page is still open. */
async function follow(
  client: QueryClient,
  services: Services,
  id: string,
  { plan, text, snapshot }: VotePress,
): Promise<void> {
  const { vote, config, wallet } = services;
  const { chainId, account, disputeId } = plan;
  const wasEarlierOut = isEarlierOut(plan);
  const observer = observeSend(wallet);
  let hasOpened = false;
  let hash: `0x${string}` | undefined;
  observer.subscribe((event) => {
    if (event.kind === "opened") hasOpened = true;
    if (event.kind === "answered") hash = event.hash;
  });
  let answer: Promise<unknown> | undefined;
  const report = () => {
    const now = voteInFlight(vote, chainId, account, disputeId);
    if (now === undefined) return;
    const progress = progressOf(now.phase, wallet.hasOpenRequest(chainId, account), hasOpened);
    reportVote(id, { progress, unsavedText: now.unsavedText, hash });
    // A vote always goes with a text, and core asks for the transaction once it is known what came of that.
    if (now.phase === "sending" && now.unsavedText === undefined) forgetUnsavedTexts(plan);
  };
  const pressWallet: VoteWallet = {
    get account() {
      return observer.wallet.account;
    },
    // Core reads the chain right before it asks for the transaction: that the text was not saved is on the page by then.
    getChainId() {
      report();
      return observer.wallet.getChainId();
    },
    signMessage: (request) => observer.wallet.signMessage(request),
    sendTransaction(request) {
      answer = observer.wallet.sendTransaction(request);
      return answer;
    },
  };
  const ended = new AbortController();
  void (async () => {
    while (!ended.signal.aborted) {
      report();
      await vote.clock.sleep(PROGRESS_MS, ended.signal);
    }
  })();
  const result = await submitVote(vote, config, pressWallet, plan, text);
  ended.abort();
  warnVoter(chainId, account, result.warnings);
  const lastSave = result.justifications.at(-1)?.result;
  const unsaved = lastSave === undefined ? undefined : unsavedText(lastSave);
  // The wallet is not waited for any more, so the line stops naming its request.
  reportVote(id, { progress: "checking", unsavedText: unsaved, hash });
  if (lastSave?.ok) forgetUnsavedTexts(plan);
  const tell = (code: VoteResultCode) => {
    deliverVote(id, code, { account: wallet.account, hash });
  };
  const isBehind = "state" in result && result.state !== undefined && !holdVotes(client, snapshot, result.state);
  const sawCast = result.ok || result.error === "nothing-to-send" || result.error === "cast-other-value";
  const needsVotes = sawCast || result.error === "reverted";
  const readAgain = () => readVotesAgain(services, client, snapshot, account, sawCast);
  const read = needsVotes ? await readAgain() : undefined;
  tell(resultCode(result, plan, { hasOpened, wasEarlierOut, read, isBehind }));
  if (needsVotes) return;
  void readAgain();
  if (result.error !== "wallet-timeout" || answer === undefined) return;
  // A request that is still open in the wallet: its answer counts whenever it comes.
  const late = await answer.then(
    (): VoteResultCode => (hash === undefined ? "not-told" : "late"),
    (error: unknown): VoteResultCode => (isUserRejection(error) ? "rejected" : "not-told"),
  );
  tell(late);
  void readAgain();
}

/**
 * The one send of a vote in a court without hidden votes. `prepare` checks an answer and asks the wallet for nothing;
 * `press` sends what that check showed. A press is refused, and nothing asked or stored, for a hidden vote, while the
 * wallet holds a request for the chain and account, and while a vote in the same case runs: disabled controls are not
 * the only guard.
 */
export function useVoteSend(): {
  readonly prepare: (request: VoteCheckRequest) => Promise<VoteCheck>;
  readonly press: (request: VotePress) => PressStart;
} {
  const services = useServices();
  const client = useQueryClient();
  const prepare = useCallback(
    async (request: VoteCheckRequest) => {
      const check = await prepareVote(services.vote, services.config, request);
      // The votes on screen are not the chain's any more.
      if (!check.ok && (check.error === "not-voting-period" || check.error === "nothing-to-send"))
        void client.invalidateQueries({ queryKey: votesPrefix(request.state) });
      return check;
    },
    [client, services],
  );
  const press = useCallback(
    (request: VotePress): PressStart => {
      const { action, chainId, account, disputeId, round } = request.plan;
      const subject = { chainId, account, disputeId };
      if (action !== "vote" || services.wallet.hasOpenRequest(chainId, account) || isVoteRunning(subject))
        return { ok: false };
      void follow(client, services, startVote({ ...subject, round }), request);
      return { ok: true };
    },
    [client, services],
  );
  return { prepare, press };
}
