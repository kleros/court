import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from "viem";
import { wrappedPinakionAbi, xPinakionAbi } from "./abis.ts";
import type { CourtChainId } from "./chains.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { SIDE_CHAIN_ID } from "./juror.ts";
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
import { checkConvert, readTokens, type ConvertCheck, type GnosisTokens, type TokenReadResult } from "./tokens.ts";
import { callWallet, chainCheck, walletAccount, type WalletError } from "./vote.ts";

/**
 * The Gnosis token sends: the deposit (xPNK to stPNK, D-49) and Convert (stPNK to xPNK, P18), each a plan (no wallet)
 * then a send, every outcome a value (P2, C14). The session, the lock and the receipt watch are core/staking-send.ts's
 * (one StakeSession per page serves stake, token, period and claim sends; every send, staking, token, period or claim,
 * holds the one lock of its chain and account, so a second send there is `in-flight` and sends nothing until the first
 * ends); the wallet interface, the bounded wallet call and the chain check are core/vote.ts's.
 *
 * - Deposit (C13): the plan's amount is the whole xPNK balance as read. The send, in order: the wallet's account is the
 *   plan's; a fresh readTokens right before the requests (an xPNK balance below the amount = `state-changed`, nothing
 *   sent; above it, the planned amount is sent); when the fresh allowance (xPNK.allowance(account, stPNK)) is below the
 *   amount, xPNK.approve(stPNK, amount), the exact amount and never more, watched until its receipt has status 1, then
 *   readTokens again right before the deposit request (balance or allowance below the amount = `state-changed`);
 *   otherwise the approve step is `skipped` (so a retry after a refused deposit sends only the deposit); then
 *   stPNK.deposit(amount).
 * - Convert: the plan passes checkConvert on the read; the send re-reads and re-checks right before the request (a
 *   failing check = `blocked`, nothing sent) and sends stPNK.withdraw(amount).
 * - Every request: the wallet's chain right before it must be Gnosis (T27#0, T27#2), else `wrong-chain` and nothing
 *   is sent; the receipt is watched until confirmTimeoutMs (none = `pending`, check again; status 0 = `reverted`; any
 *   other status = `unknown` with the receipt). After the last request, readTokens again (D-33); a failed re-read is a
 *   value next to the outcome.
 *
 * Exports and the screens that use them:
 * - planDeposit, DepositPlan, DepositPlanResult: the Gnosis deposit window's Deposit button (05.9; D-49).
 * - sendDeposit: its send; planConvert, ConvertPlan, ConvertPlanResult, sendConvert: the Convert card's button
 *   (08.9.2).
 * - TokenSendResult, TokenSendError, TokenStep, TokenStepName, TokenStepOutcome: their steps and result text (P2).
 * - tokenInFlight, TokenAction: each button's lock and progress (P2, T27#1): the send in flight for a chain and
 *   account, whatever its action (TokenAction names the token sends).
 * Internal to core (core/buy-pnk.ts; not re-exported by core/index.ts): sendStep.
 */

/** The token sends, as StakeInFlight.action names them. */
export type TokenAction = "deposit" | "convert" | "buy-pnk";

/** The send in flight for this chain and account, if any, whatever its action: the same value as stakeInFlight (one
 * lock for every staking, token, period and claim send, C14). */
export function tokenInFlight(session: StakeSession, chainId: unknown, account: unknown): StakeInFlight | undefined {
  return stakeInFlight(session, chainId, account);
}

export type TokenStepName = "approve" | "deposit" | "withdraw" | "swap";

export type TokenStepOutcome =
  /** The approve was not needed: the allowance already covers the amount. */
  | "skipped"
  /** The receipt has status 1. */
  | "confirmed"
  /** The receipt has status 0. */
  | "reverted"
  /** A receipt whose status is neither 0 nor 1 (`receipt`). */
  | "unknown"
  /** No receipt within confirmTimeoutMs, or the wallet answered with something that is not a transaction hash. */
  | "pending"
  /** The wallet is on another chain: nothing sent. */
  | "wrong-chain"
  | WalletError;

export interface TokenStep {
  readonly step: TokenStepName;
  readonly outcome: TokenStepOutcome;
  readonly hash?: Hex;
  readonly blockNumber?: bigint;
  /** `unknown`: the receipt. */
  readonly receipt?: StakeReceipt;
}

export type TokenSendError =
  | "invalid-plan"
  /** A send for this chain and account is in flight, of any action (tokenInFlight): nothing sent. */
  | "in-flight"
  /** The wallet's account is not the plan's: plan again. */
  | "wrong-account"
  /** The fresh read failed: nothing more sent. */
  | "read-failed"
  /** The fresh read no longer supports the plan (deposit: balance or allowance below the amount): nothing more sent. */
  | "state-changed"
  /** Convert: the fresh check fails (`check`): nothing sent. */
  | "blocked"
  /** The failed step's outcome (see `steps`). */
  | Exclude<TokenStepOutcome, "skipped" | "confirmed">
  /** An unexpected failure. */
  | "failed";

export type TokenSendResult =
  | {
      readonly ok: true;
      /** Each step in order, the last one `confirmed`. */
      readonly steps: readonly TokenStep[];
      /** readTokens after the last step (D-33). */
      readonly state: TokenReadResult;
    }
  | {
      readonly ok: false;
      readonly error: TokenSendError;
      /** The steps taken, in order; the last one carries the error when a request was made. */
      readonly steps: readonly TokenStep[];
      /** `blocked`: the fresh check. */
      readonly check?: ConvertCheck;
      /** The fresh read (before a request) or the re-read after the last step. */
      readonly state?: TokenReadResult;
    };

const MAX_UINT256 = (1n << 256n) - 1n;
const HASH = /^0x[0-9a-fA-F]{64}$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

const isAmount = (value: unknown): value is bigint => typeof value === "bigint" && value > 0n && value <= MAX_UINT256;

/**
 * One request: the wallet's chain right before it (T27#2), the transaction from `account`, its hash, then its receipt
 * until confirmTimeoutMs. Callers run it inside `locked`, which turns any throw into `failed`. Internal to core
 * (core/buy-pnk.ts sends the swap with it).
 */
export async function sendStep(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  request: {
    readonly chainId: CourtChainId;
    readonly account: Address;
    readonly step: TokenStepName;
    readonly to: Address;
    readonly data: Hex;
    readonly value?: bigint;
  },
  progress: Progress,
): Promise<TokenStep> {
  const { chainId, account, step, to, data, value } = request;
  progress.update("wallet");
  const chainError = await chainCheck(session, wallet, chainId);
  if (chainError !== undefined) return { step, outcome: chainError };
  const sent = await callWallet(session, () =>
    wallet.sendTransaction(
      value === undefined ? { account, chainId, to, data } : { account, chainId, to, data, value },
    ),
  );
  if (!sent.ok) return { step, outcome: sent.error };
  const answer = typeof sent.value === "string" ? sent.value : String(sent.value);
  progress.hashes.push(answer);
  progress.update("confirming");
  if (!HASH.test(answer)) return { step, outcome: "pending" };
  const hash = answer as Hex;
  const receipt = await waitForReceipt(
    session,
    config,
    chainId,
    hash,
    session.clock.now() + session.timing.confirmTimeoutMs,
  );
  if (receipt === undefined) return { step, outcome: "pending", hash };
  const { blockNumber } = receipt;
  if (receipt.status === "0x1") return { step, outcome: "confirmed", hash, blockNumber };
  if (receipt.status === "0x0") return { step, outcome: "reverted", hash, blockNumber };
  return { step, outcome: "unknown", hash, blockNumber, receipt };
}

/** The error of a step that did not go through. */
const stepError = (step: TokenStep): TokenSendError =>
  step.outcome === "confirmed" || step.outcome === "skipped" ? "failed" : step.outcome;

export interface DepositPlan {
  readonly chainId: typeof SIDE_CHAIN_ID;
  readonly account: Address;
  /** The whole xPNK balance as read (C13). */
  readonly amount: bigint;
  /** The read's allowance was below the amount: an approve request comes first (decided again at send). */
  readonly approve: boolean;
}

export type DepositPlanResult =
  | { readonly ok: true; readonly plan: DepositPlan }
  | {
      readonly ok: false;
      /** `nothing-to-deposit`: the xPNK balance is 0; `invalid-request`: not a Gnosis token read. */
      readonly error: "nothing-to-deposit" | "invalid-request";
    };

/** The deposit of the whole xPNK balance of `read`. Never throws. */
export function planDeposit(read: GnosisTokens): DepositPlanResult {
  try {
    const { chainId, account, balances, allowance } = read;
    const amount = balances.xPNK;
    if (
      chainId !== SIDE_CHAIN_ID ||
      typeof account !== "string" ||
      !isAddress(account, { strict: false }) ||
      typeof amount !== "bigint" ||
      typeof allowance !== "bigint"
    )
      return { ok: false, error: "invalid-request" };
    if (amount <= 0n) return { ok: false, error: "nothing-to-deposit" };
    return { ok: true, plan: { chainId, account: getAddress(account), amount, approve: allowance < amount } };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

/** A copy of an amount plan's fields, each read once; undefined for anything that is not one. */
function readAmountPlan(value: unknown): { account: Address; amount: bigint } | undefined {
  try {
    if (!isPlainObject(value)) return undefined;
    const { chainId, account, amount } = value;
    return chainId === SIDE_CHAIN_ID &&
      typeof account === "string" &&
      isAddress(account, { strict: false }) &&
      isAmount(amount)
      ? { account: getAddress(account), amount }
      : undefined;
  } catch {
    return undefined;
  }
}

/** A fresh Gnosis read, or the failed result to return. */
async function freshGnosis(
  config: CourtConfig,
  account: Address,
): Promise<{ ok: true; read: GnosisTokens; state: TokenReadResult } | { ok: false; state: TokenReadResult }> {
  const state = await readTokens(config, SIDE_CHAIN_ID, account);
  return state.ok && state.read.chainId === SIDE_CHAIN_ID
    ? { ok: true, read: state.read, state }
    : { ok: false, state };
}

/** Sends a deposit plan (see the module comment). Never rejects; the lock is released on every outcome. */
export async function sendDeposit(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  value: DepositPlan,
): Promise<TokenSendResult> {
  const plan = readAmountPlan(value);
  if (plan === undefined) return { ok: false, error: "invalid-plan", steps: [] };
  const { account, amount } = plan;
  return locked<TokenSendResult>(
    session,
    { chainId: SIDE_CHAIN_ID, account, action: "deposit", courts: [] },
    async (progress) => {
      if (walletAccount(wallet) !== account) return { ok: false, error: "wrong-account", steps: [] };
      const xPnk = contractAddress(config, SIDE_CHAIN_ID, "rawPinakion");
      const stPnk = contractAddress(config, SIDE_CHAIN_ID, "pinakion");
      const steps: TokenStep[] = [];
      const request = (step: "approve" | "deposit", to: Address, data: Hex) =>
        sendStep(session, config, wallet, { chainId: SIDE_CHAIN_ID, account, step, to, data }, progress);

      const fresh = await freshGnosis(config, account);
      if (!fresh.ok) return { ok: false, error: "read-failed", steps, state: fresh.state };
      if (fresh.read.balances.xPNK < amount) return { ok: false, error: "state-changed", steps, state: fresh.state };
      if (fresh.read.allowance < amount) {
        const approve = await request(
          "approve",
          xPnk,
          encodeFunctionData({ abi: xPinakionAbi, functionName: "approve", args: [stPnk, amount] }),
        );
        steps.push(approve);
        if (approve.outcome !== "confirmed")
          return {
            ok: false,
            error: stepError(approve),
            steps,
            state: await readTokens(config, SIDE_CHAIN_ID, account),
          };
        const between = await freshGnosis(config, account);
        if (!between.ok) return { ok: false, error: "read-failed", steps, state: between.state };
        if (between.read.balances.xPNK < amount || between.read.allowance < amount)
          return { ok: false, error: "state-changed", steps, state: between.state };
      } else steps.push({ step: "approve", outcome: "skipped" });
      const deposit = await request(
        "deposit",
        stPnk,
        encodeFunctionData({ abi: wrappedPinakionAbi, functionName: "deposit", args: [amount] }),
      );
      steps.push(deposit);
      const state = await readTokens(config, SIDE_CHAIN_ID, account);
      return deposit.outcome === "confirmed"
        ? { ok: true, steps, state }
        : { ok: false, error: stepError(deposit), steps, state };
    },
    () => ({ ok: false, error: "in-flight", steps: [] }),
    () => ({ ok: false, error: "failed", steps: [] }),
  );
}

export interface ConvertPlan {
  readonly chainId: typeof SIDE_CHAIN_ID;
  readonly account: Address;
  /** stPNK wei to convert to xPNK. */
  readonly amount: bigint;
}

export type ConvertPlanResult =
  | { readonly ok: true; readonly plan: ConvertPlan }
  | { readonly ok: false; readonly check: ConvertCheck }
  | { readonly ok: false; readonly error: "invalid-request" };

/** The Convert of `amount` on `read`; a failing checkConvert = no plan, with the check. Never throws. */
export function planConvert(read: GnosisTokens, amount: bigint): ConvertPlanResult {
  try {
    const { chainId, account } = read;
    if (chainId !== SIDE_CHAIN_ID || typeof account !== "string" || !isAddress(account, { strict: false }))
      return { ok: false, error: "invalid-request" };
    if (typeof amount !== "bigint" || amount > MAX_UINT256) return { ok: false, error: "invalid-request" };
    const check = checkConvert(read, amount);
    if (!check.ok) return { ok: false, check };
    return { ok: true, plan: { chainId, account: getAddress(account), amount } };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

/** Sends a Convert plan (see the module comment). Never rejects; the lock is released on every outcome. */
export async function sendConvert(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  value: ConvertPlan,
): Promise<TokenSendResult> {
  const plan = readAmountPlan(value);
  if (plan === undefined) return { ok: false, error: "invalid-plan", steps: [] };
  const { account, amount } = plan;
  return locked<TokenSendResult>(
    session,
    { chainId: SIDE_CHAIN_ID, account, action: "convert", courts: [] },
    async (progress) => {
      if (walletAccount(wallet) !== account) return { ok: false, error: "wrong-account", steps: [] };
      const stPnk = contractAddress(config, SIDE_CHAIN_ID, "pinakion");
      const fresh = await freshGnosis(config, account);
      if (!fresh.ok) return { ok: false, error: "read-failed", steps: [], state: fresh.state };
      const check = checkConvert(fresh.read, amount);
      if (!check.ok) return { ok: false, error: "blocked", steps: [], check, state: fresh.state };
      const withdraw = await sendStep(
        session,
        config,
        wallet,
        {
          chainId: SIDE_CHAIN_ID,
          account,
          step: "withdraw",
          to: stPnk,
          data: encodeFunctionData({ abi: wrappedPinakionAbi, functionName: "withdraw", args: [amount] }),
        },
        progress,
      );
      const steps = [withdraw];
      const state = await readTokens(config, SIDE_CHAIN_ID, account);
      return withdraw.outcome === "confirmed"
        ? { ok: true, steps, state }
        : { ok: false, error: stepError(withdraw), steps, state };
    },
    () => ({ ok: false, error: "in-flight", steps: [] }),
    () => ({ ok: false, error: "failed", steps: [] }),
  );
}
