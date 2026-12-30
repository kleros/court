import {
  encodeFunctionData,
  ExecutionRevertedError,
  getAddress,
  isAddress,
  type Address,
  type BaseError,
  type Hex,
} from "viem";
import { getNodeError } from "viem/utils";
import { klerosLiquidAbi } from "./abis.ts";
import { isCourtChainId, type CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { readSubcourt, type Subcourt } from "./courts.ts";
import { Period, readDispute, showPassPeriod, type Dispute } from "./dispute.ts";
import {
  locked,
  waitForReceipt,
  type Progress,
  type StakeReceipt,
  type StakeSession,
  type StakeWallet,
} from "./staking-send.ts";
import { callWallet, chainCheck, walletAccount, within, type WalletError } from "./vote.ts";

/**
 * The case header's Pass Period and Execute Ruling sends (KlerosLiquid passPeriod(id) and executeRuling(id)): a plan
 * (no wallet), then the send, every outcome a value (P2). The session, the lock and the receipt watch are
 * core/staking-send.ts's (one StakeSession per page serves the stake, token, period and claim sends; every one of them
 * holds the one lock of its chain and account, so a second send there is `in-flight` and sends nothing until the first
 * ends); the wallet interface, the bounded wallet call and the chain check are core/vote.ts's.
 *
 * - planPeriodAction: in the execution period, not ruled = Execute Ruling; in periods 0-3, Pass Period by the time rule
 *   (core/dispute.ts showPassPeriod: more than an hour has passed since the period's end); ruled = no plan. It does not
 *   know whether the round's jurors are drawn or what time it is on the chain: the page holds its button back for those.
 * - sendPeriodAction, in order: the lock; the plan's account is the wallet's; a fresh disputes(id) (and, for Pass
 *   Period, getSubcourt(court).timesPerPeriod of the dispute's court now) right before any wallet request: a period,
 *   period start or ruled flag other than the plan's = `state-changed`, the time rule now false (Pass Period: the
 *   court's period length changed) = `not-due`, nothing sent either way; the transaction as an eth_call, because it
 *   would cost its fee and change nothing if the contract refused it: a revert = `pass-refused` or `ruling-refused`,
 *   nothing sent; the wallet's chain right before the request; the transaction; its receipt, watched until
 *   confirmTimeoutMs (none = `pending`, check again; status 0 = `reverted`); then, for status 1, the outcome at the
 *   receipt's block from disputes(id): `advanced` (Pass Period: a later period than the plan's) or `ruled` (Execute
 *   Ruling: ruled); anything else = `unknown` with the receipt; then disputes(id) again at the latest block (D-33). A
 *   failed re-read is a value next to the outcome.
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
      /** `ruled`: the ruling is executed; `not-due`: Pass Period is not due by the time rule; `invalid-request`: not a
       * request this function can read. */
      readonly error: "ruled" | "not-due" | "invalid-request";
    };

const isUint = (value: unknown): value is bigint => typeof value === "bigint" && value >= 0n;
const isPeriod = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= Period.evidence && value <= Period.execution;

/** The send due by the given period, ruled flag and time (see the module comment). Never throws. */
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

/** What a mined transaction came to: with status 1, `advanced` (Pass Period: the dispute is in a later period at the
 * receipt's block) or `ruled` (Execute Ruling: ruled there); `unknown` when neither shows there, the dispute could not
 * be read there, or the status is neither 0 nor 1. */
export type PeriodOutcome = "advanced" | "ruled" | "unknown";

export type PeriodSendError =
  | "invalid-plan"
  /** A send for this chain and account is in flight, of any action (stakeInFlight): nothing sent. */
  | "in-flight"
  /** The wallet's account is not the plan's: plan again. */
  | "wrong-account"
  /** The fresh read failed, or the trial call got no answer of the contract: nothing sent. */
  | "read-failed"
  /** The fresh read differs from the plan (another send moved the period or executed the ruling): nothing sent. */
  | "state-changed"
  /** Pass Period is not due by the time rule on the fresh read: nothing sent. */
  | "not-due"
  /** The contract reverts passPeriod(id) at the latest block: nothing sent. */
  | "pass-refused"
  /** The contract reverts executeRuling(id) at the latest block, as it does when the case's own contract refuses the
   * ruling: nothing sent. */
  | "ruling-refused"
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

/** passPeriod(id) or executeRuling(id) on the chain's KlerosLiquid. */
interface Transaction {
  readonly to: Address;
  readonly data: Hex;
}

type Checked =
  | { readonly ok: true; readonly transaction: Transaction }
  | {
      readonly ok: false;
      readonly error: "read-failed" | "state-changed" | "not-due" | "pass-refused" | "ruling-refused";
      readonly state: DisputeReadResult;
    };

/**
 * The plan's transaction as an eth_call at the latest block; undefined when the contract takes it, which it answers
 * with no data, because neither function returns any. It is not viem's `call`, which goes on to the addresses that a
 * revert can name (ERC-3668), and the case's own contract writes that revert.
 */
async function trialError(
  config: CourtConfig,
  plan: PeriodPlan,
  transaction: Transaction,
): Promise<"read-failed" | "pass-refused" | "ruling-refused" | undefined> {
  try {
    const answer: unknown = await readClient(config, plan.chainId).request({
      method: "eth_call",
      params: [{ from: plan.account, ...transaction }, "latest"],
    });
    return answer === "0x" ? undefined : "read-failed";
  } catch (error) {
    if (!(getNodeError(error as BaseError, {}) instanceof ExecutionRevertedError)) return "read-failed";
    return plan.action === "pass-period" ? "pass-refused" : "ruling-refused";
  }
}

/** The fresh read, the time rule on it and the trial call, right before the wallet request; the transaction to send
 * when all of them pass. */
async function freshCheck(session: StakeSession, config: CourtConfig, plan: PeriodPlan): Promise<Checked> {
  const state = await readState(config, plan.chainId, plan.disputeId);
  if (!state.ok) return { ok: false, error: "read-failed", state };
  const { dispute } = state;
  if (dispute.ruled || dispute.period !== plan.period || dispute.lastPeriodChange !== plan.lastPeriodChange)
    return { ok: false, error: "state-changed", state };
  if (plan.action === "pass-period") {
    let times: Subcourt["timesPerPeriod"];
    try {
      times = (await readSubcourt(config, plan.chainId, dispute.subcourtID)).timesPerPeriod;
    } catch {
      return { ok: false, error: "read-failed", state };
    }
    if (!showPassPeriod(dispute, times, session.clock.now())) return { ok: false, error: "not-due", state };
  }
  const transaction = {
    to: contractAddress(config, plan.chainId, "klerosLiquid"),
    data: encodeFunctionData({
      abi: klerosLiquidAbi,
      functionName: plan.action === "pass-period" ? "passPeriod" : "executeRuling",
      args: [plan.disputeId],
    }),
  };
  const error = await trialError(config, plan, transaction);
  return error === undefined ? { ok: true, transaction } : { ok: false, error, state };
}

type Requested =
  | { readonly ok: true; readonly answer: string; readonly hash?: Hex }
  | { readonly ok: false; readonly error: WalletError | "wrong-chain" };

/** The wallet's chain right before the request, then the transaction from the plan's account. */
async function request(
  session: StakeSession,
  wallet: StakeWallet,
  plan: PeriodPlan,
  transaction: Transaction,
  update: Progress["update"],
): Promise<Requested> {
  update("wallet");
  const chainError = await chainCheck(session, wallet, plan.chainId);
  if (chainError !== undefined) return { ok: false, error: chainError };
  const sent = await callWallet(session, () =>
    wallet.sendTransaction({ account: plan.account, chainId: plan.chainId, ...transaction }),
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
    if (plan.action === "pass-period") return { outcome: after.period > plan.period ? "advanced" : "unknown", after };
    return { outcome: after.ruled ? "ruled" : "unknown", after };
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
    { chainId: plan.chainId, account: plan.account, action: plan.action, courts: [], disputeId: plan.disputeId },
    async ({ update, hashes }) => {
      if (walletAccount(wallet) !== plan.account) return { ok: false, error: "wrong-account" };
      const checked = await freshCheck(session, config, plan);
      if (!checked.ok) return checked;
      const requested = await request(session, wallet, plan, checked.transaction, update);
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
  );
}
