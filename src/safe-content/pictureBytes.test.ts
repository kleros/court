// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  frameCount,
  gif,
  gifLoop,
  join,
  jpeg,
  jpegOf,
  padded,
  png,
  pngChunk,
  repeat,
  segment,
  sof,
  SOS,
  textFile,
  WEBP_FRAME_DATA,
  webpAnimated,
  webpFrame,
  webpLossless,
  webpLossy,
  withIndex,
} from "../test/safe-content/pictureFiles.ts";
import { isAllowedPicture, isAllowedSoFar } from "./pictureBytes.ts";

/** Each row: what the file is, the file, and whether it may be shown. */
type Rows = readonly (readonly [name: string, file: Uint8Array, allowed: boolean])[];

const check = (rows: Rows) => {
  it.each(rows)("%s", (_name, file, allowed) => {
    expect(isAllowedPicture(file)).toBe(allowed);
  });
};

describe("the size a picture may have, in every format", () => {
  for (const [format, make] of Object.entries({
    png,
    jpeg,
    gif,
    webpLossless,
    webpLossy,
    webpAnimated: (width: number, height: number) => webpAnimated(width, height, [webpFrame()]),
  }))
    check([
      [`${format}: 8192 px wide`, make(8192, 1), true],
      [`${format}: 8193 px wide`, make(8193, 1), false],
      [`${format}: 8192 px high`, make(1, 8192), true],
      [`${format}: 8193 px high`, make(1, 8193), false],
      [`${format}: 50 megapixels`, make(6250, 8000), true],
      [`${format}: one column over 50 megapixels`, make(6251, 8000), false],
    ]);

  check([
    ["png: no width", png(0, 480), false],
    ["png: no height", png(640, 0), false],
    ["jpeg: no height", jpeg(640, 0), false],
    ["png: 60000 x 60000", png(60_000, 60_000), false],
  ]);
});

describe("the frames a picture may have", () => {
  check([
    ["png: 1000 frames", png(1, 1, frameCount(1000)), true],
    ["png: 1001 frames", png(1, 1, frameCount(1001)), false],
    ["gif: 1000 frames", gif(1, 1, repeat(1000, { width: 1, height: 1 })), true],
    ["gif: 1001 frames", gif(1, 1, repeat(1001, { width: 1, height: 1 })), false],
    ["webp: 1000 frames", webpAnimated(1, 1, repeat(1000, webpFrame())), true],
    ["webp: 1001 frames", webpAnimated(1, 1, repeat(1001, webpFrame())), false],
    ["png: 50 megapixels over 10 frames", png(5000, 1000, frameCount(10)), true],
    ["png: one pixel over 50 megapixels, in 19 frames", png(739, 3561, frameCount(19)), false],
    ["png: 55 megapixels over 11 frames", png(5000, 1000, frameCount(11)), false],
    ["gif: 50 megapixels over 10 frames", gif(5000, 1000, repeat(10, { width: 5000, height: 1000 })), true],
    ["gif: 55 megapixels over 11 frames", gif(5000, 1000, repeat(11, { width: 5000, height: 1000 })), false],
    ["webp: 50 megapixels over 10 frames", webpAnimated(5000, 1000, repeat(10, webpFrame())), true],
    ["webp: 55 megapixels over 11 frames", webpAnimated(5000, 1000, repeat(11, webpFrame())), false],
  ]);
});

describe("a PNG", () => {
  check([
    ["whose frame count is zero", png(100, 100, frameCount(0), frameCount(500)), false],
    ["whose frame count chunk is too short", png(100, 100, frameCount(2, 4)), false],
    ["whose frame count chunk is too long", png(100, 100, frameCount(2, 12)), false],
    ["with two frame counts", png(100, 100, frameCount(1), frameCount(500)), false],
    ["with other chunks before its frame count", png(1, 1, pngChunk("tEXt", [1, 2, 3]), frameCount(1001)), false],
    ["that ends before its pixel data", png(100, 100, pngChunk("IEND")), false],
    ["with a chunk that runs past the end of the file", png(100, 100, pngChunk("tEXt", [1, 2, 3], 100_000)), true],
    ["without its header chunk", join(png(100, 100).subarray(0, 8), pngChunk("IDAT", [0, 0, 0, 0])), false],
  ]);
});

describe("a GIF", () => {
  check([
    ["whose filler reads as more frames", gif(400, 300, [{ width: 400, height: 300, filler: 60_000 }]), true],
    ["with a frame larger than its screen", gif(1, 1, [{ width: 8193, height: 1 }]), false],
    ["with a frame that starts past its screen", gif(1, 1, [{ left: 8183, width: 10, height: 1 }]), false],
    ["with a frame that ends at the side limit", gif(1, 1, [{ top: 8182, width: 1, height: 10 }]), true],
    ["whose frame control is 4 bytes", gif(10, 10, undefined, [0x21, 0xf9, 4, 0, 0, 0, 0, 0]), true],
    ["whose frame control is not 4 bytes", gif(10, 10, undefined, [0x21, 0xf9, 1, 0, 0]), false],
    ["that loops", gif(10, 10, undefined, gifLoop(3, 1, 0, 0, 0)), true],
    ["whose looping block is not 3 bytes", gif(10, 10, undefined, gifLoop(1, 1, 0)), false],
    ["with two looping blocks", gif(10, 10, undefined, gifLoop(3, 1, 0, 0, 1, 2, 0)), false],
    ["whose application name is not 11 bytes", gif(10, 10, undefined, [0x21, 0xff, 4, 1, 2, 3, 4, 0]), false],
  ]);
});

describe("a WebP", () => {
  const longFrame = WEBP_FRAME_DATA + 1000;
  check([
    ["whose frame says it is longer than its picture", webpAnimated(100, 100, [webpFrame(undefined, [0, 0])]), false],
    ["whose first frame holds the next ones", webpAnimated(1, 1, [webpFrame(106), webpFrame(), webpFrame()]), false],
    ["whose last frame is longer than the file", webpAnimated(100, 100, [webpFrame(), webpFrame(longFrame)]), false],
  ]);

  it("is not refused by its first bytes wherever they end", () => {
    const file = webpAnimated(100, 100, repeat(50, webpFrame()));
    const refused: number[] = [];
    for (let end = 31; end < file.length; end++) if (!isAllowedSoFar(file.subarray(0, end))) refused.push(end);
    expect(refused).toEqual([]);
  });
});

describe("a JPEG", () => {
  const size = sof(64, 64);
  const huge = sof(60_000, 60_000);
  // A length that covers the 40 scans after it, for a decoder that reads one there.
  const reserved = [0xff, 0x02, (2 + 40 * SOS.length) >> 8, (2 + 40 * SOS.length) & 255];
  check([
    ["with two scans", jpegOf(size, SOS, SOS), true],
    ["with 32 scans", jpeg(64, 64, 32), true],
    ["with 33 scans", jpeg(64, 64, 33), false],
    ["whose size comes after 120 KB of other data", jpegOf(...repeat(2, segment(0xe1, repeat(60_000, 0))), size), true],
    [
      "too large, its size after 120 KB of other data",
      jpegOf(...repeat(2, segment(0xe1, repeat(60_000, 0))), huge),
      false,
    ],
    ["with a second frame header", jpegOf(sof(8, 8), SOS, huge, SOS), false],
    ["with a second frame header after a start marker", jpegOf(sof(8, 8), [0xff, 0xd8], huge, SOS), false],
    ["with a second frame header after a restart marker", jpegOf(sof(8, 8), [0xff, 0xd0], huge, SOS), false],
    ["too large, its size after other bytes", jpegOf([0xff, 0x00, 0x12, 0x34], huge), false],
    ["too large, its size after fill bytes", jpegOf([0xff, 0xff], huge), false],
    ["with markers that have no length before its size", jpegOf([0xff, 0x01, 0xff, 0xd3], size, SOS), true],
    ["with a reserved marker", jpegOf(size, SOS, reserved, ...repeat(40, SOS)), false],
    ["with a segment shorter than its own length", jpegOf([0xff, 0xe0, 0, 1], size, SOS), false],
    ["without a size", jpegOf(SOS), false],
  ]);
});

describe("a JPEG that holds more pictures", () => {
  const small = jpeg(16, 16);
  const photo = jpeg(4000, 3000);
  const gainMap = jpeg(1000, 750);
  const vast = jpeg(30_000, 30_000);
  const emptyIndex = segment(0xe2, [0x4d, 0x50, 0x46, 0]);
  // Each of the two is one a picture may have.
  const twoIndexes = withIndex(withIndex(small, []), []);
  const cutIndex = withIndex(small, [small]);
  cutIndex[4] = 0;
  cutIndex[5] = 20;
  // A JPEG inside a comment of the first picture, and where it starts once that picture has an index of two entries.
  const commented = jpegOf(segment(0xfe, vast), sof(16, 16), SOS);
  const indexLength = withIndex(commented, [], { count: 2 }).length - commented.length;
  const vastAt = 2 + indexLength + 4 - 10;
  check([
    ["after it: a gain map", join(photo, gainMap), true],
    ["listed in its index: a gain map", withIndex(photo, [gainMap]), true],
    ["after it: one too large", join(small, vast), false],
    ["after it: 51 megapixels together", join(jpeg(7000, 6000), jpeg(3000, 3000)), false],
    ["listed: 51 megapixels together", withIndex(jpeg(7000, 6000), [jpeg(3000, 3000)]), false],
    ["after it: 50 megapixels together", join(jpeg(7000, 6000), jpeg(4000, 2000)), true],
    ["after it: one pixel over 50 megapixels together", join(jpeg(7000, 6000), jpeg(4000, 2000), jpeg(1, 1)), false],
    ["after it: three, four in all", join(small, small, small, small), true],
    ["after it: four, five in all", join(small, small, small, small, small), false],
    ["listed: three, four in all", withIndex(small, [small, small, small]), true],
    ["listed: four, five in all", withIndex(small, [small, small, small, small]), false],
    [
      "after it: one too large, other bytes before its first marker",
      join(small, [0xff, 0xd8, 0, 1], vast.subarray(2)),
      false,
    ],
    [
      "after it: a small one, other bytes before its first marker",
      join(small, [0xff, 0xd8, 0, 1], small.subarray(2)),
      true,
    ],
    ["after it: one that cannot be read", join(small, [0xff, 0xd8, 0xff, 0xe0, 0, 1, 0, 0]), false],
    ["after it: one without a size", join(small, [0xff, 0xd8, 0xff, 0xd9]), false],
    ["after it: one with two frame headers", join(small, jpegOf(sof(8, 8), SOS, sof(60_000, 60_000), SOS)), false],
    ["after it: one with 33 scans", join(small, jpeg(16, 16, 33)), false],
    ["after it: one 8193 px wide", join(small, jpeg(8193, 1)), false],
    ["after it: one 8193 px high", join(small, jpeg(1, 8193)), false],
    ["after it: one with no width", join(small, jpeg(0, 10)), false],
    ["after it: one inside a segment of the next", join(small, jpegOf(segment(0xef, vast), sof(16, 16), SOS)), false],
    ["in a comment, not listed", commented, true],
    ["in a comment, listed", withIndex(commented, [], { count: 2, offsets: [vastAt] }), false],
    ["listed with no place", withIndex(small, [small], { offsets: [0] }), false],
    ["listed past the end", withIndex(small, [small], { offsets: [5_000_000] }), false],
    ["listed where no picture starts", withIndex(small, [small], { offsets: [20] }), false],
    ["listed in an index that ends early", cutIndex, false],
    ["listed twice over", withIndex(small, [small], { lists: 2 }), false],
    ["listed: one in three places, four in all", withIndex(small, [small], { count: 4, declared: 2 }), true],
    ["listed: one in four places, five in all", withIndex(small, [small], { count: 5, declared: 2 }), false],
    ["whose index says four and lists two", withIndex(small, [small], { declared: 4 }), true],
    ["whose index says five and lists two", withIndex(small, [small], { declared: 5 }), false],
    ["with an index of itself alone", withIndex(small, []), true],
    ["with two indexes", twoIndexes, false],
    ["after it: one with two indexes", join(small, twoIndexes), false],
    ["with 100,000 indexes", withIndex(jpegOf(repeat(100_000, emptyIndex).flat(), sof(16, 16), SOS), []), false],
  ]);
});

describe("a file that is no picture of these formats", () => {
  check([
    ["empty", new Uint8Array(0), false],
    ["an HTML page", textFile("<!doctype html><p>not a picture</p>"), false],
    ["an SVG", textFile("<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>"), false],
    ["the first bytes of a PNG", png(10, 10).subarray(0, 20), false],
    ["the first bytes of a WebP", webpLossless(10, 10).subarray(0, 24), false],
  ]);
});

describe("a picture's first bytes", () => {
  it.each([
    ["a picture within the limits", padded(png(640, 480), 1000), true],
    ["one too large", padded(png(8193, 1), 1000), false],
    ["a JPEG whose size comes later", jpegOf(segment(0xe1, repeat(60_000, 0))).subarray(0, 1000), true],
    ["an HTML page", textFile("<!doctype html>"), false],
  ])("of %s", (_name, head, allowed) => {
    expect(isAllowedSoFar(head)).toBe(allowed);
  });
});
