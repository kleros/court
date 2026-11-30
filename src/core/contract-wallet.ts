import { isAddress } from "viem";
import { readClient } from "./client.ts";
import type { CourtConfig } from "./config.ts";
import { Period } from "./dispute.ts";

/**
 * D-20 (contract wallets): the detection today's app-wide banner uses (master src/components/smart-contract-wallet-
 * warning.js): an account with code on chain is a contract wallet, except code starting 0xef0100 (an EIP-7702
 * delegated account); a failed read counts as not a contract. The code is read on the court's read RPC. Nothing is
 * blocked by it.
 *
 * Exports and the screens that use them (spec):
 * - isContractWallet: the app-wide contract-wallet banner (01) and the vote panel's line (07.2).
 * - showSameBrowserLine: the vote panel's "Reveal from this same browser" line before a hidden-court commit (D-20,
 *   07.2).
 */

const EIP7702_PREFIX = "0xef0100";

const HEX_CODE = /^0x(?:[0-9a-fA-F]{2})*$/;

/** eth_getCode(account, latest) on the chain's read RPC: true for code that is not empty and not 0xef0100...; false
 * for no code, an answer that is not hex code, a read error or a value that is not an address. */
export async function isContractWallet(config: CourtConfig, chainId: number, account: unknown): Promise<boolean> {
  try {
    if (typeof account !== "string" || !isAddress(account, { strict: false })) return false;
    const code: unknown = await readClient(config, chainId).request({
      method: "eth_getCode",
      params: [account, "latest"],
    });
    if (typeof code !== "string" || !HEX_CODE.test(code)) return false;
    const text = code.toLowerCase();
    return text !== "0x" && !text.startsWith(EIP7702_PREFIX);
  } catch {
    return false;
  }
}

/** D-20: the line shows for a contract wallet in a hidden-votes court during the commit period. */
export function showSameBrowserLine(facts: {
  readonly contractWallet: boolean;
  readonly hiddenVotes: boolean;
  readonly period: number;
}): boolean {
  try {
    return facts.contractWallet === true && facts.hiddenVotes === true && facts.period === Period.commit;
  } catch {
    return false;
  }
}
