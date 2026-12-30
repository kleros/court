import { DEFAULT_IPFS_GATEWAY } from "../core/index.ts";

/**
 * The Kleros sites a link in creator text (a court policy, later a case description) opens with no warning: each origin
 * exactly, https and no port, never a wildcard. Edit the list here.
 */
export const KLEROS_SITES: readonly string[] = Object.freeze([
  "https://court.kleros.io",
  "https://curate.kleros.io",
  "https://v2.proofofhumanity.id",
  "https://resolve.kleros.io",
  "https://escrow.kleros.io",
  "https://governor.kleros.io",
  "https://governance.kleros.io",
  "https://blog.kleros.io",
]);

/**
 * Kleros' file servers: the one core downloads every file from, and the older one that policies still
 * link to. Anyone can upload a page there, so a link to them opens directly only when the server says the file is not a
 * page; the app asks each of them (connect-src lists both from here).
 */
export const KLEROS_FILE_SERVERS: readonly string[] = Object.freeze([DEFAULT_IPFS_GATEWAY, "https://ipfs.kleros.io"]);
