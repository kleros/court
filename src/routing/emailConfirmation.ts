import {
  courtChainIds,
  parseEmailConfirmation,
  type EmailConfirmationOutcome,
  type EmailConfirmationParams,
} from "../core/index.ts";

/** The path of the confirmation page an email confirmation link carries in its hash. */
const LINK_MARKER = "/settings/email-confirmation";

/** The paths that show the confirmation: the home page, with or without its chain. */
const HOME_PATHS = new Set([
  "/",
  ...courtChainIds.flatMap((chainId) => [`/${String(chainId)}`, `/${String(chainId)}/`]),
]);

/**
 * The document's one confirmation operation: the link this document was opened with, owned by the history entry it
 * arrived on, which routing marks with `entryId` in its navigation state. The id is random, so it says nothing about
 * the link. `params` is dropped once the operation starts.
 */
let held: { readonly entryId: string; params?: EmailConfirmationParams } | undefined;
let started: Promise<EmailConfirmationOutcome> | undefined;

/**
 * Boot step 2, before anything reads the address bar: when the hash carries a confirmation link, reads its address and
 * token (holding them when the link opens the home page), then removes both from the address bar, the hash whole. An
 * `address` and `token` pair in the search without the link's hash is removed too, because the wallet's analytics
 * event records the page URL. Other search parameters stay. Throws when the address bar cannot be cleaned, so boot can
 * stop before anything reads it.
 */
export function captureEmailConfirmation(win: Window): void {
  const { location, history } = win;
  const url = new URL(location.href);
  const isLink = location.hash.includes(LINK_MARKER);
  const hasPair = url.searchParams.has("address") && url.searchParams.has("token");
  if (!isLink && !hasPair) return;
  if (isLink && HOME_PATHS.has(location.pathname)) {
    held = {
      entryId: win.crypto.randomUUID(),
      params: parseEmailConfirmation({ search: location.search, hash: location.hash }),
    };
  }
  if (url.searchParams.has("address")) url.searchParams.delete("address");
  if (url.searchParams.has("token")) url.searchParams.delete("token");
  if (isLink) url.hash = "";
  history.replaceState(history.state, "", url.href);
}

/** The id of the history entry that owns this document's confirmation, while there is one. */
export function emailConfirmationEntry(): string | undefined {
  return held?.entryId;
}

/**
 * Starts this document's confirmation with `run`, once: the first call for the owning entry's id runs it with the
 * link's values and forgets them; every later call with that id (a remount, Back to that entry) gets the same promise.
 * Undefined for any other id, or when this document holds no confirmation.
 */
export function startEmailConfirmation(
  entryId: string,
  run: (params: EmailConfirmationParams) => Promise<EmailConfirmationOutcome>,
): Promise<EmailConfirmationOutcome> | undefined {
  if (held === undefined || held.entryId !== entryId) return undefined;
  if (started === undefined) {
    const params = held.params ?? { ok: false };
    delete held.params;
    started = run(params);
  }
  return started;
}
