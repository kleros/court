import { DEFAULT_IPFS_GATEWAY, KLEROSBOARD_URLS } from "../../core/index.ts";
import { KLEROS_FILE_SERVERS } from "../klerosHosts.ts";

/** What `public/_headers` carries in place of the app's policy until the build fills it in. */
export const APP_CSP_PLACEHOLDER = "__APP_CSP__";

/**
 * The settings that name an endpoint the app connects to, as src/env.ts reads them. Only these reach connect-src, never
 * every URL-shaped setting.
 */
export const ENDPOINT_SETTINGS = [
  "REACT_APP_WEB3_FALLBACK_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_BSC_TESTNET_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_UNICHAIN_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_POLYGON_HTTPS_URL",
  "REACT_APP_WEB3_FALLBACK_BASE_HTTPS_URL",
  "REACT_APP_SUBGRAPH_MAINNET_DISPLAY",
  "REACT_APP_SUBGRAPH_GNOSIS_DISPLAY",
  "REACT_APP_SUBGRAPH_CHIADO_DISPLAY",
  "REACT_APP_SUBGRAPH_SEPOLIA_DISPLAY",
  "REACT_APP_METAEVIDENCE_URL",
  "REACT_APP_JUSTIFICATIONS_URL",
  "REACT_APP_ATLAS_URI",
  "REACT_APP_SENTRY_ENDPOINT",
] as const;

/** The endpoint setting that holds Sentry's DSN: its origin is where the SDK sends reports. */
const SENTRY_SETTING = "REACT_APP_SENTRY_ENDPOINT";

/**
 * Court's form of a Sentry DSN, stricter than the SDK's own parse: `https://`, a public key as the user part (and a
 * secret, if any) of letters, digits and underscores as the SDK's pattern takes them, a host, an optional port, and a
 * last path segment that is wholly the project's number, before any query or fragment. It is matched against the text
 * as written, which src/env.ts hands the SDK, because the SDK parses that text and not the URL a browser would
 * normalise it to (a single slash after the scheme, or a backslash, is no DSN to the SDK). A value of any other form
 * fails the build, because a URL that is no DSN would add an origin to connect-src that the SDK never sends to, and the
 * SDK prints a value its pattern rejects to the console.
 */
const SENTRY_DSN = /^https:\/\/\w+(?::\w+)?@[\w.-]+(?::\d+)?\/(?:[^/?#\s\\]*\/)*\d+(?:[?#][^/\s\\]*)?$/;

/**
 * The wallet stack's fixed endpoints, each with the AppKit or WalletConnect code that connects to it (the versions in
 * package.json): AppKit's API and remote configuration (appkit-controllers ApiController baseUrl), its RPC
 * (BlockchainApiController baseUrl), its analytics events, which AppKit sends whatever its features say
 * (EventsController baseUrl), and WalletConnect's relay (@walletconnect/core's default relay URL).
 */
export const WALLET_CONNECT_SOURCES: readonly string[] = Object.freeze([
  "https://api.web3modal.org",
  "https://rpc.walletconnect.org",
  "https://pulse.walletconnect.org",
  "wss://relay.walletconnect.org",
]);

/**
 * WalletConnect's verify server, which a dapp's session request loads in a hidden frame (@walletconnect/core Verify
 * register, called by sign-client). AppKit's embedded wallet frame is never listed.
 */
export const WALLET_FRAME_SOURCES: readonly string[] = Object.freeze(["https://verify.walletconnect.org"]);

/** A bare origin: a scheme the app connects with, a concrete host and an optional port, and nothing after them. */
const BARE_ORIGIN = /^(?:https|wss):\/\/[^/?#\s;,'*]+$/;

/** An endpoint, named by where it came from (a setting or a core constant), never by its value. */
interface Endpoint {
  readonly name: string;
  readonly url: string;
}

/**
 * The origin of an endpoint: only its scheme, host and port leave this function, and no error carries any part of the
 * value, because endpoint URLs carry keys in their path, query or user part. A value the app could not connect to over
 * TLS, or one that does not parse, fails the build: a broken endpoint never ships silently.
 */
function endpointOrigin({ name, url }: Endpoint): string {
  if (!URL.canParse(url)) throw new Error(`${name} is not a URL.`);
  const parsed = new URL(url);
  if (name === SENTRY_SETTING && !SENTRY_DSN.test(url))
    throw new Error(`${name} is not a Sentry DSN of the form https://<public key>@<host>/<project number>.`);
  if (parsed.protocol !== "https:" && parsed.protocol !== "wss:")
    throw new Error(`${name} is not an https or wss URL. The build accepts only https and wss endpoints.`);
  const { origin } = parsed;
  if (!BARE_ORIGIN.test(origin)) throw new Error(`The source generated from ${name} is not a bare origin.`);
  return origin;
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The configured endpoints: each approved setting that is set, Kleros' file servers (the one core downloads files
 * from, and the older server that links in policy text are checked on) and klerosboard.
 */
function endpoints(env: Env): Endpoint[] {
  const configured: Endpoint[] = [];
  for (const name of ENDPOINT_SETTINGS) {
    const url = env[name]?.trim() ?? "";
    if (url !== "") configured.push({ name, url });
  }
  for (const [index, url] of KLEROS_FILE_SERVERS.entries())
    configured.push({ name: `KLEROS_FILE_SERVERS[${String(index)}]`, url });
  for (const [chainId, url] of Object.entries(KLEROSBOARD_URLS))
    configured.push({ name: `KLEROSBOARD_URLS[${chainId}]`, url });
  return configured;
}

const sortedUnique = (sources: readonly string[]) => [...new Set(sources)].sort((a, b) => a.localeCompare(b));

export function connectSources(env: Env): readonly string[] {
  return sortedUnique([...endpoints(env).map(endpointOrigin), ...WALLET_CONNECT_SOURCES]);
}

/** The app's enforced policy for this build's settings. */
export function buildAppCsp(env: Env): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // data: is the form EIP-6963 requires of a browser wallet's icon, which AppKit's Connect window shows.
    "img-src 'self' https: data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${connectSources(env).join(" ")}`,
    // Evidence displays load from this file server alone (core/evidence-display.ts).
    `frame-src 'self' ${sortedUnique([DEFAULT_IPFS_GATEWAY, ...WALLET_FRAME_SOURCES]).join(" ")}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join("; ");
}

/** Throws rather than return headers that would ship without the policy or with a broken header line. */
export function applyAppCsp(headers: string, policy: string): string {
  if (!headers.includes(APP_CSP_PLACEHOLDER))
    throw new Error(`The headers file has no ${APP_CSP_PLACEHOLDER} placeholder to replace.`);
  if (policy.includes(APP_CSP_PLACEHOLDER) || /[\r\n]/.test(policy))
    throw new Error("The generated policy is not a single header value.");
  // A replacer function, so a `$` in the policy is never read as a replacement pattern.
  return headers.replaceAll(APP_CSP_PLACEHOLDER, () => policy);
}
