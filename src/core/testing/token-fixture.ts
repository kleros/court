import { toFunctionSelector, type Hex } from "viem";
import { addresses, calldata, word, words, type Answer, type Word } from "./rpc-fixture.ts";

// Test support only (no app code imports it): an account's tokens as readTokens and readBuyPnkQuote read them,
// answered word by word from the contract sources (never encoded with the ABIs under test), and the calldata of the
// token sends written from their signatures.

export const E18 = 10n ** 18n;
export const MAX_UINT256 = (1n << 256n) - 1n;
/** Made-up WETH and WETH/PNK pair addresses on chain 1 (the router and factory are rpc-fixture's). */
export const WETH = "0x1000000000000000000000000000000000000007";
export const PAIR = "0x1000000000000000000000000000000000000008";

export interface GnosisSpec {
  account: Hex;
  xPnk: bigint;
  stPnk: bigint;
  /** xPNK.allowance(account, stPNK). */
  allowance: bigint;
  /** KlerosLiquid.jurors(account). */
  staked: bigint;
  locked: bigint;
  lockInsolventTransfers: boolean;
}

/** The answers readTokens(…, 100, account) needs for `spec`, at any block. */
export function gnosisAnswers(spec: GnosisSpec): Answer[] {
  const { klerosLiquid, pinakion, rawPinakion } = addresses[100];
  return [
    { chainId: 100, to: rawPinakion, data: calldata("balanceOf(address)", spec.account), result: words(spec.xPnk) },
    { chainId: 100, to: pinakion, data: calldata("balanceOf(address)", spec.account), result: words(spec.stPnk) },
    {
      chainId: 100,
      to: rawPinakion,
      data: calldata("allowance(address,address)", spec.account, pinakion),
      result: words(spec.allowance),
    },
    {
      chainId: 100,
      to: klerosLiquid,
      data: calldata("jurors(address)", spec.account),
      result: words(spec.staked, spec.locked),
    },
    {
      chainId: 100,
      to: klerosLiquid,
      data: calldata("lockInsolventTransfers()"),
      result: words(spec.lockInsolventTransfers),
    },
  ];
}

/** A Gnosis chain the tests change between reads: edit `spec` and call refresh(). */
export function gnosisChain(spec: GnosisSpec) {
  const answers: Answer[] = [];
  const refresh = () => {
    answers.length = 0;
    answers.push(...gnosisAnswers(spec));
  };
  refresh();
  return { spec, answers, refresh };
}

export const gnosisSpec = (fields: Partial<GnosisSpec> = {}): GnosisSpec => ({
  account: "0x00000000000000000000000000000000000a11ce",
  xPnk: 0n,
  stPnk: 0n,
  allowance: 0n,
  staked: 0n,
  locked: 0n,
  lockInsolventTransfers: true,
  ...fields,
});

/** approve(address _spender, uint256 _value) on xPNK. */
export const approveData = (spender: Word, amount: Word): Hex => calldata("approve(address,uint256)", spender, amount);
/** deposit(uint256 _amount) on stPNK. */
export const depositData = (amount: Word): Hex => calldata("deposit(uint256)", amount);
/** withdraw(uint256 _amount) on stPNK. */
export const withdrawData = (amount: Word): Hex => calldata("withdraw(uint256)", amount);

/** getAmountsIn(uint256 amountOut, address[] path): head (amountOut, offset 0x40), then the path. */
export function getAmountsInData(amount: bigint, path: readonly Hex[]): Hex {
  const selector = toFunctionSelector("getAmountsIn(uint256,address[])");
  return `${selector}${word(amount)}${word(0x40)}${word(path.length)}${path.map(word).join("")}`;
}

/** swapETHForExactTokens(uint256 amountOut, address[] path, address to, uint256 deadline): head (amountOut, offset
 * 0x80, to, deadline), then the path. */
export function swapData(amount: bigint, path: readonly Hex[], to: Hex, deadline: bigint): Hex {
  const selector = toFunctionSelector("swapETHForExactTokens(uint256,address[],address,uint256)");
  return `${selector}${word(amount)}${word(0x80)}${word(to)}${word(deadline)}${word(path.length)}${path
    .map(word)
    .join("")}`;
}

export interface BuySpec {
  /** PNK.balanceOf(pair). */
  liquidity: bigint;
  /** getAmountsIn(amount, [WETH, PNK]) per amount: the ETH cost; an amount not listed fails (as a revert would). */
  costs: [amount: bigint, cost: bigint][];
  /** PNK.balanceOf(account), for the re-read after a swap. */
  pnkBalance?: bigint;
  account?: Hex;
}

/** The answers readBuyPnkQuote needs (ETH balances come through eth_getBalance, answered by the test). */
export function buyAnswers(spec: BuySpec): Answer[] {
  const { pinakion, uniswapV2Router02, uniswapV2Factory } = addresses[1];
  const list: Answer[] = [
    { chainId: 1, to: uniswapV2Router02, data: calldata("WETH()"), result: words(WETH) },
    {
      chainId: 1,
      to: uniswapV2Factory,
      data: calldata("getPair(address,address)", WETH, pinakion),
      result: words(PAIR),
    },
    { chainId: 1, to: pinakion, data: calldata("balanceOf(address)", PAIR), result: words(spec.liquidity) },
  ];
  for (const [amount, cost] of spec.costs)
    list.push({
      chainId: 1,
      to: uniswapV2Router02,
      data: getAmountsInData(amount, [WETH, pinakion]),
      // uint256[] amounts: offset 0x20, length 2, [cost, amount].
      result: words(0x20, 2, cost, amount),
    });
  if (spec.account !== undefined && spec.pnkBalance !== undefined)
    list.push({
      chainId: 1,
      to: pinakion,
      data: calldata("balanceOf(address)", spec.account),
      result: words(spec.pnkBalance),
    });
  return list;
}
