import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  planPeriodAction,
  readVoteReceipt,
  sendPeriodAction,
  stakeInFlight,
  type Dispute,
  type PeriodPlan,
  type StakeWallet,
  type Subcourt,
} from "../../core/index.ts";
import { isUserRejection, observeSend } from "../../wallet/index.ts";
import { readCaseAgain, type CaseSnapshot } from "../caseReads.ts";
import { readCaseListsAgain } from "../dashboardReads.ts";
import { queryKey } from "../queryKeys.ts";
import type { Services } from "../services.ts";
import { useServices } from "../ServicesProvider.tsx";
import { deliverPeriod, isPeriodRunning, reportPeriod, startPeriod, type PeriodResultCode } from "./periodOutcomes.ts";
import { periodResultCode } from "./periodWords.ts";

/** One press of Pass Period or Execute Ruling. */
interface PeriodPress {
  /** The case as the page shows it. */
  readonly snapshot: CaseSnapshot;
  /** The period lengths of its court; undefined in the last period, for which the page reads none. */
  readonly lengths: Subcourt["timesPerPeriod"] | undefined;
  readonly account: `0x${string}`;
}

/** Core looks at no length in the last period. */
const NO_LENGTHS = [0n, 0n, 0n, 0n] as const;

/** How many times the case is read again, core's poll interval apart, while the page still shows the pressed state. */
const BEHIND_READ_RETRIES = 3;

/** How often the receipt of a transaction that outlasted its send is asked for. */
const LATE_RECEIPT_MS = 60_000;

/** Whether the case is past the state it was pressed in. An earlier state is one of a node that is behind. */
const isPast = ({ ruled, lastPeriodChange }: Dispute, plan: PeriodPlan) =>
  plan.action === "execute-ruling" ? ruled : lastPeriodChange > plan.lastPeriodChange;

/** Reads the case until the page shows it past the pressed state, because a node can be behind; whether it does. */
async function readUntilPast(
  { stake }: Services,
  client: QueryClient,
  snapshot: CaseSnapshot,
  plan: PeriodPlan,
): Promise<boolean> {
  for (let retry = 0; ; retry += 1) {
    const newest = await readCaseAgain(client, snapshot);
    if (newest !== undefined && isPast(newest.dispute, plan)) return true;
    if (retry === BEHIND_READ_RETRIES) return false;
    await stake.clock.sleep(stake.timing.pollIntervalMs);
  }
}

/** Reads again what the button stands on: the case, and after `not-due` the lengths, which the court can change. */
function readAgain(client: QueryClient, snapshot: CaseSnapshot, code: PeriodResultCode): void {
  void readCaseAgain(client, snapshot);
  if (code !== "not-due") return;
  const { chainId, dispute } = snapshot;
  void client.invalidateQueries({ queryKey: queryKey("period-lengths", chainId, undefined, dispute.subcourtID) });
}

/** A press from core's send to its last result, whether or not its page is still open. */
async function follow(
  client: QueryClient,
  services: Services,
  snapshot: CaseSnapshot,
  plan: PeriodPlan,
): Promise<void> {
  const { config, stake, wallet } = services;
  const { chainId, account, disputeId } = plan;
  const observer = observeSend(wallet);
  /** The transaction request of this press, as the wallet has it. */
  const request: { hasOpened: boolean; answer?: Promise<unknown>; hash?: `0x${string}` } = { hasOpened: false };
  const pressWallet: StakeWallet = {
    get account() {
      return observer.wallet.account;
    },
    getChainId: () => observer.wallet.getChainId(),
    sendTransaction(transaction) {
      request.answer = observer.wallet.sendTransaction(transaction);
      return request.answer;
    },
  };
  const sending = sendPeriodAction(stake, config, pressWallet, plan);
  // Core holds its lock by now, so the controls that hear of the entry find it.
  const id = startPeriod({ chainId, account, disputeId });
  observer.subscribe((event) => {
    if (event.kind === "opened") {
      request.hasOpened = true;
      reportPeriod(id, { progress: "wallet" });
    }
    if (event.kind === "answered" && event.hash !== undefined) {
      request.hash = event.hash;
      reportPeriod(id, { progress: "confirming", hash: event.hash });
    }
  });
  const tell = (code: PeriodResultCode) => {
    deliverPeriod(id, code, wallet.account);
    if (code === "advanced" || code === "ruled") readCaseListsAgain(client, chainId, account);
  };
  const tellAndRead = (code: PeriodResultCode) => {
    tell(code);
    readAgain(client, snapshot, code);
  };

  const result = await sending;
  request.hash ??= result.hash;
  // Core let its lock go, so the controls it held hear of it now, before the case is read for its new state.
  reportPeriod(id, { hash: request.hash });
  const sawPast =
    (result.ok && result.outcome !== "unknown") || (result.state?.ok === true && isPast(result.state.dispute, plan));
  let code = periodResultCode(result, request.hasOpened);
  // The check met a node that is behind the page: the case did not change.
  if (code === "state-changed" && !sawPast) code = "not-checked";
  if (sawPast) {
    // The sentence comes with the page's new state.
    await readUntilPast(services, client, snapshot, plan);
    tell(code);
  } else tellAndRead(code);

  if (code === "timeout-request" && request.answer !== undefined) {
    // The request is still open in the wallet: its answer counts whenever it comes.
    code = await request.answer.then(
      () => (request.hash === undefined ? "not-told" : "late"),
      (error: unknown) => (isUserRejection(error) ? "rejected" : "not-told"),
    );
    tellAndRead(code);
  }
  if ((code !== "pending" && code !== "late") || request.hash === undefined) return;
  let receipt: Awaited<ReturnType<typeof readVoteReceipt>> = "unknown";
  while (receipt === "unknown") {
    await stake.clock.sleep(LATE_RECEIPT_MS);
    receipt = await readVoteReceipt(config, chainId, request.hash);
  }
  if (receipt === "reverted") {
    tellAndRead("reverted");
    return;
  }
  const isDone = await readUntilPast(services, client, snapshot, plan);
  const done = plan.action === "pass-period" ? "advanced" : "ruled";
  tell(isDone ? done : "unknown");
}

/**
 * The send of Pass Period and Execute Ruling: a press plans on the state its page shows and sends through core. Nothing
 * is sent, and no entry made, while a wallet request is open or a send is in flight for the chain and account, or while
 * the case's last press has no result yet. Core's lock alone does not say so: it is free after a wallet-timeout while
 * the wallet still holds the request, and after a send while the page still shows the state it was pressed in.
 */
export function usePeriodSend(): { readonly press: (request: PeriodPress) => void } {
  const services = useServices();
  const client = useQueryClient();
  const press = useCallback(
    ({ snapshot, lengths = NO_LENGTHS, account }: PeriodPress) => {
      const { chainId, disputeId, dispute } = snapshot;
      const subject = { chainId, account, disputeId };
      if (
        services.wallet.hasOpenRequest(chainId, account) ||
        stakeInFlight(services.stake, chainId, account) !== undefined ||
        isPeriodRunning(subject)
      )
        return;
      const planned = planPeriodAction({
        ...subject,
        dispute,
        timesPerPeriod: lengths,
        nowMs: Date.now(),
      });
      if (planned.ok) void follow(client, services, snapshot, planned.plan);
      else {
        // The device's clock was set back while the button stood.
        deliverPeriod(startPeriod(subject), "not-due", services.wallet.account);
        readAgain(client, snapshot, "not-due");
      }
    },
    [client, services],
  );
  return { press };
}
