import { nativeCoin, type CourtChainId } from "../../core/index.ts";

/** How a chain's native currency is shown: its symbol and the fraction digits of a balance and of a juror reward. */
export interface NativeUnit {
  readonly symbol: "ETH" | "xDAI" | "sETH";
  /** A balance: 4 digits, 2 for xDAI, whose cents are its smallest useful step. */
  readonly balanceDigits: number;
  /** A juror reward (Coherence Reward, Reward per coherent vote): 3 digits, 2 for xDAI. */
  readonly rewardDigits: number;
}

/** The native unit of `chainId`, the one table the header and the pages show native amounts with. */
export function nativeUnit(chainId: CourtChainId): NativeUnit {
  const symbol = nativeCoin(chainId);
  return symbol === "xDAI"
    ? { symbol, balanceDigits: 2, rewardDigits: 2 }
    : { symbol, balanceDigits: 4, rewardDigits: 3 };
}
