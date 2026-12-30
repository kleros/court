import { getAddress, type Address } from "viem";
import type { CourtChainId } from "./chains.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { REVIEWED_DISPLAYS } from "./evidence-display-list.ts";
import { isContentAddressed, isSafeNavigationUrl, toHttpUrl, toIpfsPath } from "./ipfs.ts";
import { getRealityProxy } from "./reality-proxies.ts";
import type { RealityQuestionInfo } from "./reality-ruling-options.ts";

/**
 * The page a case file names to show what the dispute is about.
 * - `frame`: `src` is its address on our file server with its parameters. `reviewed`: Kleros reviewed the page
 *   (core/evidence-display-list.ts).
 * - `elsewhere`: `url` is the case file's own https address. The parameters are left out, because they hold our RPCs.
 */
type EvidenceDisplay =
  | { readonly kind: "frame"; readonly src: string; readonly reviewed: boolean }
  | { readonly kind: "elsewhere"; readonly url: string };

/** The old token list on Mainnet: its disputes get this page, whatever address their case files name. */
const TOKEN_LIST = "0xebcf3bca271b26ae4b162ba560e243055af0e679";
const TOKEN_LIST_DISPLAY = "QmYs17mAJTaQwYeXNTb6n4idoQXmRcAjREeUdjJShNSeKh/index.html";

/** The Base-Ethereum Foreign Proxy: the registry gives it no useNativeDisplay, though the same holds for its pages. */
const OLDER_BASE = "0xf0b37feda6cdf5f78b37e1fbccc24969059f2044";

interface DisplayDispute {
  readonly chainId: CourtChainId;
  readonly disputeId: bigint;
  /** disputes(id).arbitrated as readDispute gives it, checksummed. */
  readonly arbitrated: Address;
}

/** The fields read from a case file, as the checks of core/casefile.ts leave them. */
interface DisplayFields {
  readonly evidenceDisplayInterfaceURI?: string | null;
  readonly arbitratorChainID?: number | string | null;
  readonly arbitrableChainID?: number | string | null;
  readonly _v?: unknown;
}

/** The question line and the notice inputs of a case file, as loadCaseFile leaves them. */
interface QuestionFields {
  readonly question?: string | null;
  readonly realityQuestion?: Partial<RealityQuestionInfo>;
}

/**
 * The evidence display of a dispute, from the case file loadCaseFile returned; undefined when the file names none or,
 * the old token list aside, an address that is neither content-addressed nor https. Only a content-addressed page is
 * framed, so a frame always loads from our file server, never from the court's origin or another site.
 */
export function evidenceDisplay(
  config: CourtConfig,
  dispute: DisplayDispute,
  caseFile: unknown,
): EvidenceDisplay | undefined {
  const file = caseFile as DisplayFields;
  if (!file.evidenceDisplayInterfaceURI) return undefined;
  const uri =
    dispute.arbitrated.toLowerCase() === TOKEN_LIST ? TOKEN_LIST_DISPLAY : file.evidenceDisplayInterfaceURI.trim();
  if (isContentAddressed(uri))
    return {
      kind: "frame",
      src: `${toHttpUrl(config, uri)}?${parameters(config, dispute, file)}`,
      reviewed: REVIEWED_DISPLAYS.includes(toIpfsPath(uri)),
    };
  // Without its slashes, "https:" and a path would be a link inside the court.
  return uri.startsWith("https://") && isSafeNavigationUrl(uri) ? { kind: "elsewhere", url: uri } : undefined;
}

/**
 * The address on reality.eth of a dispute's question, for a contract whose evidence displays cannot look the question
 * up. Only for a question that core verified on the chain and that the file's question line begins with, so the link
 * leads to the question the page shows. The file is one that loadCaseFile returned: its `realityQuestion` is core's, but
 * of a stored copy's only the status and the title are checked there.
 */
export function questionPage(chainId: CourtChainId, arbitrated: Address, caseFile: unknown): string | undefined {
  const proxy = getRealityProxy(chainId, arbitrated);
  if (proxy?.useNativeDisplay !== true && proxy?.proxy !== OLDER_BASE) return undefined;
  const { question, realityQuestion } = caseFile as QuestionFields;
  const { status, divergent, questionId, title } = realityQuestion ?? {};
  if (status !== "verified" || divergent !== false) return undefined;
  if (typeof questionId !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(questionId)) return undefined;
  if (!title?.trim() || !question?.startsWith(title)) return undefined;
  return `https://reality.eth.limo/#!/network/${proxy.realityChainId}/question/${proxy.reality}-${questionId}`;
}

/**
 * What a display reads from its address. The names, their order, the checksummed addresses and both encodings are
 * fixed: the pages are published and decode the text by hand.
 */
function parameters(
  config: CourtConfig,
  { chainId, disputeId, arbitrated }: DisplayDispute,
  file: DisplayFields,
): string {
  const arbitratorChainID = file.arbitratorChainID ?? chainId;
  const arbitrableChainID = file.arbitrableChainID ?? arbitratorChainID;
  // Not readRpcUrl, which throws: a chain we have no RPC for must not take the case page down.
  const rpcUrl = (id: number | string) => config.rpcUrls[id as number] || null;
  const values = {
    disputeID: disputeId.toString(),
    chainID: chainId,
    arbitratorContractAddress: getAddress(contractAddress(config, chainId, "klerosLiquid")),
    arbitratorJsonRpcUrl: rpcUrl(arbitratorChainID),
    arbitratorChainID,
    arbitrableContractAddress: arbitrated,
    arbitrableChainID,
    arbitrableJsonRpcUrl: rpcUrl(arbitrableChainID),
  };
  const { _v = "0" } = file;
  if (_v === "0") return encodeURIComponent(JSON.stringify(values));
  // Empty, not "null": the pages would take that word for an address.
  return new URLSearchParams(Object.entries(values).map(([name, value]) => [name, String(value ?? "")])).toString();
}
