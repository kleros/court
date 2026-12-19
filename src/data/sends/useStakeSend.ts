import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  baseMoved,
  planStake,
  sendStake,
  stakeInFlight,
  watchStakeReceipt,
  type CourtConfig,
  type StakePlan,
  type StakeSendResult,
  type StakeSession,
  type StakeWatch,
  type StakeWatchResult,
  type StakingRead,
} from "../../core/index.ts";
import { observeSend, type CoreWallet, type SendObserver } from "../../wallet/index.ts";
import { queryKey, type QueryKind } from "../queryKeys.ts";
import { useServices } from "../ServicesProvider.tsx";
import { markResult, nextMark, type StakingAnswer } from "./freshness.ts";
import { deliver, sendProgress, startSend, type StakeResultCode } from "./outcomes.ts";
import { unreachable } from "./unreachable.ts";

/** One press of a stake-family control. */
export interface StakePress {
  /** The pressing surface's origin (useSendOrigin). */
  readonly origin: string;
  /** The fresh read the surface shows: the plan is made from it, never from a later one. */
  readonly read: StakingRead;
  readonly court: bigint;
  /** The absolute stake to set. */
  readonly value: bigint;
  /** The stake window's change, typed on the stake `read` shows: the send is refused when that stake moved (core
   * baseMoved). Unstake All sends 0 whatever the stake is now. */
  readonly typedOnBase: boolean;
  /** The court's name as the surface shows it, for the result's label. */
  readonly label: string;
}

/**
 * A press: started, with an entry (the attempt can still end before any wallet request), or refused before anything
 * started, with no entry: a wallet request is open or a send is in flight for this chain and account, or the read the
 * surface shows blocks this value.
 */
export type PressStart = { readonly ok: boolean };

/** The kinds a stake changes for its chain and account: every court's staking read and the balances. */
const CHANGED_KINDS: readonly QueryKind[] = [
  "staking",
  "juror",
  "court-stake",
  "pnk-balance",
  "native-balance",
  "tokens",
];

/** The code of a send's result: every StakeSendError has one, so a new error value fails the build here. */
function sendCode(result: StakeSendResult, plan: StakePlan): StakeResultCode {
  if (result.ok) return result.outcome;
  switch (result.error) {
    case "failed":
    case "wallet-error":
      return "failed";
    case "in-flight":
      return "in-flight";
    case "wrong-account":
      return "wrong-account";
    // Core refused the plan before reading anything: nothing sent.
    case "invalid-plan":
    case "read-failed":
      return "read-failed";
    // Nothing sent. A change typed on a base that moved since (core baseMoved) asks again on the new base, whether the
    // fresh check blocks it or decides it otherwise. With the base equal, staking opening or pausing is the fresh
    // check's own result: blocked, or changed by its queued flag.
    case "blocked":
      return result.state?.ok && baseMoved(plan, result.state.read) ? "base-changed" : "blocked";
    case "state-changed":
      return result.state?.ok && baseMoved(plan, result.state.read) ? "base-changed" : "changed";
    case "wrong-chain":
      return "wrong-chain";
    case "rejected":
      return "rejected";
    case "wallet-timeout":
      return result.queueEnd === undefined ? "timeout-read" : "timeout-request";
    case "reverted":
      return "reverted";
    case "pending":
      return result.hash === undefined ? "pending-nohash" : "pending-hash";
    default:
      return unreachable(result.error);
  }
}

/** The code of a late receipt's result; none for a watch core refused, which leaves the earlier result shown. */
function watchCode(result: StakeWatchResult): StakeResultCode | undefined {
  if (result.ok) return result.outcome;
  const { error } = result;
  switch (error) {
    case "reverted":
      return "reverted";
    case "pending":
      return "pending-hash";
    case "invalid-watch":
      return undefined;
    default:
      return unreachable(error);
  }
}

interface PressContext {
  readonly client: QueryClient;
  readonly config: CourtConfig;
  readonly session: StakeSession;
  readonly wallet: CoreWallet;
}

/**
 * After every result of a press: its fresh state becomes the subject's staking read for the court, and every
 * read a stake changes for that chain and account is read again. Reads begun before the result are cancelled first,
 * so the answers that follow started after it; an answer older than the result's receipt or fresh state never counts
 * as fresh. Only the press's own chain and account are touched.
 */
async function refresh(
  { client }: PressContext,
  plan: StakePlan,
  result: { readonly state?: StakeSendResult["state"]; readonly receiptBlock?: bigint },
): Promise<void> {
  const prefix = (kind: QueryKind) => queryKey(kind, plan.chainId, plan.account);
  await Promise.all(CHANGED_KINDS.map((kind) => client.cancelQueries({ queryKey: prefix(kind) })));
  markResult(client, plan.chainId, plan.account, {
    receiptBlock: result.receiptBlock,
    stateBlock: result.state?.ok ? result.state.read.blockNumber : undefined,
  });
  if (result.state?.ok) {
    // With a receipt the state counts as fresh by its block; without one it was read before the result, so it shows
    // until the read again lands but never counts as fresh.
    const answer: StakingAnswer = {
      read: result.state.read,
      started: result.receiptBlock === undefined ? 0 : nextMark(),
    };
    client.setQueryData(queryKey("staking", plan.chainId, plan.account, plan.court), answer);
  }
  for (const kind of CHANGED_KINDS) void client.invalidateQueries({ queryKey: prefix(kind) });
}

/**
 * Follows a transaction the send could not follow to its end, on the same entry: after `wallet-timeout`, the
 * wallet's late answer, then its receipt as the send would, then once a minute with no end; after a `pending` with a
 * hash, straight to once a minute. Each result shows as it comes and refreshes as an on-time one.
 */
async function watchLate(
  context: PressContext,
  id: string,
  plan: StakePlan,
  watch: Omit<StakeWatch, "after" | "hash">,
  start: { readonly hash: `0x${string}`; readonly after: StakeWatch["after"] },
): Promise<void> {
  let after = start.after;
  for (;;) {
    const result = await watchStakeReceipt(context.session, context.config, { ...watch, hash: start.hash, after });
    const code = watchCode(result);
    if (code === undefined) return;
    deliver(id, { code }, { account: context.wallet.account, hash: start.hash });
    await refresh(context, plan, result.ok || result.error === "reverted" ? { receiptBlock: result.blockNumber } : {});
    if (result.ok || result.error !== "pending") return;
    after = "pending";
  }
}

/** The rest of a press after core's send started: its progress, its result, its late outcome. */
async function follow(
  context: PressContext,
  id: string,
  plan: StakePlan,
  observer: SendObserver,
  sending: Promise<StakeSendResult>,
): Promise<void> {
  let lateAnswer: ((hash: `0x${string}` | undefined) => void) | undefined;
  let answered: { readonly hash?: `0x${string}` } | undefined;
  const stop = observer.subscribe((event) => {
    if (event.kind === "opened") sendProgress(id, "wallet");
    if (event.kind !== "answered") return;
    answered = event;
    if (lateAnswer !== undefined) lateAnswer(event.hash);
    else if (event.hash !== undefined) sendProgress(id, "confirming", event.hash);
  });
  const result = await sending;
  const code = sendCode(result, plan);
  deliver(
    id,
    { code },
    {
      account: context.wallet.account,
      hash: result.hash,
    },
  );
  await refresh(context, plan, { state: result.state, receiptBlock: result.blockNumber });
  const watch = { chainId: plan.chainId, account: plan.account, court: plan.court, value: plan.value };
  if (!result.ok && result.queueEnd !== undefined && result.error === "pending" && result.hash !== undefined) {
    stop();
    await watchLate(
      context,
      id,
      plan,
      { ...watch, queueEnd: result.queueEnd },
      { hash: result.hash, after: "pending" },
    );
    return;
  }
  if (result.ok || result.error !== "wallet-timeout" || result.queueEnd === undefined) {
    stop();
    return;
  }
  // The request is still open in the wallet: its answer, whenever it comes (it may have come already). A late
  // rejection or error settles nothing here: the wallet's mark clears and the result shown stays.
  const queueEnd = result.queueEnd;
  const hash = await new Promise<`0x${string}` | undefined>((resolve) => {
    if (answered === undefined) lateAnswer = resolve;
    else resolve(answered.hash);
  });
  stop();
  if (hash === undefined) {
    // Something answered for the wallet (a relayer's id, say): what it did can only show in the figures.
    deliver(id, { code: "pending-nohash" }, { account: context.wallet.account });
    await refresh(context, plan, {});
    return;
  }
  deliver(id, { code: "late-waiting" }, { account: context.wallet.account, hash });
  await watchLate(context, id, plan, { ...watch, queueEnd }, { hash, after: "wallet-timeout" });
}

/**
 * The stake family's one send: a press plans from the read its surface shows and sends through core with the
 * press's own observer. Nothing is sent, and no entry made, while a wallet request is open or a send is in flight for
 * the chain and account: disabled controls are not the only guard, because after a wallet-timeout core's lock is free
 * while the wallet still holds the request.
 */
export function useStakeSend(): { readonly press: (request: StakePress) => PressStart } {
  const services = useServices();
  const client = useQueryClient();
  const press = useCallback(
    (request: StakePress): PressStart => {
      const { chainId, account } = request.read;
      if (
        services.wallet.hasOpenRequest(chainId, account) ||
        stakeInFlight(services.stake, chainId, account) !== undefined
      )
        return { ok: false };
      const planned = planStake(request.read, request.court, request.value, { base: request.typedOnBase });
      if (!planned.ok) return { ok: false };
      const { plan } = planned;
      const context = { client, config: services.config, session: services.stake, wallet: services.wallet };
      const observer = observeSend(services.wallet);
      // Core takes its lock as the send starts, so the entry's listeners (the disabled rule) already see it.
      const sending = sendStake(services.stake, services.config, observer.wallet, plan);
      const id = startSend({
        family: "stake",
        origin: request.origin,
        chainId,
        account,
        court: request.court,
        label: request.label,
        value: request.value,
        ...(plan.base === undefined ? {} : { base: plan.base }),
      });
      void follow(context, id, plan, observer, sending);
      return { ok: true };
    },
    [client, services],
  );
  return { press };
}
