// Picture files made of the parts a decoder sizes them by: headers and frames whole, pixel data only as filler.

const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0));
const be16 = (value: number) => [(value >> 8) & 255, value & 255];
const be32 = (value: number) => [...be16(value >>> 16), ...be16(value & 0xffff)];
const le16 = (value: number) => be16(value).reverse();
const le24 = (value: number) => [...le16(value & 0xffff), (value >> 16) & 255];
const le32 = (value: number) => be32(value).reverse();

/** One file of `parts` in order. */
export function join(...parts: readonly (readonly number[] | Uint8Array)[]): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}

/** `file` with zeros after it, `length` bytes long. */
export const padded = (file: Uint8Array, length: number) => join(file, new Uint8Array(length - file.length));

export const textFile = (text: string) => new Uint8Array(new TextEncoder().encode(text));

/** A PNG chunk; its CRC is left as zeros. */
export const pngChunk = (type: string, data: readonly number[] = [], length = data.length) => [
  ...be32(length),
  ...ascii(type),
  ...data,
  ...be32(0),
];

/** A PNG with `chunks` between its header and its pixel data. */
export const png = (width: number, height: number, ...chunks: readonly (readonly number[])[]) =>
  join(
    [0x89, ...ascii("PNG\r\n\u001A\n")],
    pngChunk("IHDR", [...be32(width), ...be32(height), 8, 2, 0, 0, 0]),
    ...chunks,
    pngChunk("IDAT", [0, 0, 0, 0]),
    pngChunk("IEND"),
  );

/** The PNG chunk that says a picture is animated; `length` bytes long. */
export const frameCount = (frames: number, length = 8) =>
  pngChunk("acTL", [...be32(frames), ...new Array<number>(length - 4).fill(0)]);

/** A JPEG frame header (SOF0). */
export const sof = (width: number, height: number) => [
  ...[0xff, 0xc0, 0, 11, 8],
  ...be16(height),
  ...be16(width),
  ...[3, 0, 0, 0],
];

/** A JPEG scan with two bytes of data. */
export const SOS = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0x34];

/** A JPEG segment: `marker` with `data`. */
export const segment = (marker: number, data: readonly number[] | Uint8Array) => [
  0xff,
  marker,
  ...be16(data.length + 2),
  ...data,
];

/** A JPEG file of `parts` between its start and end markers. */
export const jpegOf = (...parts: readonly (readonly number[])[]) => join([0xff, 0xd8], ...parts, [0xff, 0xd9]);

export const jpeg = (width: number, height: number, scans = 1) =>
  jpegOf(sof(width, height), ...new Array<number[]>(scans).fill(SOS));

interface PictureIndex {
  /** The entries it lists, the first picture's own included; those past the stored pictures name the last of them. */
  readonly count?: number;
  /** How many pictures it says there are; as many as it lists by default. */
  readonly declared?: number;
  /** How many times the list itself is given. */
  readonly lists?: number;
  /** Where each listed picture starts, from the index's own start; where it does start by default. */
  readonly offsets?: readonly number[];
}

/** `first` with an index of the pictures stored after it (Multi-Picture Format, in an APP2 segment). */
export function withIndex(first: Uint8Array, extras: readonly Uint8Array[], options: PictureIndex = {}) {
  const { count = extras.length + 1, declared = count, lists = 1, offsets = [] } = options;
  // Offsets count from the byte after "MPF\0": 10 bytes into the file.
  const base = 10;
  const entriesAt = 8 + 2 + 12 * (1 + lists) + 4;
  const length = 2 + 4 + entriesAt + 16 * count;
  let next = first.length + 2 + length - base;
  const starts = extras.map((extra) => {
    const start = next;
    next += extra.length;
    return start;
  });
  const index = [
    ...[0xff, 0xe2, ...be16(length), ...ascii("MPF\0MM"), 0, 0x2a, ...be32(8), ...be16(1 + lists)],
    ...[...be16(0xb001), ...be16(4), ...be32(1), ...be32(declared)],
    ...Array.from({ length: lists }, () => [
      ...be16(0xb002),
      ...be16(7),
      ...be32(16 * count),
      ...be32(entriesAt),
    ]).flat(),
    ...be32(0),
    ...Array.from({ length: count }, (_entry, entry) => [
      ...[...be32(0x20000), ...be32(0)],
      ...[...be32(entry === 0 ? 0 : (offsets[entry - 1] ?? starts[entry - 1] ?? starts.at(-1) ?? 0)), ...be32(0)],
    ]).flat(),
  ];
  return join(first.subarray(0, 2), index, first.subarray(2), ...extras);
}

interface GifFrame {
  readonly left?: number;
  readonly top?: number;
  readonly width: number;
  readonly height: number;
  /** Bytes of filler that read as the start of another frame (0x2C). */
  readonly filler?: number;
}

const gifFrame = ({ left = 0, top = 0, width, height, filler = 2 }: GifFrame) => {
  const blocks: number[] = [];
  for (let left = filler; left > 0; left -= 255) {
    const size = Math.min(left, 255);
    blocks.push(size, ...new Array<number>(size).fill(0x2c));
  }
  return [0x2c, ...le16(left), ...le16(top), ...le16(width), ...le16(height), 0, 2, ...blocks, 0];
};

/** A GIF with a `width` x `height` screen, `extensions` before its frames, and one frame that fills it by default. */
export const gif = (
  width: number,
  height: number,
  frames: readonly GifFrame[] = [{ width, height }],
  extensions: readonly number[] = [],
) =>
  join(
    [...ascii("GIF89a"), ...le16(width), ...le16(height), 0, 0, 0],
    extensions,
    ...frames.map((frame) => gifFrame(frame)),
    [0x3b],
  );

/** A GIF's looping extension with the sub-blocks after its name. */
export const gifLoop = (...blocks: readonly number[]) => [0x21, 0xff, 11, ...ascii("NETSCAPE2.0"), ...blocks];

const webpChunk = (type: string, data: readonly number[], length = data.length) => [
  ...ascii(type),
  ...le32(length),
  ...data,
  ...new Array<number>(data.length % 2).fill(0),
];

const webpOf = (...chunks: readonly (readonly number[])[]) => {
  const body = join(ascii("WEBP"), ...chunks);
  return join(ascii("RIFF"), le32(body.length), body);
};

const vp8l = (width: number, height: number) =>
  webpChunk("VP8L", [0x2f, ...le32(((width - 1) | ((height - 1) << 14)) >>> 0), ...new Array<number>(11).fill(0)]);

/** A still lossless WebP. */
export const webpLossless = (width: number, height: number) => webpOf(vp8l(width, height));

/** A still lossy WebP. */
export const webpLossy = (width: number, height: number) =>
  webpOf(webpChunk("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(width), ...le16(height)]));

/** An animated WebP frame; `length` is the size its chunk says it has. */
export const webpFrame = (length?: number, after: readonly number[] = []) => {
  const data = [...new Array<number>(16).fill(0), ...webpChunk("VP8L", [0x2f, 0, 0, 0, 0]), ...after];
  return webpChunk("ANMF", data, length ?? data.length);
};

/** The length of a webpFrame's data: a 16-byte header and a 5-byte picture, padded to 6, in an 8-byte chunk. */
export const WEBP_FRAME_DATA = 30;

/** A WebP with a canvas of its own and the animation flag set, made of `frames`. */
export const webpAnimated = (width: number, height: number, frames: readonly (readonly number[])[]) =>
  webpOf(webpChunk("VP8X", [2, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]), ...frames);

/** `times` copies of `part`. */
export const repeat = <T>(times: number, part: T): T[] => new Array<T>(times).fill(part);
