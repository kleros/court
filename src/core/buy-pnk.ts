import { encodeFunctionData, getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from "viem";
import { pinakionAbi, uniswapV2FactoryAbi, uniswapV2Router02Abi } from "./abis.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { MULTICALL3 } from "./dispute.ts";
import { locked, type StakeSession, type StakeWallet } from "./staking-send.ts";
import { sendStep, type TokenSendError, type TokenStep } from "./token-send.ts";
import { readTokens, type TokenReadResult } from "./tokens.ts";
import { walletAccount } from "./vote.ts";

/**
 * Buy PNK with ETH on Ethereum (C10; master src/components/buy-pnk-card.js): an exact-output Uniswap V2 swap
 * of ETH for PNK to the buyer's own account. Amounts are wei.
 *
 * - readBuyPnkQuote: one block (eth_blockNumber uncached, every call at that block): router.WETH(); factory.getPair(WETH,
 *   PNK); then, in one Multicall3 aggregate3 call, PNK.balanceOf(pair) (the pair's liquidity) and, for an amount above
 *   0, router.getAmountsIn(amount, [WETH, PNK]) whose first element is the ETH cost; and the account's ETH balance
 *   when an account is given. A failed request or a failed balanceOf is `read-failed` (P21); getAmountsIn failing while
 *   balanceOf succeeds in the same aggregate is the router refusing to quote, a value (no `cost`). The router and
 *   factory are REACT_APP_UNISWAP_V2_ROUTER_02_ADDRESS and REACT_APP_UNISWAP_V2_FACTORY_ADDRESS, PNK is
 *   REACT_APP_PINAKION_ADDRESS (master src/bootstrap/drizzle.js:38-73). Other chains are `unsupported-chain` (C16).
 * - The maximum ETH sent is the cost × 1005 / 1000, rounded down (master :67-73).
 * - checkBuyPnk: master's three rules, in its order (:107-152): the amount is above 0; the maximum ETH is strictly
 *   below the ETH balance (checked once the cost is known); the amount is strictly below the pair's liquidity. Then
 *   two the form cannot pass without: a quote (the router refused to quote an amount the other rules accept) and a
 *   connected account (master disables Buy without a wallet, :181-190).
 * - sendBuyPnk: the plan's chain is Ethereum and the wallet's account is the plan's; router.WETH() is read again
 *   right before the request and the plan's path must be exactly [that WETH, PNK] (C10), else `invalid-plan` (a failed
 *   read = `read-failed`), nothing sent; the wallet's chain right before the request must be Ethereum (T27#2), else
 *   `wrong-chain` and nothing is sent; swapETHForExactTokens(amount, [WETH, PNK], account, deadline) with the plan's
 *   maximum ETH as value, deadline = the session clock's seconds + 3600 when the request is built (master :89-101).
 *   The amounts the plan was made from are sent as they are (C10): no fresh quote before the request; the 0.5%
 *   buffer and the router decide. The wallet's account is checked again after the WETH read (C9). The receipt is
 *   watched as for the Gnosis sends (core/token-send.ts); then the PNK balance and the quote are read again (D-33).
 *
 * Exports and the screens that use them (spec):
 * - readBuyPnkQuote, BuyPnkQuote, BuyPnkQuoteResult, BUY_PNK_CHAIN_ID: the Buy PNK card's price box and ETH field
 *   (08.3).
 * - checkBuyPnk, BuyPnkCheck, BuyPnkError: its field rules and Buy button (08.4, 08.5).
 * - planBuyPnk, BuyPnkPlan, BuyPnkPlanResult, sendBuyPnk, BuyPnkSendResult: its Buy button and result (08.5; P2).
 * - BUY_PNK_MAX_COST_PER_MILLE, BUY_PNK_DEADLINE_SECONDS: the buffer and deadline, for the page's wording.
 */

/** Buy PNK runs on Ethereum only (master src/components/buy-pnk-card.js:11). */
export const BUY_PNK_CHAIN_ID = 1;
/** The maximum ETH sent per 1000 of the quoted cost (a 0.5% buffer; master :71). */
export const BUY_PNK_MAX_COST_PER_MILLE = 1005n;
/** The swap's deadline after the request, in seconds (master :98). */
export const BUY_PNK_DEADLINE_SECONDS = 3600;

const MAX_UINT256 = (1n << 256n) - 1n;

export interface BuyPnkQuote {
  readonly chainId: typeof BUY_PNK_CHAIN_ID;
  readonly blockNumber: bigint;
  /** The PNK asked for (wei; 0 or below quotes nothing). */
  readonly amount: bigint;
  /** [router.WETH(), PNK]: the swap path. */
  readonly path: readonly [Address, Address];
  /** factory.getPair(WETH, PNK); the zero address when the pair does not exist. */
  readonly pair: Address;
  /** PNK.balanceOf(pair): the pair's PNK liquidity. */
  readonly liquidity: bigint;
  /** router.getAmountsIn(amount, path)[0]: the ETH the pair asks at this block; absent when the amount is 0 or below
   * or the router refused to quote. */
  readonly cost?: bigint;
  /** cost × 1005 / 1000, rounded down: the ETH the swap sends as its maximum input. */
  readonly maxCost?: bigint;
  /** The account the quote was read for, with its ETH balance at the block. */
  readonly account?: Address;
  readonly ethBalance?: bigint;
}

export type BuyPnkQuoteResult =
  | { readonly ok: true; readonly quote: BuyPnkQuote }
  | {
      readonly ok: false;
      /** `invalid-request`: not a chain id, an amount above uint256, or an account that is not a personal address;
       * `unsupported-chain`: not Ethereum (C16); `not-configured`: the router, factory, PNK or read RPC is missing;
       * `read-failed`: any request or call other than the quote itself. */
      readonly error: "invalid-request" | "unsupported-chain" | "not-configured" | "read-failed";
      readonly cause?: unknown;
    };

/** The quote for buying `amount` PNK wei, for `account` when given. Never rejects. */
export async function readBuyPnkQuote(
  config: CourtConfig,
  chainId: unknown,
  amount: unknown,
  account?: unknown,
): Promise<BuyPnkQuoteResult> {
  if (
    typeof chainId !== "number" ||
    typeof amount !== "bigint" ||
    amount > MAX_UINT256 ||
    (account !== undefined &&
      (typeof account !== "string" || !isAddress(account, { strict: false }) || isAddressEqual(account, zeroAddress)))
  )
    return { ok: false, error: "invalid-request" };
  if (chainId !== BUY_PNK_CHAIN_ID) return { ok: false, error: "unsupported-chain" };
  let addresses: { router: Address; factory: Address; pnk: Address };
  try {
    addresses = {
      router: contractAddress(config, BUY_PNK_CHAIN_ID, "uniswapV2Router02"),
      factory: contractAddress(config, BUY_PNK_CHAIN_ID, "uniswapV2Factory"),
      pnk: contractAddress(config, BUY_PNK_CHAIN_ID, "pinakion"),
    };
    readClient(config, BUY_PNK_CHAIN_ID);
  } catch (cause) {
    return { ok: false, error: "not-configured", cause };
  }
  try {
    const owner = account === undefined ? undefined : getAddress(account as string);
    return { ok: true, quote: await readQuote(config, amount, owner, addresses) };
  } catch (cause) {
    return { ok: false, error: "read-failed", cause };
  }
}

async function readQuote(
  config: CourtConfig,
  amount: bigint,
  account: Address | undefined,
  addresses: { router: Address; factory: Address; pnk: Address },
): Promise<BuyPnkQuote> {
  const client = readClient(config, BUY_PNK_CHAIN_ID);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const router = { address: addresses.router, abi: uniswapV2Router02Abi } as const;
  const weth = await client.readContract({ ...router, functionName: "WETH", blockNumber });
  const path = [getAddress(weth), getAddress(addresses.pnk)] as const;
  const pair = await client.readContract({
    address: addresses.factory,
    abi: uniswapV2FactoryAbi,
    functionName: "getPair",
    args: [path[0], path[1]],
    blockNumber,
  });
  const [{ liquidity, cost }, ethBalance] = await Promise.all([
    liquidityAndCost(client, blockNumber, amount, path, pair, addresses),
    account === undefined ? undefined : client.getBalance({ address: account, blockNumber }),
  ]);
  return {
    chainId: BUY_PNK_CHAIN_ID,
    blockNumber,
    amount,
    path,
    pair: getAddress(pair),
    liquidity,
    ...(cost === undefined ? {} : { cost, maxCost: (cost * BUY_PNK_MAX_COST_PER_MILLE) / 1000n }),
    ...(account === undefined || ethBalance === undefined ? {} : { account, ethBalance }),
  };
}

/** PNK.balanceOf(pair) and, for an amount above 0, router.getAmountsIn(amount, path)[0], in one aggregate3 call (no
 * chunking), balanceOf first: it succeeding means the request itself went through, so a failed getAmountsIn is the
 * router's answer (no cost). */
async function liquidityAndCost(
  client: ReturnType<typeof readClient>,
  blockNumber: bigint,
  amount: bigint,
  path: readonly [Address, Address],
  pair: Address,
  addresses: { router: Address; pnk: Address },
): Promise<{ liquidity: bigint; cost?: bigint }> {
  const at = { blockNumber, multicallAddress: MULTICALL3[BUY_PNK_CHAIN_ID], allowFailure: true, batchSize: 0 } as const;
  const balance = { address: addresses.pnk, abi: pinakionAbi, functionName: "balanceOf", args: [pair] } as const;
  if (amount <= 0n) {
    const [liquidity] = await client.multicall({ ...at, contracts: [balance] });
    if (liquidity.status !== "success") throw liquidity.error;
    return { liquidity: liquidity.result };
  }
  const [liquidity, amountsIn] = await client.multicall({
    ...at,
    contracts: [
      balance,
      { address: addresses.router, abi: uniswapV2Router02Abi, functionName: "getAmountsIn", args: [amount, path] },
    ],
  });
  if (liquidity.status !== "success") throw liquidity.error;
  const cost = amountsIn.status === "success" ? amountsIn.result[0] : undefined;
  return cost === undefined ? { liquidity: liquidity.result } : { liquidity: liquidity.result, cost };
}

export type BuyPnkError =
  /** The amount is 0 or below (master "You can't buy 0 or less PNK."). */
  | "not-positive"
  /** The maximum ETH is not strictly below the ETH balance (master "You don't have enough ETH."). */
  | "insufficient-eth"
  /** The amount is not strictly below the pair's liquidity (master "Not enough liquidity."). */
  | "insufficient-liquidity"
  /** The router refused to quote an amount the rules above accept. */
  | "no-quote"
  /** No account: no wallet connected. */
  | "no-account"
  /** Not a quote readBuyPnkQuote made (alone in the list). */
  | "invalid-request";

export type BuyPnkCheck = { readonly ok: true } | { readonly ok: false; readonly errors: readonly BuyPnkError[] };

const optional = (value: unknown): value is bigint | undefined => value === undefined || typeof value === "bigint";

/** Every rule the quote fails, in master's order, then no-quote and no-account (see the module comment). Never
 * throws: anything that is not a quote is `invalid-request`. */
export function checkBuyPnk(quote: BuyPnkQuote): BuyPnkCheck {
  try {
    const { amount, liquidity, maxCost, ethBalance, account } = quote;
    if (typeof amount !== "bigint" || typeof liquidity !== "bigint" || !optional(maxCost) || !optional(ethBalance))
      return { ok: false, errors: ["invalid-request"] };
    const errors: BuyPnkError[] = [];
    if (amount <= 0n) errors.push("not-positive");
    if (maxCost !== undefined && ethBalance !== undefined && !(maxCost < ethBalance)) errors.push("insufficient-eth");
    if (!(amount < liquidity)) errors.push("insufficient-liquidity");
    if (errors.length === 0 && maxCost === undefined) errors.push("no-quote");
    if (account === undefined) errors.push("no-account");
    return errors.length === 0 ? { ok: true } : { ok: false, errors };
  } catch {
    return { ok: false, errors: ["invalid-request"] };
  }
}

export interface BuyPnkPlan {
  readonly chainId: typeof BUY_PNK_CHAIN_ID;
  readonly account: Address;
  /** PNK wei bought (the swap's exact output). */
  readonly amount: bigint;
  readonly path: readonly [Address, Address];
  /** The quote's maxCost: the ETH sent with the swap. */
  readonly value: bigint;
}

export type BuyPnkPlanResult =
  | { readonly ok: true; readonly plan: BuyPnkPlan }
  | { readonly ok: false; readonly errors: readonly BuyPnkError[] }
  | { readonly ok: false; readonly error: "invalid-request" };

/** The swap for a quote that passes checkBuyPnk; else no plan, with the failing rules. Never throws. */
export function planBuyPnk(quote: BuyPnkQuote): BuyPnkPlanResult {
  try {
    const check = checkBuyPnk(quote);
    if (!check.ok) return { ok: false, errors: check.errors };
    const { account, amount, path, maxCost } = quote;
    if (account === undefined || maxCost === undefined) return { ok: false, error: "invalid-request" };
    return {
      ok: true,
      plan: { chainId: BUY_PNK_CHAIN_ID, account, amount, path: [path[0], path[1]], value: maxCost },
    };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

export type BuyPnkSendResult =
  | {
      readonly ok: true;
      /** The swap step, `confirmed`. */
      readonly steps: readonly TokenStep[];
      /** The PNK balance read again (D-33). */
      readonly state: TokenReadResult;
      /** The quote read again for the same amount: the new ETH balance and price. */
      readonly quote: BuyPnkQuoteResult;
    }
  | {
      readonly ok: false;
      /** `invalid-plan`: not a plan, or a path that is not [router.WETH() read at send, PNK]; `read-failed`:
       * router.WETH() could not be read right before the request. Both send nothing. */
      readonly error: Exclude<TokenSendError, "blocked" | "state-changed">;
      readonly steps: readonly TokenStep[];
      readonly state?: TokenReadResult;
      readonly quote?: BuyPnkQuoteResult;
    };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

const isAddressValue = (value: unknown): value is string =>
  typeof value === "string" && isAddress(value, { strict: false });

/** A copy of the plan's fields, each read once; undefined for anything that is not a plan. */
function readPlan(value: unknown): BuyPnkPlan | undefined {
  try {
    if (!isPlainObject(value)) return undefined;
    const { chainId, account, amount, path, value: eth } = value;
    const hops: unknown[] = Array.isArray(path) ? [...(path as unknown[])] : [];
    const [from, to] = hops;
    return chainId === BUY_PNK_CHAIN_ID &&
      isAddressValue(account) &&
      typeof amount === "bigint" &&
      amount > 0n &&
      amount <= MAX_UINT256 &&
      hops.length === 2 &&
      isAddressValue(from) &&
      isAddressValue(to) &&
      typeof eth === "bigint" &&
      eth > 0n &&
      eth <= MAX_UINT256
      ? {
          chainId: BUY_PNK_CHAIN_ID,
          account: getAddress(account),
          amount,
          path: [getAddress(from), getAddress(to)],
          value: eth,
        }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Sends a Buy PNK plan (see the module comment), its path checked against router.WETH() right before the request.
 * Never rejects; the lock is released on every outcome. */
export async function sendBuyPnk(
  session: StakeSession,
  config: CourtConfig,
  wallet: StakeWallet,
  value: BuyPnkPlan,
): Promise<BuyPnkSendResult> {
  const plan = readPlan(value);
  if (plan === undefined) return { ok: false, error: "invalid-plan", steps: [] };
  const { account, amount, path } = plan;
  return locked<BuyPnkSendResult>(
    session,
    BUY_PNK_CHAIN_ID,
    account,
    "buy-pnk",
    [],
    async (progress) => {
      if (walletAccount(wallet) !== account) return { ok: false, error: "wrong-account", steps: [] };
      const router = contractAddress(config, BUY_PNK_CHAIN_ID, "uniswapV2Router02");
      const pnk = contractAddress(config, BUY_PNK_CHAIN_ID, "pinakion");
      let weth: Address;
      try {
        weth = await readClient(config, BUY_PNK_CHAIN_ID).readContract({
          address: router,
          abi: uniswapV2Router02Abi,
          functionName: "WETH",
        });
      } catch {
        return { ok: false, error: "read-failed", steps: [] };
      }
      if (!isAddressEqual(path[0], weth) || !isAddressEqual(path[1], pnk))
        return { ok: false, error: "invalid-plan", steps: [] };
      if (walletAccount(wallet) !== account) return { ok: false, error: "wrong-account", steps: [] };
      const deadline = BigInt(Math.floor(session.clock.now() / 1000) + BUY_PNK_DEADLINE_SECONDS);
      const data = encodeFunctionData({
        abi: uniswapV2Router02Abi,
        functionName: "swapETHForExactTokens",
        args: [amount, [path[0], path[1]], account, deadline],
      });
      const swap = await sendStep(
        session,
        config,
        wallet,
        { chainId: BUY_PNK_CHAIN_ID, account, step: "swap", to: router, data, value: plan.value },
        progress,
      );
      const steps = [swap];
      const [state, quote] = await Promise.all([
        readTokens(config, BUY_PNK_CHAIN_ID, account),
        readBuyPnkQuote(config, BUY_PNK_CHAIN_ID, amount, account),
      ]);
      if (swap.outcome === "confirmed") return { ok: true, steps, state, quote };
      const error = swap.outcome === "skipped" ? "failed" : swap.outcome;
      return { ok: false, error, steps, state, quote };
    },
    () => ({ ok: false, error: "in-flight", steps: [] }),
    () => ({ ok: false, error: "failed", steps: [] }),
  );
}
