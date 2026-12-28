import type { CourtChainId } from "../../core/index.ts";
import { useSubject } from "../../routing/index.ts";
import type { LeavingLinkProps } from "../../safe-content/index.ts";
import { PolicyLink } from "../../widgets/index.ts";

const DISPUTE_RESOLVER = "https://resolve.kleros.io";

/** The path of a case in the Dispute Resolver that names no chain, whatever follows the number. */
const RESOLVER_CASE = /^\/(?:interact|cases)\/(\d+)(?:\/.*)?$/;

/**
 * `href`, with the case's chain added when it is a Dispute Resolver case that names none: the Dispute Resolver would
 * show the case of that number on another chain. Its default script writes such links into case files.
 */
export function withCaseChain(href: string, chainId: CourtChainId): string {
  if (!href.startsWith(`${DISPUTE_RESOLVER}/`)) return href;
  const { pathname, search, hash } = new URL(href);
  const id = RESOLVER_CASE.exec(pathname)?.[1];
  return id === undefined ? href : `${DISPUTE_RESOLVER}/${chainId}/cases/${id}${search}${hash}`;
}

/** A link of the case that leaves the court: the pages' creator link, a Dispute Resolver case on the case's chain. */
export function CaseLink(props: LeavingLinkProps) {
  const { chainId } = useSubject();
  return <PolicyLink {...props} href={withCaseChain(props.href, chainId)} />;
}
