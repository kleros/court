import { IPFS_GATEWAY } from "./ipfs";

export const LIMITS = {
  maxSide: 8192,
  maxPixels: 50000000,
  maxBytes: 20000000,
  maxFrames: 1000,
  headBytes: 65536,
};

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/;

const GATEWAY_ORIGIN = new URL(IPFS_GATEWAY).origin;

export function toGatewayUrl(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  let path = value.trim();
  if (path.startsWith("ipfs://")) path = "/ipfs/" + path.slice(7).replace(/[?#].*$/, "");
  else if (path.startsWith("ipfs/")) path = "/" + path;
  else if (/^https:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return null;
    }
  }
  if (path.startsWith("/ipfs/ipfs/")) path = path.slice(5);
  if (/%(?:2f|5c)/i.test(path)) return null;
  const match = /^\/ipfs\/([^/?#]+)(\/[^?#]*)?$/.exec(path);
  if (!match || !CID.test(match[1])) return null;
  const url = new URL(path, GATEWAY_ORIGIN);
  const segments = url.pathname.split("/");
  return url.origin === GATEWAY_ORIGIN && segments[1] === "ipfs" && segments[2] === match[1] ? url.href : null;
}

const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const ascii = (b, i, n) => String.fromCodePoint(...b.subarray(i, i + n));
// Compares four bytes with an ASCII tag without allocating, since chunk walks can run over megabytes.
const isTag = (b, i, tag) =>
  b[i] === tag.codePointAt(0) &&
  b[i + 1] === tag.codePointAt(1) &&
  b[i + 2] === tag.codePointAt(2) &&
  b[i + 3] === tag.codePointAt(3);

function png(b) {
  if (b.length < 24 || u32(b, 0) !== 0x89504e47 || ascii(b, 12, 4) !== "IHDR") return null;
  let frames = 0;
  for (let i = 8; i + 8 <= b.length; ) {
    // Decoders skip an acTL with a bad CRC and use the next one, so only a single valid acTL is accepted.
    if (isTag(b, i + 4, "acTL")) {
      if (frames || i + 12 > b.length || u32(b, i) !== 8 || u32(b, i + 8) === 0) return null;
      frames = u32(b, i + 8);
    }
    if (isTag(b, i + 4, "IDAT")) break;
    i += 12 + u32(b, i);
  }
  return { format: "png", width: u32(b, 16), height: u32(b, 20), frames: Math.max(1, frames) };
}

const isJpegFrameHeader = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

// Calls visit(marker, offset) per marker until it returns false or EOI. Skips other bytes up to the next marker, as
// libjpeg does. SOI, TEM and RSTn have no length. Returns false on a reserved marker or a segment length below 2.
function walkJpeg(b, visit) {
  for (let i = 2; i + 3 < b.length; ) {
    if (b[i] !== 0xff || b[i + 1] === 0x00 || b[i + 1] === 0xff) {
      i++;
      continue;
    }
    const m = b[i + 1];
    if (m === 0xd9 || !visit(m, i)) return true;
    if (m >= 0x02 && m <= 0xbf) return false;
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = (b[i + 2] << 8) | b[i + 3];
    if (length < 2) return false;
    i += 2 + length;
  }
  return true;
}

function jpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let info = null;
  const wellFormed = walkJpeg(b, (m, i) => {
    if (!isJpegFrameHeader(m)) return true;
    if (i + 9 <= b.length) {
      info = { format: "jpeg", height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8], frames: 1 };
    }
    return false;
  });
  return wellFormed ? info : null;
}

// Counts image descriptors by walking GIF blocks; a byte scan miscounts because 0x2C occurs inside LZW data.
function gif(b) {
  if (b.length < 13 || !ascii(b, 0, 6).startsWith("GIF8")) return null;
  const skipSubBlocks = (i) => {
    while (i < b.length && b[i] !== 0) i += b[i] + 1;
    return i + 1;
  };
  let i = 13 + (b[10] & 0x80 ? 3 << ((b[10] & 7) + 1) : 0);
  let frames = 0;
  let width = u16le(b, 6);
  let height = u16le(b, 8);
  while (i < b.length) {
    const block = b[i];
    if (block === 0x2c) {
      if (i + 10 > b.length) break;
      frames++;
      // Decoders grow the canvas to fit a frame larger than the logical screen.
      width = Math.max(width, u16le(b, i + 1) + u16le(b, i + 5));
      height = Math.max(height, u16le(b, i + 3) + u16le(b, i + 7));
      const packed = b[i + 9];
      i += 10 + (packed & 0x80 ? 3 << ((packed & 7) + 1) : 0);
      i = skipSubBlocks(i + 1);
    } else if (block === 0x21) {
      // A graphic control extension always holds 4 bytes.
      if (b[i + 1] === 0xf9 && b[i + 2] !== 4) return null;
      // An application extension has an 11-byte header, then a 3-byte data sub-block or the terminator.
      if (b[i + 1] === 0xff && (b[i + 2] !== 11 || (i + 14 < b.length && b[i + 14] !== 3 && b[i + 14] !== 0)))
        return null;
      i = skipSubBlocks(i + 2);
    } else break;
  }
  return { format: "gif", width, height, frames: Math.max(1, frames) };
}

function webp(b) {
  if (b.length < 30 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const kind = ascii(b, 12, 4);
  if (kind === "VP8X") {
    const frames = b[20] & 0x02 ? countWebpFrames(b) : 1;
    return { format: "webp", width: u24le(b, 24) + 1, height: u24le(b, 27) + 1, frames };
  }
  if (kind === "VP8L") {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, frames: 1 };
  }
  if (kind === "VP8 ")
    return { format: "webp", width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff, frames: 1 };
  return null;
}

// True when an ANMF payload is an optional ALPH chunk, then one VP8 or VP8L chunk ending at the frame's declared end.
function isPlainWebpFrame(b, start, end) {
  let j = start;
  if (j + 8 <= end && isTag(b, j, "ALPH")) {
    const alphaSize = u32le(b, j + 4);
    j += 8 + alphaSize + (alphaSize & 1);
  }
  if (j + 8 > end || !(isTag(b, j, "VP8 ") || isTag(b, j, "VP8L"))) return false;
  const size = u32le(b, j + 4);
  const imageEnd = j + 8 + size;
  return imageEnd === end || imageEnd + (size & 1) === end;
}

// Animated WebP stores one ANMF chunk per frame, with a 16-byte header. A malformed frame counts as unbounded, and so
// does a frame cut off at the end of `b` when `complete` says `b` is the whole file.
function countWebpFrames(b, complete = false) {
  let frames = 0;
  for (let i = 12; i + 8 <= b.length; ) {
    const size = u32le(b, i + 4);
    if (isTag(b, i, "ANMF")) {
      frames++;
      const cut = i + 8 + size > b.length;
      if (cut ? complete : !isPlainWebpFrame(b, i + 8 + 16, i + 8 + size)) return Infinity;
    }
    i += 8 + size + (size & 1);
  }
  return Math.max(1, frames);
}

function svg(b) {
  const text = new TextDecoder().decode(b.subarray(0, 512)).trimStart().toLowerCase();
  return text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"))
    ? { format: "svg", width: 0, height: 0, frames: 1 }
    : null;
}

export function readImageSize(bytes) {
  return png(bytes) ?? jpeg(bytes) ?? gif(bytes) ?? webp(bytes) ?? svg(bytes);
}

export function isAllowedSize(info, limits = LIMITS) {
  if (!info) return false;
  if (info.format === "svg") return false;
  const { width, height, frames } = info;
  return (
    width > 0 &&
    height > 0 &&
    width <= limits.maxSide &&
    height <= limits.maxSide &&
    frames <= limits.maxFrames &&
    width * height * frames <= limits.maxPixels
  );
}

const concat = (chunks, total) => {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
};

const isGatewayUrl = (url) => toGatewayUrl(url) === url;
const isJpegStart = (b) => b[0] === 0xff && b[1] === 0xd8;

// A JPEG's size can sit after large metadata, so an unparsed JPEG head is decided on the full body instead.
function checkHead(head, limits) {
  const info = readImageSize(head);
  if (!info) return isJpegStart(head) ? null : false;
  return isAllowedSize(info, limits) ? info : false;
}

async function readCapped(reader, limits) {
  const chunks = [];
  let total = 0;
  let headInfo = null;
  let headDone = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: concat(chunks, total), headInfo };
    chunks.push(value);
    total += value.length;
    if (!headDone && total >= limits.headBytes) {
      headDone = true;
      headInfo = checkHead(concat(chunks, total).subarray(0, limits.headBytes), limits);
      if (headInfo === false) return null;
    }
    if (total > limits.maxBytes) return null;
  }
}

const MAX_JPEG_SCANS = 32;

// True when a JPEG has exactly one frame header and at most MAX_JPEG_SCANS scans.
function isPlainJpeg(b) {
  let frames = 0;
  let scans = 0;
  const wellFormed = walkJpeg(b, (m) => {
    if (isJpegFrameHeader(m)) frames++;
    if (m === 0xda) scans++;
    return frames <= 1 && scans <= MAX_JPEG_SCANS;
  });
  return wellFormed && frames === 1 && scans <= MAX_JPEG_SCANS;
}

function checkBody({ bytes, headInfo }, limits) {
  const info = readImageSize(bytes);
  if (!info || (headInfo && info.format !== headInfo.format)) return null;
  if (info.format === "webp" && countWebpFrames(bytes, true) === Infinity) return null;
  if (!isAllowedSize(info, limits) || bytes.length > limits.maxBytes) return null;
  return info.format !== "jpeg" || isPlainJpeg(bytes) ? info : null;
}

const FETCH_TIMEOUT_MS = 30000;
const MAX_CONCURRENT_CHECKS = 4;
let runningChecks = 0;
const waitingChecks = [];

// Resolves true once a slot is taken, or false if the signal aborts while the check is queued.
function acquireCheck(signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    if (runningChecks < MAX_CONCURRENT_CHECKS) {
      runningChecks++;
      return resolve(true);
    }
    const start = () => {
      if (signal) signal.removeEventListener("abort", cancel);
      runningChecks++;
      resolve(true);
    };
    const cancel = () => {
      const index = waitingChecks.indexOf(start);
      if (index >= 0) waitingChecks.splice(index, 1);
      resolve(false);
    };
    waitingChecks.push(start);
    if (signal) signal.addEventListener("abort", cancel, { once: true });
  });
}

function releaseCheck() {
  runningChecks--;
  const next = waitingChecks.shift();
  if (next) next();
}

// Aborts when the caller's signal aborts or after FETCH_TIMEOUT_MS, so a stalled host cannot hold a check open.
function withTimeout(signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  if (signal?.aborted) controller.abort();
  else if (signal) signal.addEventListener("abort", () => controller.abort(), { once: true });
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

// One plain GET, since Range is not CORS-safelisted on every host. Gateway content is fixed by its CID, so its URL is
// returned; other hosts get a blob: copy, which the caller revokes. SVG is refused from every host.
export async function loadCheckedImage(url, { limits = LIMITS, signal } = {}) {
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) return null;
  const gateway = isGatewayUrl(url);
  let reader;
  if (!(await acquireCheck(signal))) return null;
  const timeout = withTimeout(signal);
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: timeout.signal });
    if (!response.ok || !response.body) {
      if (response.body) response.body.cancel().catch(() => {});
      return null;
    }
    reader = response.body.getReader();
    const body = await readCapped(reader, limits);
    if (!body) return null;
    reader = null;
    const info = checkBody(body, limits);
    if (!info) return null;
    return gateway ? url : URL.createObjectURL(new Blob([body.bytes], { type: `image/${info.format}` }));
  } catch {
    return null;
  } finally {
    releaseCheck();
    timeout.clear();
    if (reader) reader.cancel().catch(() => {});
  }
}

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,([a-z0-9+/=\s]+)$/i;

function decodeBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.codePointAt(i);
  return bytes;
}

// Returns the data: URI when its decoded bytes pass the same checks, else null.
export function checkDataImage(value, limits = LIMITS) {
  if (typeof value !== "string" || value.length > limits.maxBytes * 1.4) return null;
  const match = DATA_IMAGE.exec(value.trim());
  if (!match) return null;
  let bytes;
  try {
    bytes = decodeBase64(match[2].replace(/\s/g, ""));
  } catch {
    return null;
  }
  return checkBody({ bytes, headInfo: null }, limits) ? match[0] : null;
}
