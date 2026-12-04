import {
  decodeEventLog,
  encodeFunctionData,
  getAbiItem,
  getAddress,
  isAddress,
  isAddressEqual,
  toEventSelector,
  type Address,
  type Hex,
} from "viem";
import { merkleRedeemAbi } from "./abis.ts";
import {
  atLeastBlock,
  CLAIM_MINIMUM,
  claimLeaf,
  claimReadFloor,
  isClaimChainId,
  noteClaimReceipt,
  verifyClaimProof,
  type ClaimChainId,
  type ClaimView,
  type UnclaimableReason,
} from "./claims.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { MULTICALL3 } from "./dispute.ts";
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
import { readTokens, type TokenReadResult } from "./tokens.ts";
import { callWallet, chainCheck, walletAccount, within, type WalletError } from "./vote.ts";

/**
 * The claim window's reward claim: a plan (no wallet) from a readClaims view, then one MerkleRedeem
 * claimWeeks(account, [{week, balance, merkleProof}...]) send, every outcome a value (P2). The session, the lock and
 * the receipt watch are core/staking-send.ts's (one StakeSession per page serves the stake, token, period and claim
 * sends; each holds the one lock of its chain and account, so a second send there is `in-flight` and sends nothing
 * until the first ends, whether or not the window is still open, T29#4); the wallet interface, the bounded wallet call
 * and the chain check are core/vote.ts's.
 *
 * - planClaim: the view's unclaimed weeks (each passed the pre-check, C2), in week order, and their total; the view's
 *   unclaimable weeks that claimStatus does not show claimed, with their reasons (and the amount of an `unseeded` one),
 *   beside them (the page names them, and either leaves them out or refuses the claim). No plan when no week is
 *   unclaimed or the total is below CLAIM_MINIMUM (C12).
 * - sendClaim, in order: the plan's account is the wallet's; the lock; right before the wallet request, a fresh read at
 *   one block of weekMerkleRoots(week) and claimed(week, account) for every planned week, and each planned leaf and
 *   proof checked against the fresh root (P2, C2): a week claimed since (by anyone, C13) or no longer verifying =
 *   `state-changed` with the weeks, nothing sent; the wallet's chain right before the request (T27#2); claimWeeks with
 *   exactly the plan's weeks; the receipt, watched until confirmTimeoutMs (none = `pending`, check again; status 0 =
 *   `reverted`); then the outcome at the receipt's block: `claimed` when the receipt holds exactly one Claimed log of
 *   MerkleRedeem, for this account and the plan's total, and claimed(week, account) is true for every planned week,
 *   else `unknown` with the receipt; then the account's balances again (readTokens, D-33). A failed re-read is a value
 *   next to the outcome. Every receipt's block is recorded at once (noteClaimReceipt): from then on the fresh read of
 *   any later send, the balance reads and core/claims.ts's readClaims for this chain and account read at that block or
 *   later (a head below it is asked again, at most CLAIM_HEAD_TRIES times, then `read-failed`).
 *
 * Exports and the screens that use them:
 * - planClaim, ClaimPlan, ClaimPlanWeek, ClaimPlanResult: the claim window's Claim button (04.11; C2).
 * - sendClaim, ClaimSendResult, ClaimSendError, ClaimOutcome, ClaimChange: its send and result text (P2).
 * - claimInFlight: the button's lock and progress, also after the window closes (T29#4): the send in flight for a chain
 *   and account, whatever its action (StakeInFlight.action names it).
 */

export interface ClaimPlanWeek {
  readonly week: number;
  /** The entry's value in wei. */
  readonly balance: bigint;
  readonly proof: readonly Hex[];
}

export interface ClaimPlan {
  readonly chainId: ClaimChainId;
  /** EIP-55. */
  readonly account: Address;
  /** The weeks the send claims, in week order. */
  readonly weeks: readonly ClaimPlanWeek[];
  /** The sum of their balances. */
  readonly total: bigint;
  /** The view's unclaimable weeks not shown claimed (C2): never sent; the page names them. */
  readonly unclaimable: readonly {
    readonly week: number;
    readonly entry: string;
    readonly reason: UnclaimableReason;
    /** The file's value, for an `unseeded` week only. */
    readonly amount?: bigint;
  }[];
}

export type ClaimPlanResult =
  | { readonly ok: true; readonly plan: ClaimPlan }
  | {
      readonly ok: false;
      /** `nothing-to-claim`: no unclaimed week; `below-minimum`: the unclaimed total is below CLAIM_MINIMUM;
       * `invalid-request`: not a view this function can read. */
      readonly error: "nothing-to-claim" | "below-minimum" | "invalid-request";
    };

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_PROOF_LENGTH = 64;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const UNCLAIMABLE: readonly string[] = ["unseeded", "root-mismatch", "proof-invalid", "invalid-entry"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWeek = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isBalance = (value: unknown): value is bigint => typeof value === "bigint" && value > 0n && value <= MAX_UINT256;

function readProof(value: unknown): Hex[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_PROOF_LENGTH) return undefined;
  const proof = [...(value as unknown[])];
  return proof.every((element) => typeof element === "string" && BYTES32.test(element))
    ? (proof as string[]).map((element) => element.toLowerCase() as Hex)
    : undefined;
}

/** The claim of a view's unclaimed weeks (see the module comment). Never throws. */
export function planClaim(view: ClaimView): ClaimPlanResult {
  try {
    const { chainId, account } = view;
    const listed: unknown = view.weeks;
    if (!isClaimChainId(chainId) || typeof account !== "string" || !isAddress(account, { strict: false }))
      return { ok: false, error: "invalid-request" };
    if (!Array.isArray(listed)) return { ok: false, error: "invalid-request" };
    const weeks: ClaimPlanWeek[] = [];
    const unclaimable: ClaimPlan["unclaimable"][number][] = [];
    for (const item of [...(listed as unknown[])]) {
      if (!isRecord(item) || !isWeek(item.week)) return { ok: false, error: "invalid-request" };
      if (item.state === "unclaimed") {
        const proof = readProof(item.proof);
        if (!isBalance(item.amount) || proof === undefined) return { ok: false, error: "invalid-request" };
        weeks.push({ week: item.week, balance: item.amount, proof });
      } else if (item.state === "unclaimable" && item.claimed !== true) {
        if (typeof item.entry !== "string" || typeof item.reason !== "string" || !UNCLAIMABLE.includes(item.reason))
          return { ok: false, error: "invalid-request" };
        unclaimable.push({
          week: item.week,
          entry: item.entry,
          reason: item.reason as UnclaimableReason,
          ...(item.reason === "unseeded" && typeof item.amount === "bigint" ? { amount: item.amount } : {}),
        });
      }
    }
    weeks.sort((a, b) => a.week - b.week);
    if (weeks.some((week, index) => index > 0 && week.week === weeks[index - 1]?.week))
      return { ok: false, error: "invalid-request" };
    if (weeks.length === 0) return { ok: false, error: "nothing-to-claim" };
    const total = weeks.reduce((sum, week) => sum + week.balance, 0n);
    if (total > MAX_UINT256) return { ok: false, error: "invalid-request" };
    if (total < CLAIM_MINIMUM) return { ok: false, error: "below-minimum" };
    return { ok: true, plan: { chainId, account: getAddress(account), weeks, total, unclaimable } };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

/** The send in flight for this chain and account, if any, whatever its action: the same value as stakeInFlight (one
 * lock for every staking, token, period and claim send). */
export function claimInFlight(session: StakeSession, chainId: unknown, account: unknown): StakeInFlight | undefined {
  return stakeInFlight(session, chainId, account);
}

/** A receipt with status 1: `claimed` (see the module comment), else `unknown`. */
export type ClaimOutcome = "claimed" | "unknown";

/** A planned week the fresh read no longer supports: claimed since, or no longer verifying (`unseeded`: its root is
 * zero; `proof-invalid`: the planned leaf and proof do not reach its root). */
export interface ClaimChange {
  readonly week: number;
  readonly now: "claimed" | "unseeded" | "proof-invalid";
}

export type ClaimSendError =
  | "invalid-plan"
  /** A send for this chain and account is in flight, of any action (claimInFlight): nothing sent. */
  | "in-flight"
  /** The wallet's account is not the plan's: plan again. */
  | "wrong-account"
  /** The fresh read failed: nothing sent. */
  | "read-failed"
  /** The fresh read no longer supports the plan (`changed`): nothing sent; read and plan again. */
  | "state-changed"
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

export type ClaimSendResult =
  | {
      readonly ok: true;
      readonly outcome: ClaimOutcome;
      readonly hash: Hex;
      /** The receipt's block. */
      readonly blockNumber: bigint;
      /** The plan's total. */
      readonly total: bigint;
      /** `unknown`: the receipt. */
      readonly receipt?: StakeReceipt;
      /** The account's balances after the outcome (D-33). */
      readonly balances: TokenReadResult;
    }
  | {
      readonly ok: false;
      readonly error: ClaimSendError;
      readonly hash?: Hex;
      /** `reverted`: the receipt's block. */
      readonly blockNumber?: bigint;
      /** `state-changed`: the planned weeks the fresh read no longer supports. */
      readonly changed?: readonly ClaimChange[];
      /** After a request: the account's balances again. */
      readonly balances?: TokenReadResult;
    };

interface SendPlan {
  readonly chainId: ClaimChainId;
  readonly account: Address;
  readonly weeks: readonly ClaimPlanWeek[];
  readonly total: bigint;
}

/** A copy of the plan's fields the send uses, each read once; undefined for anything that is not a plan (weeks in
 * strictly rising order, each balance above 0, `total` their sum). */
function readPlan(value: unknown): SendPlan | undefined {
  try {
    if (!isRecord(value)) return undefined;
    const { chainId, account, weeks: listed, total } = value;
    if (!isClaimChainId(chainId) || typeof account !== "string" || !isAddress(account, { strict: false }))
      return undefined;
    if (!Array.isArray(listed) || listed.length === 0) return undefined;
    const weeks: ClaimPlanWeek[] = [];
    for (const item of [...(listed as unknown[])]) {
      if (!isRecord(item)) return undefined;
      const { week, balance } = item;
      const proof = readProof(item.proof);
      if (!isWeek(week) || !isBalance(balance) || proof === undefined) return undefined;
      const previous = weeks.at(-1);
      if (previous !== undefined && week <= previous.week) return undefined;
      weeks.push({ week, balance, proof });
    }
    const sum = weeks.reduce((acc, week) => acc + week.balance, 0n);
    if (typeof total !== "bigint" || total !== sum || sum > MAX_UINT256) return undefined;
    return { chainId, account: getAddress(account), weeks, total: sum };
  } catch {
    return undefined;
  }
}

/** Every planned week's root and claimed flag at one block (Multicall3 bundles, viem multicall): `blockNumber`,
 * else the head, at least the recorded receipt floor (rejects when the head stays below it). */
async function readWeeks(
  config: CourtConfig,
  plan: SendPlan,
  at: { readonly blockNumber: bigint } | { readonly sleep: (ms: number) => Promise<void> },
): Promise<{ blockNumber: bigint; roots: Hex[]; claimed: boolean[] }> {
  const client = readClient(config, plan.chainId);
  const address = contractAddress(config, plan.chainId, "merkleRedeem");
  const block =
    "blockNumber" in at
      ? at.blockNumber
      : await atLeastBlock(
          () => client.getBlockNumber({ cacheTime: 0 }),
          (head) => head,
          claimReadFloor(config, plan.chainId, plan.account),
          at.sleep,
        );
  if (block === undefined) throw new Error("head below the receipt floor");
  const results = await client.multicall({
    allowFailure: false,
    blockNumber: block,
    multicallAddress: MULTICALL3[plan.chainId],
    contracts: plan.weeks.flatMap(({ week }) => [
      { address, abi: merkleRedeemAbi, functionName: "weekMerkleRoots", args: [BigInt(week)] } as const,
      { address, abi: merkleRedeemAbi, functionName: "claimed", args: [BigInt(week), plan.account] } as const,
    ]),
  });
  const roots: Hex[] = [];
  const claimed: boolean[] = [];
  results.forEach((result, index) => {
    if (index % 2 === 0) roots.push(String(result).toLowerCase() as Hex);
    else claimed.push(result === true);
  });
  if (roots.length !== plan.weeks.length || claimed.length !== plan.weeks.length) throw new Error("short answer");
  return { blockNumber: block, roots, claimed };
}

type Checked =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: "read-failed" }
  | { readonly ok: false; readonly error: "state-changed"; readonly changed: readonly ClaimChange[] };

/** The fresh read and pre-check of the plan's weeks, right before the wallet request (P2, C2, C13). */
async function freshCheck(session: StakeSession, config: CourtConfig, plan: SendPlan): Promise<Checked> {
  let fresh: Awaited<ReturnType<typeof readWeeks>>;
  try {
    fresh = await readWeeks(config, plan, { sleep: (ms) => session.clock.sleep(ms) });
  } catch {
    return { ok: false, error: "read-failed" };
  }
  const changed: ClaimChange[] = [];
  plan.weeks.forEach(({ week, balance, proof }, index) => {
    const root = fresh.roots[index] ?? `0x${"0".repeat(64)}`;
    if (fresh.claimed[index] === true) changed.push({ week, now: "claimed" });
    else if (/^0x0{64}$/.test(root)) changed.push({ week, now: "unseeded" });
    else if (!verifyClaimProof(proof, root as Hex, claimLeaf(plan.account, balance)))
      changed.push({ week, now: "proof-invalid" });
  });
  return changed.length === 0 ? { ok: true } : { ok: false, error: "state-changed", changed };
}

type Requested =
  | { readonly ok: true; readonly answer: string; readonly hash?: Hex }
  | { readonly ok: false; readonly error: WalletError | "wrong-chain" };

/** The wallet's chain right before the request (T27#2), then claimWeeks(account, plan's weeks) from the account. */
async function request(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  plan: SendPlan,
  update: Progress["update"],
): Promise<Requested> {
  update("wallet");
  const chainError = await chainCheck(session, wallet, plan.chainId);
  if (chainError !== undefined) return { ok: false, error: chainError };
  const data = encodeFunctionData({
    abi: merkleRedeemAbi,
    functionName: "claimWeeks",
    args: [
      plan.account,
      plan.weeks.map(({ week, balance, proof }) => ({ week: BigInt(week), balance, merkleProof: [...proof] })),
    ],
  });
  const to = contractAddress(config, plan.chainId, "merkleRedeem");
  const sent = await callWallet(session, () =>
    wallet.sendTransaction({ account: plan.account, chainId: plan.chainId, to, data }),
  );
  if (!sent.ok) return { ok: false, error: sent.error };
  const answer = typeof sent.value === "string" ? sent.value : String(sent.value);
  return HASH.test(answer) ? { ok: true, answer, hash: answer as Hex } : { ok: true, answer };
}

const CLAIMED = toEventSelector(getAbiItem({ abi: merkleRedeemAbi, name: "Claimed" }));

/** `claimed` at the receipt's block (see the module comment), else `unknown`. Rejects when the flags cannot be read. */
async function outcomeAt(config: CourtConfig, plan: SendPlan, receipt: StakeReceipt): Promise<ClaimOutcome> {
  const address = contractAddress(config, plan.chainId, "merkleRedeem");
  const logs = receipt.logs.filter(
    (log) =>
      isAddress(log.address, { strict: false }) &&
      isAddressEqual(log.address, address) &&
      log.topics[0]?.toLowerCase() === CLAIMED,
  );
  if (logs.length !== 1) return "unknown";
  const [log] = logs as [(typeof logs)[number]];
  let paid: boolean;
  try {
    const { eventName, args } = decodeEventLog({
      abi: merkleRedeemAbi,
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
    });
    paid = eventName === "Claimed" && isAddressEqual(args._claimant, plan.account) && args._balance === plan.total;
  } catch {
    paid = false;
  }
  if (!paid) return "unknown";
  const after = await readWeeks(config, plan, { blockNumber: receipt.blockNumber });
  return after.claimed.every(Boolean) ? "claimed" : "unknown";
}

/** Sends a plan (see the module comment). Never rejects; the lock is released on every outcome. */
export async function sendClaim(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  value: ClaimPlan,
): Promise<ClaimSendResult> {
  const plan = readPlan(value);
  if (plan === undefined) return { ok: false, error: "invalid-plan" };
  return locked<ClaimSendResult>(
    session,
    { chainId: plan.chainId, account: plan.account, action: "claim", courts: [] },
    async ({ update, hashes }) => {
      if (walletAccount(wallet) !== plan.account) return { ok: false, error: "wrong-account" };
      const checked = await freshCheck(session, config, plan);
      if (!checked.ok) return checked;
      const requested = await request(session, config, wallet, plan, update);
      if (!requested.ok) return { ok: false, error: requested.error };
      hashes.push(requested.answer);
      update("confirming");
      // The balances at the recorded receipt floor or later; a head that stays below it is `read-failed`.
      const balances = async (): Promise<TokenReadResult> =>
        (await atLeastBlock(
          () => readTokens(config, plan.chainId, plan.account),
          (read) => (read.ok ? read.read.blockNumber : undefined),
          claimReadFloor(config, plan.chainId, plan.account),
          (ms) => session.clock.sleep(ms),
        )) ?? { ok: false, error: "read-failed" };
      if (requested.hash === undefined) return { ok: false, error: "pending", balances: await balances() };
      const { hash } = requested;
      const deadline = session.clock.now() + session.timing.confirmTimeoutMs;
      const receipt = await waitForReceipt(session, config, plan.chainId, hash, deadline);
      if (receipt === undefined) return { ok: false, error: "pending", hash, balances: await balances() };
      const { blockNumber } = receipt;
      noteClaimReceipt(config, plan.chainId, plan.account, blockNumber);
      if (receipt.status === "0x0")
        return { ok: false, error: "reverted", hash, blockNumber, balances: await balances() };
      const outcome =
        receipt.status === "0x1"
          ? await within(
              session,
              Math.max(deadline - session.clock.now(), session.timing.pollIntervalMs),
              outcomeAt(config, plan, receipt),
            )
          : undefined;
      const total = plan.total;
      const after = await balances();
      return outcome === "claimed"
        ? { ok: true, outcome, hash, blockNumber, total, balances: after }
        : { ok: true, outcome: "unknown", hash, blockNumber, total, receipt, balances: after };
    },
    () => ({ ok: false, error: "in-flight" }),
    () => ({ ok: false, error: "failed" }),
  );
}
