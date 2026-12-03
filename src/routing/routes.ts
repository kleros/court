import { matchRoutes, type RouteObject } from "react-router";
import type { CourtChainId } from "../core/index.ts";
import { courtChainOfSegment, parseCaseId } from "./paths.ts";

/** A route of the table, by the id it carries. */
export type RouteId =
  "root" | "chain" | "home" | "courts" | "join" | "cases" | "case" | "tokens" | "convert" | "not-found" | "outside";

/** A route of the table without its element; AppRouting adds the elements. */
export interface AppRoute {
  readonly id: RouteId;
  readonly path?: string;
  readonly index?: true;
  readonly children?: readonly AppRoute[];
}

/**
 * The one route table: AppRouting renders it and the unprefixed redirect and the chain decision match URLs against it.
 * react-router matches paths ignoring letter case and a trailing slash, and has no pattern for a chain, so `:chain`
 * matches any first segment and the chain layout checks it (courtChainOfSegment).
 */
export const ROUTES: readonly AppRoute[] = [
  { id: "root", index: true },
  {
    id: "chain",
    path: ":chain",
    children: [
      { id: "home", index: true },
      { id: "courts", path: "courts" },
      { id: "join", path: "courts/join" },
      { id: "cases", path: "cases" },
      { id: "case", path: "cases/:id" },
      { id: "tokens", path: "tokens" },
      { id: "convert", path: "convert-pnk" },
      { id: "not-found", path: "*" },
    ],
  },
  { id: "outside", path: "*" },
];

/** The kind of page a URL shows, as the chain decision reads it: Join a Court is a Courts page. */
export type PageKind = "home" | "courts" | "cases" | "case" | "invalid-case" | "tokens" | "convert" | "not-found";

export type RouteMatch =
  | { readonly kind: PageKind; readonly pageChain: CourtChainId; readonly caseId?: bigint }
  /** No court chain in the first segment, or no segment: the unprefixed rule or the 404 outside a chain. */
  | { readonly kind: "outside" };

/** What `pathname` shows, from the route table. */
export function matchPath(pathname: string): RouteMatch {
  const matches = matchRoutes(ROUTES as RouteObject[], pathname);
  // react-router matches no route, not even `*`, when a segment holds a line break: a 404, on the chain it names.
  if (matches === null) {
    const pageChain = courtChainOfSegment(pathname.split("/")[1]);
    return pageChain === undefined ? { kind: "outside" } : { kind: "not-found", pageChain };
  }
  const [first, last] = [matches[0], matches.at(-1)];
  const pageChain = first?.route.id === "chain" ? courtChainOfSegment(first.params.chain) : undefined;
  if (pageChain === undefined || last === undefined) return { kind: "outside" };
  const id = last.route.id as RouteId;
  if (id === "case") {
    const caseId = parseCaseId(last.params.id ?? "");
    return caseId === undefined ? { kind: "invalid-case", pageChain } : { kind: "case", pageChain, caseId };
  }
  return { kind: id === "join" ? "courts" : (id as PageKind), pageChain };
}
