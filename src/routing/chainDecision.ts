import { isCourtChainId, type CourtChainId } from "../core/index.ts";
import type { PageKind } from "./routes.ts";

/** The page a URL shows; `email-confirmation` is the home page of the entry that holds the confirmation link. */
export type RouteKind = PageKind | "email-confirmation" | "outside";

/** The wallet as the decision reads it; a connected wallet's chainId is undefined on a network it did not name. */
export type DecisionWallet =
  | { readonly kind: "none" }
  | { readonly kind: "restoring" }
  | { readonly kind: "connected"; readonly chainId: number | undefined };

/**
 * How the page came to this decision: `arrival` (a link, a typed URL, a load, or a path this document already showed),
 * `history-move` (Back or Forward to a path this document has not shown since the wallet last changed chain, or the
 * first page of a document Back or Forward loaded or a URL naming no chain opened), `wallet-change` (the connected
 * wallet moved from one chain to another), `connect` (the first decision of a connection the user's Connect press
 * brought).
 */
export type Navigation = "arrival" | "history-move" | "wallet-change" | "connect";

export type ChainDecision =
  | { readonly kind: "render" }
  /** Render the page with the switch dialog over it (the case page: the dialog only). */
  | { readonly kind: "gate" }
  /** Show the same page on `chainId`, replacing the history entry. */
  | { readonly kind: "replace"; readonly chainId: CourtChainId }
  | { readonly kind: "unsupported" };

interface DecisionInput {
  readonly route: RouteKind;
  /** The URL's chain; undefined outside a chain prefix. */
  readonly pageChain: CourtChainId | undefined;
  readonly wallet: DecisionWallet;
  readonly navigation: Navigation;
}

const RENDER: ChainDecision = { kind: "render" };
const GATE: ChainDecision = { kind: "gate" };
const UNSUPPORTED: ChainDecision = { kind: "unsupported" };
const replace = (chainId: CourtChainId): ChainDecision => ({ kind: "replace", chainId });

/**
 * Which chain a page shows when the URL's chain and the wallet's differ. The URL's chain is shown unless a connected
 * wallet is on another court chain; then the page follows the wallet when the wallet changed chain, on Buy PNK and
 * Convert PNK, after a Connect press brought the connection, and on Back or Forward, to a page other than a case;
 * elsewhere it shows the switch dialog, which asks the wallet to switch only when its button is pressed. A case never
 * follows silently, because the same number is another case on another chain. Nothing here reloads the page. The rows
 * are tried in order; the first that matches decides.
 */
export function chainDecision({ route, pageChain, wallet, navigation }: DecisionInput): ChainDecision {
  if (wallet.kind === "connected" && (wallet.chainId === undefined || !isCourtChainId(wallet.chainId)))
    return UNSUPPORTED;
  if (wallet.kind === "none") return RENDER;
  if (wallet.kind === "restoring") return RENDER;
  const walletChain = wallet.chainId as CourtChainId;
  if (navigation === "wallet-change" && walletChain !== pageChain)
    // No destination is built from a case segment that does not parse.
    return route === "invalid-case" ? RENDER : replace(walletChain);
  if (route === "outside") return RENDER;
  if (walletChain === pageChain) return RENDER;
  if (route === "tokens" || route === "convert") return replace(walletChain);
  if (navigation === "connect" || navigation === "history-move") {
    switch (route) {
      case "home":
      case "email-confirmation":
      case "courts":
      case "cases":
        return replace(walletChain);
      case "case":
        return GATE;
      case "not-found":
      case "invalid-case":
        return RENDER;
    }
  }
  switch (route) {
    case "home":
    case "courts":
    case "cases":
    case "case":
      return GATE;
    case "email-confirmation":
    case "not-found":
    case "invalid-case":
      return RENDER;
  }
}
