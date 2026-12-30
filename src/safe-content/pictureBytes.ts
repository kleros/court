/**
 * Whether a picture's bytes may reach the browser's decoder: a PNG, JPEG, GIF or WebP within PICTURE_LIMITS, by the size
 * and the number of frames the file itself gives. A file is read the way decoders read it, and refused where decoders
 * could disagree on its size, so no picture is larger once decoded than it was here.
 */

/** The largest picture that is shown. Pixels are counted over all its frames and stored pictures together. */
export const PICTURE_LIMITS = {
  side: 8192,
  pixels: 50_000_000,
  frames: 1000,
  bytes: 20_000_000,
} as const;

/** The most passes a JPEG may take to decode, and the most pictures one JPEG file may hold. */
const MAX_JPEG_SCANS = 32;
const MAX_JPEG_PICTURES = 4;

interface PictureSize {
  /** The canvas in pixels, grown to hold every frame. */
  readonly width: number;
  readonly height: number;
  readonly frames: number;
}

/** The byte at `i`; 0 past the end. */
const u8 = (b: Uint8Array, i: number) => b[i] ?? 0;
const u16 = (b: Uint8Array, i: number) => (u8(b, i) << 8) | u8(b, i + 1);
const u32 = (b: Uint8Array, i: number) => ((u16(b, i) << 16) | u16(b, i + 2)) >>> 0;
const u16le = (b: Uint8Array, i: number) => u8(b, i) | (u8(b, i + 1) << 8);
const u24le = (b: Uint8Array, i: number) => u16le(b, i) | (u8(b, i + 2) << 16);
const u32le = (b: Uint8Array, i: number) => (u16le(b, i) | (u16le(b, i + 2) << 16)) >>> 0;

/** Whether the ASCII `tag` is at `i`. It compares in place, because a file can hold millions of chunks. */
function isTag(b: Uint8Array, i: number, tag: string): boolean {
  for (let k = 0; k < tag.length; k++) if (b[i + k] !== tag.charCodeAt(k)) return false;
  return true;
}

function pngSize(b: Uint8Array): PictureSize | undefined {
  if (b.length < 24 || u32(b, 0) !== 0x89504e47 || !isTag(b, 12, "IHDR")) return undefined;
  let frames = 0;
  for (let i = 8; i + 8 <= b.length; i += 12 + u32(b, i)) {
    // Decoders skip a frame count with a bad checksum and take the next one, so only one, valid in itself, is accepted.
    if (isTag(b, i + 4, "acTL")) {
      if (frames > 0 || i + 12 > b.length || u32(b, i) !== 8 || u32(b, i + 8) === 0) return undefined;
      frames = u32(b, i + 8);
    }
    if (isTag(b, i + 4, "IDAT")) break;
    if (isTag(b, i + 4, "IEND")) return undefined;
  }
  return { width: u32(b, 16), height: u32(b, 20), frames: Math.max(1, frames) };
}

const isJpegStart = (b: Uint8Array, i = 0) => b[i] === 0xff && b[i + 1] === 0xd8;

/** SOF0 to SOF15, the markers that give a JPEG's size, less the three of that range that mean something else. */
const isFrameHeader = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/**
 * Calls `visit(marker, offset)` for each marker of the JPEG at `start`, until it returns false or the picture ends, and
 * gives where that was. Bytes that are no marker are skipped, as libjpeg skips them. Undefined on a reserved marker,
 * which decoders pass over in different ways, and on a segment shorter than its own length field.
 */
function walkJpeg(b: Uint8Array, start: number, visit: (marker: number, i: number) => boolean): number | undefined {
  for (let i = start + 2; i + 3 < b.length;) {
    const marker = u8(b, i + 1);
    if (b[i] !== 0xff || marker === 0x00 || marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd9) return i + 2;
    if (!visit(marker, i)) return i;
    if (marker >= 0x02 && marker <= 0xbf) return undefined;
    // SOI, TEM and RST0 to RST7 stand alone; every other marker has a length after it.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = u16(b, i + 2);
    if (length < 2) return undefined;
    i += 2 + length;
  }
  return b.length;
}

function jpegSize(b: Uint8Array): PictureSize | undefined {
  if (b.length < 4 || !isJpegStart(b)) return undefined;
  let size: PictureSize | undefined;
  const end = walkJpeg(b, 0, (marker, i) => {
    if (!isFrameHeader(marker)) return true;
    if (i + 9 <= b.length) size = { height: u16(b, i + 5), width: u16(b, i + 7), frames: 1 };
    return false;
  });
  return end === undefined ? undefined : size;
}

/** The bytes a GIF's colour table takes, by the packed field of the block it belongs to. */
const colourTable = (packed: number) => ((packed & 0x80) === 0 ? 0 : 3 << ((packed & 7) + 1));

/** Walks a GIF's blocks: the byte that starts a frame also occurs inside its pixel data, so a scan would miscount. */
function gifSize(b: Uint8Array): PictureSize | undefined {
  if (b.length < 13 || !isTag(b, 0, "GIF8")) return undefined;
  const afterSubBlocks = (at: number) => {
    let i = at;
    while (i < b.length && b[i] !== 0) i += u8(b, i) + 1;
    return i + 1;
  };
  let i = 13 + colourTable(u8(b, 10));
  let frames = 0;
  let width = u16le(b, 6);
  let height = u16le(b, 8);
  while (i < b.length) {
    if (b[i] === 0x2c) {
      if (i + 10 > b.length) break;
      frames++;
      // Decoders grow the canvas to fit a frame larger than the GIF's own screen.
      width = Math.max(width, u16le(b, i + 1) + u16le(b, i + 5));
      height = Math.max(height, u16le(b, i + 3) + u16le(b, i + 7));
      i = afterSubBlocks(i + 10 + colourTable(u8(b, i + 9)) + 1);
    } else if (b[i] === 0x21) {
      if (!isPlainExtension(b, i)) return undefined;
      i = afterSubBlocks(i + 2);
    } else break;
  }
  return { width, height, frames: Math.max(1, frames) };
}

/**
 * Whether the GIF extension at `i` has the shape every decoder reads alike: a frame control of 4 bytes; an application
 * extension with an 11-byte name, then nothing or one block of 3 bytes. Other extensions carry no size or count.
 */
function isPlainExtension(b: Uint8Array, i: number): boolean {
  if (b[i + 1] === 0xf9) return b[i + 2] === 4;
  if (b[i + 1] !== 0xff) return true;
  if (b[i + 2] !== 11) return false;
  const block = b[i + 14];
  if (block === undefined || block === 0) return true;
  return block === 3 && (b[i + 18] === undefined || b[i + 18] === 0);
}

const isWebp = (b: Uint8Array) => isTag(b, 0, "RIFF") && isTag(b, 8, "WEBP");

function webpSize(b: Uint8Array): PictureSize | undefined {
  if (b.length < 30 || !isWebp(b)) return undefined;
  if (isTag(b, 12, "VP8X")) {
    const frames = (u8(b, 20) & 0x02) === 0 ? 1 : webpFrames(b, false);
    return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1, frames };
  }
  if (isTag(b, 12, "VP8L")) {
    const bits = u32le(b, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, frames: 1 };
  }
  if (isTag(b, 12, "VP8 ")) return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff, frames: 1 };
  return undefined;
}

/**
 * The frames of an animated WebP, one ANMF chunk each. A malformed frame counts as endless, and so does one cut off by
 * the end of `b` when `b` is the `whole` file.
 */
function webpFrames(b: Uint8Array, whole: boolean): number {
  let frames = 0;
  for (let i = 12; i + 8 <= b.length;) {
    const size = u32le(b, i + 4);
    if (isTag(b, i, "ANMF")) {
      frames++;
      const cut = i + 8 + size > b.length;
      if (cut ? whole : !isPlainWebpFrame(b, i + 8 + 16, i + 8 + size)) return Infinity;
    }
    i += 8 + size + (size & 1);
  }
  return Math.max(1, frames);
}

/** Whether a WebP frame's data is one picture (after its alpha, if it has any) that ends where the frame says it ends. */
function isPlainWebpFrame(b: Uint8Array, start: number, end: number): boolean {
  let i = start;
  if (i + 8 <= end && isTag(b, i, "ALPH")) {
    const alpha = u32le(b, i + 4);
    i += 8 + alpha + (alpha & 1);
  }
  if (i + 8 > end || !(isTag(b, i, "VP8 ") || isTag(b, i, "VP8L"))) return false;
  const size = u32le(b, i + 4);
  const pictureEnd = i + 8 + size;
  return pictureEnd === end || pictureEnd + (size & 1) === end;
}

const pictureSize = (b: Uint8Array) => pngSize(b) ?? jpegSize(b) ?? gifSize(b) ?? webpSize(b);

const isWithinLimits = ({ width, height, frames }: PictureSize) =>
  width > 0 &&
  height > 0 &&
  width <= PICTURE_LIMITS.side &&
  height <= PICTURE_LIMITS.side &&
  frames <= PICTURE_LIMITS.frames &&
  width * height * frames <= PICTURE_LIMITS.pixels;

interface StoredJpeg {
  readonly width: number;
  readonly height: number;
  /** Where it ends. */
  readonly end: number;
  /** Where its index of further pictures starts and ends, if it has one. */
  readonly index: { readonly start: number; readonly end: number } | undefined;
}

/** The JPEG at `start`; undefined unless it has one frame header, MAX_JPEG_SCANS scans and one index at most. */
function storedJpeg(b: Uint8Array, start: number): StoredJpeg | undefined {
  if (!isJpegStart(b, start)) return undefined;
  let width = 0;
  let height = 0;
  let headers = 0;
  let scans = 0;
  const indexes: { start: number; end: number }[] = [];
  const end = walkJpeg(b, start, (marker, i) => {
    if (isFrameHeader(marker)) {
      headers++;
      height = i + 9 <= b.length ? u16(b, i + 5) : 0;
      width = i + 9 <= b.length ? u16(b, i + 7) : 0;
    }
    if (marker === 0xda) scans++;
    if (marker === 0xe2 && isTag(b, i + 4, "MPF\0"))
      indexes.push({ start: i + 8, end: Math.min(i + 2 + u16(b, i + 2), b.length) });
    return headers <= 1 && scans <= MAX_JPEG_SCANS && indexes.length <= 1;
  });
  if (end === undefined || headers !== 1 || scans > MAX_JPEG_SCANS || indexes.length > 1) return undefined;
  return { width, height, end, index: indexes[0] };
}

/**
 * Where the pictures listed in a JPEG's index (Multi-Picture Format, a TIFF directory) start, its own entry left out.
 * Undefined when the index is malformed, lists more than MAX_JPEG_PICTURES, or names a place where no JPEG starts.
 */
function listedStarts(b: Uint8Array, index: StoredJpeg["index"]): number[] | undefined {
  if (index === undefined) return [];
  const { start: base, end: limit } = index;
  const little = isTag(b, base, "II");
  if (!little && !isTag(b, base, "MM")) return undefined;
  const r16 = little ? u16le : u16;
  const r32 = little ? u32le : u32;
  if (base + 8 > limit || r16(b, base + 2) !== 0x2a) return undefined;
  const directory = base + r32(b, base + 4);
  if (directory + 2 > limit) return undefined;
  const fieldsEnd = directory + 2 + r16(b, directory) * 12;
  if (fieldsEnd > limit) return undefined;
  let starts: number[] | undefined;
  for (let field = directory + 2; field < fieldsEnd; field += 12) {
    const id = r16(b, field);
    if (id === 0xb001 && r32(b, field + 8) > MAX_JPEG_PICTURES) return undefined;
    if (id !== 0xb002) continue;
    if (starts !== undefined) return undefined;
    const size = r32(b, field + 4);
    const entries = base + r32(b, field + 8);
    if (size < 16 || size % 16 !== 0 || size / 16 > MAX_JPEG_PICTURES || entries + size > limit) return undefined;
    starts = [];
    for (let entry = entries + 16; entry < entries + size; entry += 16) {
      const offset = r32(b, entry + 8);
      if (offset === 0 || !isJpegStart(b, base + offset)) return undefined;
      starts.push(base + offset);
    }
  }
  return starts;
}

/**
 * Whether a JPEG file stays within the limits with every picture stored in it: decoders may draw or prepare those its
 * index lists and those that follow the first (a phone photo's gain map is one).
 */
function isAllowedJpeg(b: Uint8Array): boolean {
  const first = storedJpeg(b, 0);
  const listed = first && listedStarts(b, first.index);
  if (first === undefined || listed === undefined) return false;
  const stored = new Map([[0, first]]);
  const add = (start: number) => {
    if (stored.has(start)) return true;
    const picture = stored.size < MAX_JPEG_PICTURES ? storedJpeg(b, start) : undefined;
    if (picture !== undefined) stored.set(start, picture);
    return picture !== undefined;
  };
  if (!listed.every(add)) return false;
  // Every start marker counts, also inside another picture's segments, where a picture can be stored too.
  for (let i = first.end; i + 1 < b.length; i++) if (isJpegStart(b, i) && !add(i)) return false;
  let pixels = 0;
  for (const { width, height } of stored.values()) {
    if (!isWithinLimits({ width, height, frames: 1 })) return false;
    pixels += width * height;
  }
  return pixels <= PICTURE_LIMITS.pixels;
}

/** Whether the whole file `bytes` may be shown. Its length is the caller's to bound. */
export function isAllowedPicture(bytes: Uint8Array): boolean {
  if (isJpegStart(bytes)) return isAllowedJpeg(bytes);
  const size = pictureSize(bytes);
  if (size === undefined || !isWithinLimits(size)) return false;
  return !isWebp(bytes) || webpFrames(bytes, true) !== Infinity;
}

/** Whether a file that starts with `head` may still be allowed. A JPEG may give its size only after other data. */
export function isAllowedSoFar(head: Uint8Array): boolean {
  const size = pictureSize(head);
  return size === undefined ? isJpegStart(head) : isWithinLimits(size);
}
