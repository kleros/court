import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from "viem";
import { klerosLiquidAbi } from "./abis.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { readSubcourt, type Subcourt } from "./courts.ts";
import { Period, readDispute, showPassPeriod, type Dispute } from "./dispute.ts";
import {
  locked,
  stakeInFlight,
  waitForReceipt,
  type Progress,
  type StakeInFlight,
  type StakeReceipt,
  type StakeSession,
  type StakeWallet,
} from "./staking-send.ts";
import { callWallet, chainCheck, walletAccount, within, type WalletError } from "./vote.ts";

/**
 * The case header's Pass Period and Execute Ruling sends (KlerosLiquid passPeriod(id) and executeRuling(id)): a plan
 * (no wallet), then the send, every outcome a value (P2). The session, the lock and the receipt watch are
 * core/staking-send.ts's (one StakeSession per page serves the stake, token and period sends; every one of them holds
 * the one lock of its chain and account, so a second send there is `in-flight` and sends nothing until the first
 * ends); the wallet interface, the bounded wallet call and the chain check are core/vote.ts's.
 *
 * - planPeriodAction: master's header rule (src/containers/case.js:82-95, :177-200; core/dispute.ts showPassPeriod):
 *   in the execution period, not ruled = Execute Ruling; in periods 0-3, Pass Period once more than an hour has passed
 *   since the period's end; ruled = no button.
 * - sendPeriodAction, in order: the plan's account is the wallet's; the lock; a fresh disputes(id) (and, for Pass
 *   Period, getSubcourt(court).timesPerPeriod of the dispute's court now) right before any wallet request: a period,
 *   period start or ruled flag other than the plan's = `state-changed`, master's rule now false (Pass Period: the
 *   court's period length changed) = `not-due`, nothing sent either way; the wallet's chain right before the request;
 *   the transaction; its receipt, watched until confirmTimeoutMs (none = `pending`, check again; status 0 =
 *   `reverted`); then the outcome at the receipt's block from disputes(id): `advanced` (Pass Period: a later period
 *   than the plan's), `ruled` (Execute Ruling: ruled), else `unknown` with the receipt; then disputes(id) again at the
 *   latest block (D-33). A failed re-read is a value next to the outcome.
 *
 * Exports and the screens that use them (spec):
 * - planPeriodAction, PeriodPlanRequest, PeriodPlan, PeriodPlanResult, PeriodAction: the header's Pass Period and
 *   Execute Ruling buttons (06.4.3-4).
 * - sendPeriodAction, PeriodSendResult, PeriodSendError, PeriodOutcome, DisputeReadResult: their sends and result
 *   text (P2).
 * - periodActionInFlight: the buttons' lock and progress: the send in flight for a chain and account, whatever its
 *   action (StakeInFlight.action and disputeId name it).
 */

export type PeriodAction = "pass-period" | "execute-ruling";

export interface PeriodPlanRequest {
  readonly chainId: CourtChainId;
  /** The connected account (any letter case). */
  readonly account: string;
  readonly disputeId: bigint;
  /** readDispute. */
  readonly dispute: Pick<Dispute, "period" | "lastPeriodChange" | "ruled">;
  /** readSubcourt(dispute.subcourtID).timesPerPeriod. */
  readonly timesPerPeriod: Subcourt["timesPerPeriod"];
  /** The page's clock, ms since the epoch. */
  readonly nowMs: number;
}

export interface PeriodPlan {
  readonly chainId: CourtChainId;
  /** EIP-55. */
  readonly account: Address;
  readonly disputeId: bigint;
  readonly action: PeriodAction;
  /** The dispute's period and period start as planned; the send sends nothing when the fresh read differs. */
  readonly period: number;
  readonly lastPeriodChange: bigint;
}

export type PeriodPlanResult =
  | { readonly ok: true; readonly plan: PeriodPlan }
  | {
      readonly ok: false;
      /** `ruled`: the ruling is executed (master shows Resolved); `not-due`: master's rule shows no button yet;
       * `invalid-request`: not a request this function can read. */
      readonly error: "ruled" | "not-due" | "invalid-request";
    };

const isUint = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;
const isPeriod = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= Period.evidence && value <= Period.execution;

/** The button master's header shows for this dispute now (see the module comment). Never throws. */
export function planPeriodAction(request: PeriodPlanRequest): PeriodPlanResult {
  try {
    const { chainId, account, disputeId, dispute, timesPerPeriod, nowMs } = request;
    if (
      typeof chainId !== "number" ||
      !isCourtChainId(chainId) ||
      typeof account !== "string" ||
      !isAddress(account, { strict: false }) ||
      !isUint(disputeId) ||
      typeof nowMs !== "number" ||
      !Number.isFinite(nowMs)
    )
      return { ok: false, error: "invalid-request" };
    const { period, lastPeriodChange, ruled } = dispute;
    if (!isPeriod(period) || !isUint(lastPeriodChange) || typeof ruled !== "boolean")
      return { ok: false, error: "invalid-request" };
    if (ruled) return { ok: false, error: "ruled" };
    const plan = (action: PeriodAction): PeriodPlanResult => ({
      ok: true,
      plan: { chainId, account: getAddress(account), disputeId, action, period, lastPeriodChange },
    });
    if (period === Period.execution) return plan("execute-ruling");
    const times: unknown[] = Array.isArray(timesPerPeriod) ? [...(timesPerPeriod as readonly unknown[])] : [];
    if (times.length !== 4 || !times.every(isUint)) return { ok: false, error: "invalid-request" };
    const length = times as unknown as Subcourt["timesPerPeriod"];
    return showPassPeriod({ period, lastPeriodChange, ruled }, length, nowMs)
      ? plan("pass-period")
      : { ok: false, error: "not-due" };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

/** The send in flight for this chain and account, if any, whatever its action: the same value as stakeInFlight (one
 * lock for every staking, token and period send). */
export function periodActionInFlight(
  session: StakeSession,
  chainId: unknown,
  account: unknown,
): StakeInFlight | undefined {
  return stakeInFlight(session, chainId, account);
}

/** A receipt with status 1: `advanced` (Pass Period: the dispute is in a later period at the receipt's block),
 * `ruled` (Execute Ruling: ruled at the receipt's block), else `unknown`. */
export type PeriodOutcome = "advanced" | "ruled" | "unknown";

export type PeriodSendError =
  | "invalid-plan"
  /** A send for this chain and account is in flight, of any action (periodActionInFlight): nothing sent. */
  | "in-flight"
  /** The wallet's account is not the plan's: plan again. */
  | "wrong-account"
  /** The fresh read failed: nothing sent. */
  | "read-failed"
  /** The fresh read differs from the plan (another send moved the period or executed the ruling): nothing sent. */
  | "state-changed"
  /** Master's rule shows no Pass Period button on the fresh read: nothing sent. */
  | "not-due"
  /** The wallet is on another chain: nothing sent. */
  | "wrong-chain"
  | WalletError
  /** The receipt has status 0. */
  | "reverted"
  /** No receipt within confirmTimeoutMs, or the wallet answered with something that is not a transaction hash: check
   * again later. */
  | "pending"
  /** An unexpected failure. */
  | "failed";

/** disputes(id) as read, or a failed read. */
export type DisputeReadResult = { readonly ok: true; readonly dispute: Dispute } | { readonly ok: false };

export type PeriodSendResult =
  | {
      readonly ok: true;
      readonly outcome: PeriodOutcome;
      readonly hash: Hex;
      /** The receipt's block. */
      readonly blockNumber: bigint;
      /** disputes(id) at the receipt's block, when it could be read. */
      readonly after?: Dispute;
      /** `unknown`: the receipt. */
      readonly receipt?: StakeReceipt;
      /** disputes(id) after the outcome (D-33). */
      readonly state: DisputeReadResult;
    }
  | {
      readonly ok: false;
      readonly error: PeriodSendError;
      readonly hash?: Hex;
      /** `reverted`: the receipt's block. */
      readonly blockNumber?: bigint;
      /** The fresh read (before the request) or the re-read after it. */
      readonly state?: DisputeReadResult;
    };

/** A copy of the plan's fields, each read once; undefined for anything that is not a plan. */
function readPlan(value: unknown): PeriodPlan | undefined {
  try {
    if (typeof value !== "object" || value === null) return undefined;
    const { chainId, account, disputeId, action, period, lastPeriodChange } = value as Record<string, unknown>;
    if (
      typeof chainId !== "number" ||
      !isCourtChainId(chainId) ||
      typeof account !== "string" ||
      !isAddress(account, { strict: false }) ||
      !isUint(disputeId) ||
      (action !== "pass-period" && action !== "execute-ruling") ||
      !isPeriod(period) ||
      !isUint(lastPeriodChange) ||
      (action === "execute-ruling") !== (period === Period.execution)
    )
      return undefined;
    return { chainId, account: getAddress(account), disputeId, action, period, lastPeriodChange };
  } catch {
    return undefined;
  }
}

const HASH = /^0x[0-9a-fA-F]{64}$/;

async function readState(config: CourtConfig, chainId: CourtChainId, disputeId: bigint): Promise<DisputeReadResult> {
  try {
    return { ok: true, dispute: await readDispute(config, chainId, disputeId) };
  } catch {
    return { ok: false };
  }
}

type Checked =
  | { readonly ok: true; readonly state: DisputeReadResult }
  | {
      readonly ok: false;
      readonly error: "read-failed" | "state-changed" | "not-due";
      readonly state: DisputeReadResult;
    };

/** The fresh read and master's rule on it, right before the wallet request. */
async function freshCheck(session: StakeSession, config: CourtConfig, plan: PeriodPlan): Promise<Checked> {
  const state = await readState(config, plan.chainId, plan.disputeId);
  if (!state.ok) return { ok: false, error: "read-failed", state };
  const { dispute } = state;
  if (dispute.ruled || dispute.period !== plan.period || dispute.lastPeriodChange !== plan.lastPeriodChange)
    return { ok: false, error: "state-changed", state };
  if (plan.action === "execute-ruling") return { ok: true, state };
  let times: Subcourt["timesPerPeriod"];
  try {
    times = (await readSubcourt(config, plan.chainId, dispute.subcourtID)).timesPerPeriod;
  } catch {
    return { ok: false, error: "read-failed", state };
  }
  return showPassPeriod(dispute, times, session.clock.now())
    ? { ok: true, state }
    : { ok: false, error: "not-due", state };
}

type Requested =
  | { readonly ok: true; readonly answer: string; readonly hash?: Hex }
  | { readonly ok: false; readonly error: WalletError | "wrong-chain" };

/** The wallet's chain right before the request, then passPeriod(id) or executeRuling(id) from the plan's account. */
async function request(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  plan: PeriodPlan,
  update: Progress["update"],
): Promise<Requested> {
  update("wallet");
  const chainError = await chainCheck(session, wallet, plan.chainId);
  if (chainError !== undefined) return { ok: false, error: chainError };
  const data = encodeFunctionData({
    abi: klerosLiquidAbi,
    functionName: plan.action === "pass-period" ? "passPeriod" : "executeRuling",
    args: [plan.disputeId],
  });
  const to = contractAddress(config, plan.chainId, "klerosLiquid");
  const sent = await callWallet(session, () =>
    wallet.sendTransaction({ account: plan.account, chainId: plan.chainId, to, data }),
  );
  if (!sent.ok) return { ok: false, error: sent.error };
  const answer = typeof sent.value === "string" ? sent.value : String(sent.value);
  return HASH.test(answer) ? { ok: true, answer, hash: answer as Hex } : { ok: true, answer };
}

/** The outcome at the receipt's block (see PeriodOutcome); undefined when disputes(id) could not be read there. */
async function outcomeAt(
  config: CourtConfig,
  plan: PeriodPlan,
  blockNumber: bigint,
): Promise<{ outcome: PeriodOutcome; after: Dispute } | undefined> {
  try {
    const after = await readDispute(config, plan.chainId, plan.disputeId, { blockNumber });
    const done = plan.action === "pass-period" ? after.period > plan.period : after.ruled;
    return { outcome: done ? (plan.action === "pass-period" ? "advanced" : "ruled") : "unknown", after };
  } catch {
    return undefined;
  }
}

/** Sends a plan (see the module comment). Never rejects; the lock is released on every outcome. */
export async function sendPeriodAction(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  value: PeriodPlan,
): Promise<PeriodSendResult> {
  const plan = readPlan(value);
  if (plan === undefined) return { ok: false, error: "invalid-plan" };
  return locked<PeriodSendResult>(
    session,
    plan.chainId,
    plan.account,
    plan.action,
    [],
    async ({ update, hashes }) => {
      if (walletAccount(wallet) !== plan.account) return { ok: false, error: "wrong-account" };
      const checked = await freshCheck(session, config, plan);
      if (!checked.ok) return { ok: false, error: checked.error, state: checked.state };
      const requested = await request(session, config, wallet, plan, update);
      if (!requested.ok) return { ok: false, error: requested.error };
      hashes.push(requested.answer);
      update("confirming");
      if (requested.hash === undefined)
        return { ok: false, error: "pending", state: await readState(config, plan.chainId, plan.disputeId) };
      const { hash } = requested;
      const deadline = session.clock.now() + session.timing.confirmTimeoutMs;
      const receipt = await waitForReceipt(session, config, plan.chainId, hash, deadline);
      if (receipt === undefined)
        return { ok: false, error: "pending", hash, state: await readState(config, plan.chainId, plan.disputeId) };
      const { blockNumber } = receipt;
      if (receipt.status === "0x0")
        return {
          ok: false,
          error: "reverted",
          hash,
          blockNumber,
          state: await readState(config, plan.chainId, plan.disputeId),
        };
      const found =
        receipt.status === "0x1"
          ? await within(
              session,
              Math.max(deadline - session.clock.now(), session.timing.pollIntervalMs),
              outcomeAt(config, plan, blockNumber),
            )
          : undefined;
      const state = await readState(config, plan.chainId, plan.disputeId);
      if (found === undefined) return { ok: true, outcome: "unknown", hash, blockNumber, receipt, state };
      return found.outcome === "unknown"
        ? { ok: true, outcome: "unknown", hash, blockNumber, after: found.after, receipt, state }
        : { ok: true, outcome: found.outcome, hash, blockNumber, after: found.after, state };
    },
    () => ({ ok: false, error: "in-flight" }),
    () => ({ ok: false, error: "failed" }),
    plan.disputeId,
  );
}
