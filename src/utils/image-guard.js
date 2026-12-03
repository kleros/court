import { IPFS_GATEWAY } from "./ipfs";

export const LIMITS = {
  maxSide: 8192,
  maxPixels: 50000000,
  maxBytes: 20000000,
  maxSvgBytes: 1000000,
  headBytes: 65536,
};

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/;

export function toGatewayUrl(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  let path = value.trim();
  if (path.startsWith("ipfs://")) path = "/ipfs/" + path.slice(7);
  else if (path.startsWith("ipfs/")) path = "/" + path;
  else if (/^https:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return null;
    }
  }
  const match = /^\/ipfs\/([^/?#]+)(\/[^?#]*)?$/.exec(path);
  if (!match || !CID.test(match[1])) return null;
  const url = new URL(path, IPFS_GATEWAY);
  return url.origin === IPFS_GATEWAY && url.pathname.startsWith(`/ipfs/${match[1]}`) ? url.href : null;
}

const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

function png(b) {
  if (b.length < 24 || u32(b, 0) !== 0x89504e47 || ascii(b, 12, 4) !== "IHDR") return null;
  let frames = 1;
  for (let i = 8; i + 8 <= b.length; ) {
    const len = u32(b, i),
      type = ascii(b, i + 4, 4);
    if (type === "acTL" && i + 12 <= b.length) frames = Math.max(1, u32(b, i + 8));
    if (type === "IDAT") break;
    i += 12 + len;
  }
  return { format: "png", width: u32(b, 16), height: u32(b, 20), frames };
}

function jpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) {
      i += 2;
      continue;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { format: "jpeg", height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8], frames: 1 };
    }
    i += 2 + len;
  }
  return null;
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
  while (i < b.length) {
    const block = b[i];
    if (block === 0x2c) {
      if (i + 10 > b.length) break;
      frames++;
      const packed = b[i + 9];
      i += 10 + (packed & 0x80 ? 3 << ((packed & 7) + 1) : 0);
      i = skipSubBlocks(i + 1);
    } else if (block === 0x21) i = skipSubBlocks(i + 2);
    else break;
  }
  return { format: "gif", width: u16le(b, 6), height: u16le(b, 8), frames: Math.max(1, frames) };
}

function webp(b) {
  if (b.length < 30 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const kind = ascii(b, 12, 4);
  if (kind === "VP8X") return { format: "webp", width: u24le(b, 24) + 1, height: u24le(b, 27) + 1, frames: 1 };
  if (kind === "VP8L") {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, frames: 1 };
  }
  if (kind === "VP8 ")
    return { format: "webp", width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff, frames: 1 };
  return null;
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
  if (info.format === "svg") return true;
  const { width, height, frames } = info;
  return (
    width > 0 &&
    height > 0 &&
    width <= limits.maxSide &&
    height <= limits.maxSide &&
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

const isGatewayUrl = (url) => url.startsWith(`${IPFS_GATEWAY}/ipfs/`);

// One plain GET, since Range is not CORS-safelisted on every host. Gateway content is fixed by its CID, so its URL is returned;
// other hosts get a blob: copy (caller revokes it) and never SVG, since a blob: SVG opened in a tab runs on the app's origin.
export async function loadCheckedImage(url, { limits = LIMITS, signal } = {}) {
  if (typeof url !== "string" || !/^https:\/\//i.test(url)) return null;
  const gateway = isGatewayUrl(url);
  let reader;
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal });
    if (!response.ok || !response.body) return null;
    reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    let info = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
      if (!info && total >= limits.headBytes) {
        info = readImageSize(concat(chunks, total).subarray(0, limits.headBytes));
        if (!info || !isAllowedSize(info, limits) || (info.format === "svg" && !gateway)) return null;
      }
      if (total > (info?.format === "svg" ? limits.maxSvgBytes : limits.maxBytes)) return null;
    }
    reader = null;
    const bytes = concat(chunks, total);
    const checked = readImageSize(bytes);
    if (!checked || (info && checked.format !== info.format) || !isAllowedSize(checked, limits)) return null;
    if (checked.format === "svg" && (!gateway || total > limits.maxSvgBytes)) return null;
    if (gateway) return url;
    return URL.createObjectURL(new Blob([bytes], { type: `image/${checked.format}` }));
  } catch {
    return null;
  } finally {
    if (reader) reader.cancel().catch(() => {});
  }
}

const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,([a-z0-9+/=\s]+)$/i;

// Returns the data: URI when its decoded bytes pass the same checks, else null. Declared size, not file size, is what bombs.
export function checkDataImage(value, limits = LIMITS) {
  const match = typeof value === "string" && DATA_IMAGE.exec(value.trim());
  if (!match) return null;
  let bytes;
  try {
    bytes = Uint8Array.from(atob(match[2].replace(/\s/g, "")), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  const info = readImageSize(bytes);
  if (!info || !isAllowedSize(info, limits)) return null;
  if (info.format === "svg" && bytes.length > limits.maxSvgBytes) return null;
  return value.trim();
}
