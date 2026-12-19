import { courtChainOfSegment } from "./paths.ts";

/** The header menu's in-app items. */
export type MenuItem = "home" | "courts" | "cases";

/**
 * The menu item the current page selects, from the path after its chain segment (the whole path without one): an empty
 * rest or `/` is Home, `/courts` and below Courts, `/cases` and below My Cases, anything else none. So a case selects My
 * Cases whatever its number, and a page on another chain than the header's still selects its item.
 */
export function selectedMenuItem(pathname: string): MenuItem | undefined {
  const [, first = ""] = pathname.split("/");
  const rest = courtChainOfSegment(first) === undefined ? pathname : pathname.slice(first.length + 1);
  const path = rest === "" ? "/" : rest;
  if (path === "/") return "home";
  if (path === "/courts" || path.startsWith("/courts/")) return "courts";
  if (path === "/cases" || path.startsWith("/cases/")) return "cases";
  return undefined;
}
