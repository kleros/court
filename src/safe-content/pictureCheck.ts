import { DEFAULT_IPFS_GATEWAY, isContentAddressed, isSafeNavigationUrl } from "../core/index.ts";
import { isAllowedPicture, isAllowedSoFar, PICTURE_LIMITS } from "./pictureBytes.ts";

/**
 * A picture written in creator text, by where its bytes are:
 * - `inline`: in the text itself, a base64 PNG, JPEG, GIF or WebP that passed the check;
 * - `file`: on the file server, which watchPicture checks;
 * - `website`: at any other https address; the picture is never asked for.
 */
export interface PictureSource {
  readonly kind: "inline" | "file" | "website";
  /** The address to draw or to link to. */
  readonly url: string;
}

const INLINE_PICTURE = /^data:image\/(?:png|jpe?g|gif|webp);base64,([a-z0-9+/=\s]+)$/i;

/** The inline picture `src`, when its bytes pass the check. */
function inlinePicture(src: string): string | undefined {
  // The formatter writes a space inside an address as %20; base64 has no use for either.
  const [url, base64] = INLINE_PICTURE.exec(src.trim().replaceAll("%20", "")) ?? [];
  if (url === undefined || base64 === undefined) return undefined;
  try {
    return isAllowedPicture(Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0))) ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The file server's address for a picture named by its content id: `ipfs://<id>`, `ipfs/<id>`, `/ipfs/<id>` or
 * `https://<any host>/ipfs/<id>`, each with a path or without. The id fixes the content, so the host it was written with
 * does not matter. Undefined unless the parsed address is still inside that id.
 */
function fileAddress(src: string): string | undefined {
  let path = src.trim();
  if (path.startsWith("ipfs://")) path = `/ipfs/${path.slice("ipfs://".length).replace(/[?#].*$/s, "")}`;
  else if (path.startsWith("ipfs/")) path = `/${path}`;
  else if (isSafeNavigationUrl(path)) path = new URL(path).pathname;
  if (path.startsWith("/ipfs/ipfs/")) path = path.slice("/ipfs".length);
  const id = /^\/ipfs\/([^/?#]+)(?:\/[^?#]*)?$/.exec(path)?.[1];
  // A server may read an encoded slash or backslash as a separator, and leave the id's folder with it.
  if (id === undefined || !isContentAddressed(`/ipfs/${id}`) || /%(?:2f|5c)/i.test(path)) return undefined;
  const url = new URL(path, DEFAULT_IPFS_GATEWAY);
  return `${url.pathname}/`.startsWith(`/ipfs/${id}/`) ? url.href : undefined;
}

/** Where a picture's bytes are; undefined for one that is never shown. */
export function pictureSource(src: unknown): PictureSource | undefined {
  if (typeof src !== "string") return undefined;
  const inline = inlinePicture(src);
  if (inline !== undefined) return { kind: "inline", url: inline };
  const file = fileAddress(src);
  if (file !== undefined) return { kind: "file", url: file };
  return isSafeNavigationUrl(src) ? { kind: "website", url: new URL(src.trim()).href } : undefined;
}

/** How much of a file is read before its first check, which ends the download of one that cannot pass. */
const HEAD_BYTES = 65_536;
const CHECK_TIMEOUT_MS = 30_000;
const MAX_CHECKS = 4;

/** The checks that download now, and those that wait for one of them to end. */
let running = 0;
const waiting: (() => void)[] = [];

async function takeTurn(): Promise<void> {
  if (running < MAX_CHECKS) running++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
}

function endTurn(): void {
  const next = waiting.shift();
  if (next === undefined) running--;
  else next();
}

function join(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** The whole file; undefined as soon as its first bytes or its length rule it out. */
async function download(body: ReadableStream<Uint8Array>): Promise<Uint8Array | undefined> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let headChecked = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return join(chunks, length);
    chunks.push(value);
    length += value.length;
    if (!headChecked && length >= HEAD_BYTES) {
      headChecked = true;
      if (!isAllowedSoFar(join(chunks, length).subarray(0, HEAD_BYTES))) return undefined;
    }
    if (length > PICTURE_LIMITS.bytes) return undefined;
  }
}

/** Whether the file at `url` is a picture that may be shown. An abort of `controller` ends the check, as a no. */
async function checkFile(url: string, controller: AbortController): Promise<boolean> {
  await takeTurn();
  const timeout = setTimeout(() => {
    controller.abort();
  }, CHECK_TIMEOUT_MS);
  try {
    const { ok, body } = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    const bytes = ok && body !== null ? await download(body) : undefined;
    return bytes !== undefined && isAllowedPicture(bytes);
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
    // Ends a download that was not read to its end.
    controller.abort();
    endTurn();
  }
}

interface SharedCheck {
  readonly allowed: Promise<boolean>;
  readonly controller: AbortController;
  /** How many pictures on the page wait for it or show its result. */
  pictures: number;
}

/** The checks in use, by address. */
const checks = new Map<string, SharedCheck>();

/**
 * Checks the file server's picture at `url` and reports whether it may be shown. Every picture on the page with that
 * address shares one check and one download; the function it returns ends one picture's share, and the last one to leave
 * stops the check and forgets its result.
 */
export function watchPicture(url: string, onChecked: (allowed: boolean) => void): () => void {
  let check = checks.get(url);
  if (check === undefined) {
    const controller = new AbortController();
    check = { allowed: checkFile(url, controller), controller, pictures: 0 };
    checks.set(url, check);
  }
  const shared = check;
  shared.pictures++;
  let left = false;
  void shared.allowed.then((allowed) => {
    if (!left) onChecked(allowed);
  });
  return () => {
    left = true;
    shared.pictures--;
    if (shared.pictures > 0) return;
    checks.delete(url);
    shared.controller.abort();
  };
}
