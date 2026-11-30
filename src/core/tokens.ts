import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from "viem";
import { klerosLiquidAbi, pinakionAbi, xPinakionAbi } from "./abis.ts";
import type { CourtChainId } from "./chains.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { MULTICALL3 } from "./dispute.ts";
import { SIDE_CHAIN_ID } from "./juror.ts";

/**
 * A juror's PNK tokens per chain, and the pure rules of the Gnosis deposit (D-49) and Convert (P18). Amounts are wei
 * (bigint, 18 decimals for PNK, xPNK and stPNK). Tokens are named by id (PNK, xPNK, stPNK; C15), never by label: the
 * page words them.
 *
 * - readTokens: one block (eth_blockNumber uncached, then every call at that block). Ethereum: PNK.balanceOf. Gnosis,
 *   in one Multicall3 aggregate3 call (viem multicall, stock): xPNK.balanceOf, stPNK.balanceOf, xPNK.allowance(account,
 *   stPNK), KlerosLiquid.jurors(account) and KlerosLiquid.lockInsolventTransfers(). All or nothing: any failed request
 *   or call is `read-failed`, never a 0 (P21). An account is required (C12); Sepolia and Chiado are
 *   `unsupported-chain` (C16).
 * - convertAvailable: what WrappedPinakion.withdraw can burn now, as its token controller's transfer gate decides
 *   (xKlerosLiquid.sol:1766-1771, called from WrappedPinakion._burn, xKlerosLiquid.sol:487-497): with
 *   lockInsolventTransfers on, the balance after the burn must stay at least the applied total stake and the locked
 *   tokens (KlerosLiquid.jurors), so at most balance − max(stakedTokens, lockedTokens), floored at 0; with it off, the
 *   whole balance. The flag is read, never assumed.
 * - D-49: the Deposit button shows whenever the account holds any xPNK (no minimum); pressing Stake on Gnosis with no
 *   stPNK opens the deposit window when there is xPNK, the "no PNK" window when there is none, else the stake form
 *   (stakePressAction). Nothing here opens a window by itself.
 * - Convert (P18): an amount above 0 and at most convertAvailable, compared exactly in wei.
 *
 * Exports and the screens that use them (spec):
 * - TokenId, stakeTokenId: which token a chain stakes, for the page's unit labels (05.4, 05.7, 08.9; C15).
 * - readTokens, TokenReadResult, TokenRead, EthereumTokens, GnosisTokens: the PNK balance card (05.7), the Gnosis PNK
 *   actions (05.9), the Ethereum "Court on Gnosis" offer reading Gnosis balances (05.10), the Convert card (08.9);
 *   read again after each token send (D-33, core/token-send.ts, core/buy-pnk.ts) and right before it.
 * - convertAvailable: the Convert card's available amount and "use max." (08.9).
 * - showDepositButton, stakePressAction, StakePressAction: the Gnosis Deposit button and the stake form's Gnosis
 *   branch (05.4, 05.9; D-49).
 * - checkConvert, ConvertCheck, ConvertError: the Convert card's rule (08.9.1; P18).
 * - convertChain: which chain the Convert page reads and sends on for its route (08.8; C16).
 */

export type TokenId = "PNK" | "xPNK" | "stPNK";

/** The token in the chain's `pinakion` slot, the one staking counts: PNK on Ethereum and Sepolia, stPNK on Gnosis and
 * Chiado (the token master labels with getTokenSymbol(chainId, "PNK"), src/helpers/get-token-symbol.js:26-31). */
export function stakeTokenId(chainId: CourtChainId): "PNK" | "stPNK" {
  return chainId === 100 || chainId === 10200 ? "stPNK" : "PNK";
}

export interface EthereumTokens {
  readonly chainId: 1;
  readonly account: Address;
  readonly blockNumber: bigint;
  /** PNK.balanceOf(account). */
  readonly balances: { readonly PNK: bigint };
}

export interface GnosisTokens {
  readonly chainId: typeof SIDE_CHAIN_ID;
  readonly account: Address;
  readonly blockNumber: bigint;
  /** xPNK.balanceOf(account) (REACT_APP_RAW_PINAKION_XDAI_ADDRESS) and stPNK.balanceOf(account)
   * (REACT_APP_PINAKION_XDAI_ADDRESS; staked stPNK stays in it). */
  readonly balances: { readonly xPNK: bigint; readonly stPNK: bigint };
  /** xPNK.allowance(account, stPNK): what a deposit can move without an approve. */
  readonly allowance: bigint;
  /** KlerosLiquid.jurors(account).stakedTokens: the applied total stake (what the transfer gate checks). */
  readonly stakedTokens: bigint;
  /** KlerosLiquid.jurors(account).lockedTokens. */
  readonly lockedTokens: bigint;
  /** KlerosLiquid.lockInsolventTransfers(). */
  readonly lockInsolventTransfers: boolean;
  /** convertAvailable over the values above. */
  readonly convertAvailable: bigint;
}

export type TokenRead = EthereumTokens | GnosisTokens;

export type TokenReadResult =
  | { readonly ok: true; readonly read: TokenRead }
  | {
      readonly ok: false;
      /** `invalid-request`: not a chain id or not a personal address; `unsupported-chain`: a chain other than Ethereum
       * and Gnosis (C16); `not-configured`: a contract or the read RPC is missing for the chain; `read-failed`: any
       * request or call. */
      readonly error: "invalid-request" | "unsupported-chain" | "not-configured" | "read-failed";
      readonly cause?: unknown;
    };

/** The account's tokens on `chainId` (1 or 100) at one block. Never rejects. */
export async function readTokens(config: CourtConfig, chainId: unknown, account: unknown): Promise<TokenReadResult> {
  if (
    typeof chainId !== "number" ||
    typeof account !== "string" ||
    !isAddress(account, { strict: false }) ||
    isAddressEqual(account, zeroAddress)
  )
    return { ok: false, error: "invalid-request" };
  if (chainId !== 1 && chainId !== SIDE_CHAIN_ID) return { ok: false, error: "unsupported-chain" };
  const owner = getAddress(account);
  try {
    if (chainId === 1) {
      const pinakion = contractAddress(config, 1, "pinakion");
      readClient(config, 1);
      return await readOrFail(() => readEthereum(config, owner, pinakion));
    }
    const addresses = {
      klerosLiquid: contractAddress(config, SIDE_CHAIN_ID, "klerosLiquid"),
      stPnk: contractAddress(config, SIDE_CHAIN_ID, "pinakion"),
      xPnk: contractAddress(config, SIDE_CHAIN_ID, "rawPinakion"),
    };
    readClient(config, SIDE_CHAIN_ID);
    return await readOrFail(() => readGnosis(config, owner, addresses));
  } catch (cause) {
    return { ok: false, error: "not-configured", cause };
  }
}

async function readOrFail(read: () => Promise<TokenRead>): Promise<TokenReadResult> {
  try {
    return { ok: true, read: await read() };
  } catch (cause) {
    return { ok: false, error: "read-failed", cause };
  }
}

async function readEthereum(config: CourtConfig, account: Address, pinakion: Address): Promise<EthereumTokens> {
  const client = readClient(config, 1);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const balance = await client.readContract({
    address: pinakion,
    abi: pinakionAbi,
    functionName: "balanceOf",
    args: [account],
    blockNumber,
  });
  return { chainId: 1, account, blockNumber, balances: { PNK: balance } };
}

async function readGnosis(
  config: CourtConfig,
  account: Address,
  addresses: { klerosLiquid: Address; stPnk: Address; xPnk: Address },
): Promise<GnosisTokens> {
  const chainId: CourtChainId = SIDE_CHAIN_ID;
  const client = readClient(config, chainId);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const kl = { address: addresses.klerosLiquid, abi: klerosLiquidAbi } as const;
  const [xPnk, stPnk, allowance, [stakedTokens, lockedTokens], lockInsolventTransfers] = await client.multicall({
    blockNumber,
    multicallAddress: MULTICALL3[chainId],
    allowFailure: false,
    batchSize: 0,
    contracts: [
      { address: addresses.xPnk, abi: xPinakionAbi, functionName: "balanceOf", args: [account] },
      { address: addresses.stPnk, abi: pinakionAbi, functionName: "balanceOf", args: [account] },
      { address: addresses.xPnk, abi: xPinakionAbi, functionName: "allowance", args: [account, addresses.stPnk] },
      { ...kl, functionName: "jurors", args: [account] },
      { ...kl, functionName: "lockInsolventTransfers" },
    ],
  });
  return {
    chainId: SIDE_CHAIN_ID,
    account,
    blockNumber,
    balances: { xPNK: xPnk, stPNK: stPnk },
    allowance,
    stakedTokens,
    lockedTokens,
    lockInsolventTransfers,
    convertAvailable: convertAvailable(stPnk, stakedTokens, lockedTokens, lockInsolventTransfers),
  };
}

/** What withdraw can burn now: see the module comment (xKlerosLiquid.sol:1766-1771). */
export function convertAvailable(
  balance: bigint,
  stakedTokens: bigint,
  lockedTokens: bigint,
  lockInsolventTransfers: boolean,
): bigint {
  if (!lockInsolventTransfers) return balance;
  const kept = stakedTokens > lockedTokens ? stakedTokens : lockedTokens;
  return balance > kept ? balance - kept : 0n;
}

/** D-49: the Deposit button shows whenever the account holds any xPNK, however little. */
export function showDepositButton(read: GnosisTokens): boolean {
  return read.balances.xPNK > 0n;
}

/** What pressing Stake opens on Gnosis (master src/components/stake-modal.js:30-33, then
 * src/components/side-chain/pnk-actions.js:68-74): the stake form with any stPNK; else the deposit window with any
 * xPNK (D-49), else the "no PNK" window. */
export type StakePressAction = "stake-form" | "deposit" | "no-pnk";

export function stakePressAction(read: GnosisTokens): StakePressAction {
  if (read.balances.stPNK > 0n) return "stake-form";
  return read.balances.xPNK > 0n ? "deposit" : "no-pnk";
}

export type ConvertError =
  /** The amount is 0 or below. */
  | "not-positive"
  /** The amount is above convertAvailable. */
  | "above-available"
  /** Not a bigint amount, or a read whose available amount cannot be read. */
  | "invalid-request";

export type ConvertCheck = { readonly ok: true } | { readonly ok: false; readonly error: ConvertError };

/** P18: the stPNK amount to convert (wei, exact) is above 0 and at most the read's convertAvailable. Never throws. */
export function checkConvert(read: GnosisTokens, amount: bigint): ConvertCheck {
  try {
    const available: unknown = read.convertAvailable;
    if (typeof amount !== "bigint" || typeof available !== "bigint") return { ok: false, error: "invalid-request" };
    if (amount <= 0n) return { ok: false, error: "not-positive" };
    if (amount > available) return { ok: false, error: "above-available" };
    return { ok: true };
  } catch {
    return { ok: false, error: "invalid-request" };
  }
}

/** The chain the Convert page reads and sends on for its route's chain: Gnosis for a Gnosis or an Ethereum route
 * (master src/containers/convert-pnk/convert-pnk.js:18-27 reads Gnosis from Ethereum); else `unsupported-chain`
 * (C16). The wallet itself must be on Gnosis to send (T27#0, core/token-send.ts). */
export function convertChain(routeChainId: unknown): typeof SIDE_CHAIN_ID | "unsupported-chain" {
  return routeChainId === 1 || routeChainId === SIDE_CHAIN_ID ? SIDE_CHAIN_ID : "unsupported-chain";
}
