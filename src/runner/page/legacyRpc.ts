/** The address, without its key, of the Mainnet RPC that some reviewed scripts name in their own text. */
const LEGACY_RPC = "https://mainnet.infura.io/v3/";

/**
 * From here on a request for that RPC, whatever its key, goes to `target`, the court's read RPC for the chain of the
 * disputed contract: the scripts are published files, so the address in them cannot change. Null: there is no RPC to
 * send to, and requests leave as the script writes them.
 */
export function redirectLegacyRpc(target: string | null): void {
  if (target === null) return;
  const redirected = <T>(url: T) => (isLegacyRpc(url) ? target : url);

  const { open } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (...[method, url, ...rest]: unknown[]) {
    // Not a call with every argument named: an open given an undefined `async` is synchronous.
    Reflect.apply(open, this, [method, redirected(url), ...rest]);
  };
  const { fetch } = window;
  window.fetch = (input, init) => fetch(redirected(input), init);
}

/** Texts only: no reviewed script asks that RPC with a URL or a Request object. */
const isLegacyRpc = (url: unknown) =>
  typeof url === "string" && url.startsWith(LEGACY_RPC) && /^\w+$/.test(url.slice(LEGACY_RPC.length));
