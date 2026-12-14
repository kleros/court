import { TextDecoder, TextEncoder } from "util";
import { IPFS_GATEWAY } from "./ipfs";
import { LIMITS, checkDataImage, isAllowedSize, loadCheckedImage, readImageSize, toGatewayUrl } from "./image-guard";

//jsdom under Jest 23 has no TextDecoder, fetch or URL.createObjectURL.
global.TextDecoder = global.TextDecoder || TextDecoder;

const CIDV0 = "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o";
const CIDV1 = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const pngHeader = (width, height, frames) => {
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  const chunk = (type, data) => {
    const c = new Uint8Array(12 + data.length);
    new DataView(c.buffer).setUint32(0, data.length);
    c.set(
      [...type].map((ch) => ch.charCodeAt(0)),
      4
    );
    c.set(data, 8);
    return c;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  parts.push(chunk("IHDR", ihdr));
  if (frames) {
    const a = new Uint8Array(8);
    new DataView(a.buffer).setUint32(0, frames);
    parts.push(chunk("acTL", a));
  }
  parts.push(chunk("IDAT", new Uint8Array(4)));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const jpegHeader = (w, h) =>
  Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0,
    4,
    0,
    0,
    0xff,
    0xc0,
    0,
    11,
    8,
    h >> 8,
    h & 255,
    w >> 8,
    w & 255,
    3,
    0,
    0,
    0,
  ]);
const gifHeader = (w, h) => Uint8Array.from([71, 73, 70, 56, 57, 97, w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0, 0x2c]);
//Static or animated GIF whose LZW data is full of 0x2C bytes.
const gifFile = (w, h, frameCount, dataBytes = 60000) => {
  const out = [71, 73, 70, 56, 57, 97, w & 255, w >> 8, h & 255, h >> 8, 0x80, 0, 0, ...new Array(6).fill(0)];
  for (let f = 0; f < frameCount; f++) {
    out.push(0x21, 0xf9, 4, 0, 0, 0, 0, 0);
    out.push(0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 2);
    for (let left = Math.floor(dataBytes / frameCount); left > 0; left -= 255) {
      const n = Math.min(255, left);
      out.push(n, ...new Array(n).fill(0x2c));
    }
    out.push(0);
  }
  out.push(0x3b);
  return Uint8Array.from(out);
};
//Animated WebP: VP8X with the animation flag, then one ANMF chunk per frame.
const webpAnimated = (w, h, frames) => {
  const fourcc = (type) => [...type].map((x) => x.codePointAt(0));
  const chunk = (type, size) => {
    const c = new Uint8Array(8 + size);
    c.set(fourcc(type));
    new DataView(c.buffer).setUint32(4, size, true);
    return c;
  };
  const vp8x = chunk("VP8X", 10);
  vp8x[8] = 0x02;
  vp8x.set(
    [(w - 1) & 255, ((w - 1) >> 8) & 255, (w - 1) >> 16, (h - 1) & 255, ((h - 1) >> 8) & 255, (h - 1) >> 16],
    12
  );
  //Each frame: a 16-byte ANMF header, then a VP8L sub-chunk (5 bytes, padded to 6) ending at the frame's end.
  const frame = () => {
    const anmf = chunk("ANMF", 16 + 14);
    anmf.set(fourcc("VP8L"), 24);
    new DataView(anmf.buffer).setUint32(28, 5, true);
    anmf[32] = 0x2f;
    return anmf;
  };
  const parts = [vp8x, ...Array.from({ length: frames }, frame)];
  const body = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(12 + body);
  out.set(fourcc("RIFF"));
  new DataView(out.buffer).setUint32(4, 4 + body, true);
  out.set(fourcc("WEBP"), 8);
  let o = 12;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
//JPEG with two 60 KB APP1 segments before SOF, as phones write for EXIF and thumbnails.
const exifJpeg = (w, h) => {
  const app = (n) => {
    const a = new Uint8Array(4 + n);
    a.set([0xff, 0xe1, (n + 2) >> 8, (n + 2) & 255]);
    return a;
  };
  const sof = Uint8Array.from([0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0]);
  const parts = [Uint8Array.from([0xff, 0xd8]), app(60000), app(60000), sof, new Uint8Array(1000)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const concatParts = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
//acTL chunk of `length` data bytes, starting with the frame count; the CRC is left as zeros.
const actlChunk = (frames, length = 8) => {
  const c = new Uint8Array(12 + length);
  new DataView(c.buffer).setUint32(0, length);
  c.set(
    [..."acTL"].map((x) => x.codePointAt(0)),
    4
  );
  new DataView(c.buffer).setUint32(8, frames);
  return c;
};
const text = (s) => new TextEncoder().encode(s);

describe("toGatewayUrl", () => {
  it("maps IPFS paths in their common forms to the Kleros gateway", () => {
    expect(toGatewayUrl(`/ipfs/${CIDV0}/logo.png`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}/logo.png`);
    expect(toGatewayUrl(`ipfs://${CIDV0}`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}`);
    expect(toGatewayUrl(`ipfs/${CIDV1}`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV1}`);
    expect(toGatewayUrl(`https://ipfs.io/ipfs/${CIDV0}/a.png`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}/a.png`);
    expect(toGatewayUrl(`ipfs://ipfs/${CIDV0}`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}`);
    expect(toGatewayUrl(`ipfs://${CIDV0}?filename=a.png`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}`);
  });

  it("returns null for anything that is not a CID path on the gateway", () => {
    [
      ".evil.example/x.png",
      "@evil.example/x.png",
      "https://evil.example/x.png",
      "//evil.example/x",
      "javascript:alert(1)",
      "data:text/html,x",
      "/ipfs/short/x",
      `/ipfs/${CIDV0}/../../x`,
      `/ipfs/${CIDV0}@evil.example`,
      `/ipfs/${CIDV0}?x=1`,
      "",
      undefined,
      "https://evil.example/not-ipfs/x",
      `/ipfs/${CIDV0}/../${CIDV0}XX`,
      `/ipfs/${CIDV0}/../../ipns/${CIDV0}`,
      `/ipfs/${CIDV0}/a..%2F..%2Fx`,
      `/ipfs/${CIDV0}/a..%5C..%5Cx`,
      `https://cdn.kleros.link@evil.example/ipfs/${CIDV0}`,
      `https://user:secret@ipfs.io/ipfs/${CIDV0}/a.png`,
      `https://:secret@cdn.kleros.link/ipfs/${CIDV0}`,
    ].forEach((input) => expect(toGatewayUrl(input)).toBeNull());
  });
});

describe("toGatewayUrl on stored values of any size", () => {
  it("cuts a query made of many question marks in linear time", () => {
    const started = Date.now();
    expect(toGatewayUrl("ipfs://" + "?".repeat(200000) + "\nx")).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("cuts a long query or fragment and still maps the CID", () => {
    expect(toGatewayUrl(`ipfs://${CIDV0}?${"a".repeat(200000)}`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}`);
    expect(toGatewayUrl(`ipfs://${CIDV0}#${"a".repeat(200000)}\nx`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}`);
  });

  it("returns null for a 6,000,000 character CID without throwing", () => {
    expect(toGatewayUrl(`ipfs://b${"a".repeat(6000000)}`)).toBeNull();
  });

  it("bounds the CID to 200 characters", () => {
    expect(toGatewayUrl(`ipfs://b${"a".repeat(199)}`)).not.toBeNull();
    expect(toGatewayUrl(`ipfs://b${"a".repeat(200)}`)).toBeNull();
  });

  it("returns null when URL throws on a long input", () => {
    const RealURL = global.URL;
    global.URL = class extends RealURL {
      constructor(input, base) {
        if (String(input).length > 1000) throw new TypeError("Invalid URL");
        super(input, base);
      }
    };
    try {
      expect(toGatewayUrl(`ipfs://${CIDV0}/${"a".repeat(2000)}`)).toBeNull();
      expect(toGatewayUrl(`https://other.example/ipfs/${CIDV0}/${"a".repeat(2000)}`)).toBeNull();
    } finally {
      global.URL = RealURL;
    }
  });
});

describe("readImageSize and isAllowedSize", () => {
  it("uses the agreed limits", () => {
    expect(LIMITS).toEqual({
      maxSide: 8192,
      maxPixels: 50000000,
      maxBytes: 20000000,
      maxFrames: 1000,
      headBytes: 65536,
    });
  });

  it("sizes a GIF by its largest frame", () => {
    const w = 20000;
    const bigFrameGif = Uint8Array.from([
      71,
      73,
      70,
      56,
      57,
      97,
      1,
      0,
      1,
      0,
      0x80,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0x2c,
      0,
      0,
      0,
      0,
      w & 255,
      w >> 8,
      w & 255,
      w >> 8,
      0,
      2,
      2,
      0x44,
      1,
      0,
      0x3b,
    ]);
    expect(readImageSize(bigFrameGif).width).toBe(20000);
    expect(isAllowedSize(readImageSize(bigFrameGif))).toBe(false);
  });

  it("rejects a GIF whose graphic control extension is not 4 bytes", () => {
    const gif = Uint8Array.from([
      ...[71, 73, 70, 56, 57, 97, 10, 0, 10, 0, 0, 0, 0],
      ...[0x21, 0xf9, 1, 0, 0, 0x2c, 0, 0, 0, 0, 10, 0, 10, 0, 0, 2, 2, 0x44, 1, 0, 0x3b],
    ]);
    expect(readImageSize(gif)).toBeNull();
  });

  it("sizes a GIF frame by its offset plus its size", () => {
    const gif = Uint8Array.from([
      ...[71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0, 0, 0],
      ...[0x2c, 9000 & 255, 9000 >> 8, 0, 0, 10, 0, 10, 0, 0, 2, 2, 0x44, 1, 0, 0x3b],
    ]);
    expect(readImageSize(gif)).toMatchObject({ width: 9010, height: 10 });
    expect(isAllowedSize(readImageSize(gif))).toBe(false);
  });

  it("rejects a GIF application block of a non-standard shape", () => {
    const netscape = [..."NETSCAPE2.0"].map((c) => c.codePointAt(0));
    const gif = (subLength) =>
      Uint8Array.from([
        ...[71, 73, 70, 56, 57, 97, 10, 0, 10, 0, 0, 0, 0],
        ...[0x21, 0xff, 11, ...netscape, subLength, ...new Array(subLength).fill(1), 0],
        ...[0x2c, 0, 0, 0, 0, 10, 0, 10, 0, 0, 2, 2, 0x44, 1, 0, 0x3b],
      ]);
    expect(readImageSize(gif(3))).not.toBeNull();
    expect(readImageSize(gif(1))).toBeNull();
  });

  it("reads static lossless and lossy WebP sizes", () => {
    const fourcc = (type) => [...type].map((c) => c.codePointAt(0));
    const riff = (kind, payload) => {
      const body = Uint8Array.from([...fourcc(kind), payload.length, 0, 0, 0, ...payload]);
      const out = new Uint8Array(12 + body.length + 16);
      out.set(fourcc("RIFF"));
      new DataView(out.buffer).setUint32(4, 4 + body.length, true);
      out.set(fourcc("WEBP"), 8);
      out.set(body, 12);
      return out;
    };
    //VP8L: signature 0x2f, then 14-bit width-1 and height-1.
    const bits = (16000 - 1) | ((2 - 1) << 14);
    const lossless = riff("VP8L", [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >> 24) & 255]);
    expect(readImageSize(lossless)).toMatchObject({ width: 16000, height: 2 });
    //VP8: frame tag, start code, then 14-bit width and height.
    const lossy = riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 16000 & 255, 16000 >> 8, 2, 0]);
    expect(readImageSize(lossy)).toMatchObject({ width: 16000, height: 2 });
  });

  it("skips JPEG bytes up to the next marker, as libjpeg does", () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x12, 0x34, ...sof(60000, 60000)]);
    expect(readImageSize(jpeg)).toMatchObject({ width: 60000, height: 60000 });
  });

  it("skips 0xFF fill bytes before a JPEG marker", () => {
    const h = 60000;
    const filled = Uint8Array.from([
      0xff,
      0xd8,
      0xff,
      0xff,
      0xff,
      0xc0,
      0,
      11,
      8,
      h >> 8,
      h & 255,
      h >> 8,
      h & 255,
      3,
      0,
      0,
      0,
    ]);
    expect(readImageSize(filled).width).toBe(60000);
  });

  it("rejects an APNG whose first acTL is invalid", () => {
    const base = pngHeader(100, 100);
    const zeroFrames = concatParts([base.subarray(0, 33), actlChunk(0), actlChunk(500), base.subarray(33)]);
    expect(readImageSize(zeroFrames)).toBeNull();
    const shortChunk = concatParts([base.subarray(0, 33), actlChunk(500, 4), base.subarray(33)]);
    expect(readImageSize(shortChunk)).toBeNull();
  });

  it("rejects an APNG with a second acTL or a first acTL of the wrong length", () => {
    const base = pngHeader(100, 100);
    const withChunks = (...chunks) => concatParts([base.subarray(0, 33), ...chunks, base.subarray(33)]);
    expect(readImageSize(withChunks(actlChunk(2))).frames).toBe(2);
    expect(readImageSize(withChunks(actlChunk(1), actlChunk(500)))).toBeNull();
    expect(readImageSize(withChunks(actlChunk(1, 12)))).toBeNull();
  });

  it("caps the frame count on its own", () => {
    expect(isAllowedSize(readImageSize(webpAnimated(1, 1, 1000)))).toBe(true);
    expect(isAllowedSize(readImageSize(webpAnimated(1, 1, 1001)))).toBe(false);
  });

  it("refuses a WebP frame whose image sub-chunk ends before the frame's declared end", () => {
    const frame = (declaredExtra) => {
      const vp8l = Uint8Array.from([..."VP8L"].map((c) => c.codePointAt(0)).concat([5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0]));
      const size = 16 + vp8l.length + declaredExtra;
      const anmf = new Uint8Array(8 + size);
      anmf.set([..."ANMF"].map((c) => c.codePointAt(0)));
      new DataView(anmf.buffer).setUint32(4, size, true);
      anmf.set(vp8l, 24);
      return anmf;
    };
    const file = (extra) => concatParts([webpAnimated(100, 100, 0), frame(extra)]);
    expect(readImageSize(file(0)).frames).toBe(1);
    expect(isAllowedSize(readImageSize(file(2)))).toBe(false);
  });

  it("does not refuse a valid animation whose head is cut inside a frame", () => {
    const file = webpAnimated(100, 100, 50);
    const refusedCuts = [];
    for (let cut = 31; cut < file.length; cut++) {
      if (readImageSize(file.subarray(0, cut)).frames === Infinity) refusedCuts.push(cut);
    }
    expect(refusedCuts).toEqual([]);
  });

  it("refuses a full file whose last frame claims more bytes than the file has", () => {
    const file = webpAnimated(100, 100, 3);
    const lastAnmf = file.length - 38;
    new DataView(file.buffer).setUint32(lastAnmf + 4, 30 + 1000, true);
    expect(checkDataImage(`data:image/webp;base64,${Buffer.from(file).toString("base64")}`)).toBeNull();
    expect(
      checkDataImage(`data:image/webp;base64,${Buffer.from(webpAnimated(100, 100, 3)).toString("base64")}`)
    ).not.toBeNull();
  });

  it("refuses WebP frames nested inside another frame's declared size", () => {
    const webp = webpAnimated(100, 100, 3);
    //Grows the first ANMF's declared size so the next two ANMF chunks fall inside it.
    const firstAnmf = 12 + 18;
    new DataView(webp.buffer).setUint32(firstAnmf + 4, 30 + 2 * 38, true);
    expect(isAllowedSize(readImageSize(webp))).toBe(false);
  });

  it("counts animated WebP frames from their ANMF chunks", () => {
    expect(readImageSize(webpAnimated(4000, 4000, 4)).frames).toBe(4);
    expect(isAllowedSize(readImageSize(webpAnimated(4000, 4000, 4)))).toBe(false);
    expect(isAllowedSize(readImageSize(webpAnimated(1000, 1000, 4)))).toBe(true);
  });

  it("counts GIF frames by walking the blocks, not by scanning for 0x2C", () => {
    expect(readImageSize(gifFile(400, 300, 1)).frames).toBe(1);
    expect(isAllowedSize(readImageSize(gifFile(400, 300, 1)))).toBe(true);
    expect(readImageSize(gifFile(400, 300, 12, 12000)).frames).toBe(12);
    expect(isAllowedSize(readImageSize(gifFile(2000, 2000, 20, 20000)))).toBe(false);
  });

  it("allows images within the pixel limits", () => {
    expect(isAllowedSize(readImageSize(pngHeader(512, 512)))).toBe(true);
    expect(isAllowedSize(readImageSize(jpegHeader(800, 600)))).toBe(true);
    expect(isAllowedSize(readImageSize(gifHeader(400, 300)))).toBe(true);
    expect(isAllowedSize(readImageSize(pngHeader(6000, 4000)))).toBe(true);
  });

  it("rejects images over 8192 px per side or 50 MP across frames", () => {
    expect(isAllowedSize(readImageSize(pngHeader(60000, 60000)))).toBe(false);
    expect(isAllowedSize(readImageSize(pngHeader(9000, 10)))).toBe(false);
    expect(isAllowedSize(readImageSize(pngHeader(1000, 1000, 500)))).toBe(false);
    expect(isAllowedSize(readImageSize(jpegHeader(60000, 60000)))).toBe(false);
    expect(isAllowedSize(readImageSize(pngHeader(8000, 8000)))).toBe(false);
  });

  it("rejects bytes that are not an image", () => {
    expect(isAllowedSize(readImageSize(text("<!doctype html><script>x</script>")))).toBe(false);
  });
});

const sof = (w, h) => [0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0];
const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0x34];
const jpegData = (parts) =>
  `data:image/jpeg;base64,${Buffer.from(Uint8Array.from([0xff, 0xd8, ...parts.flat(), 0xff, 0xd9])).toString(
    "base64"
  )}`;

describe("JPEG structure", () => {
  it("accepts one frame header with a few scans", () => {
    expect(checkDataImage(jpegData([sof(64, 64), sos, sos]))).not.toBeNull();
  });

  it("refuses a second frame header, which some decoders use instead of the first", () => {
    expect(checkDataImage(jpegData([sof(8, 8), sos, sof(60000, 60000), sos]))).toBeNull();
  });

  it("treats TEM and RST as standalone markers", () => {
    const file = Uint8Array.from([0xff, 0xd8, 0xff, 0x01, 0xff, 0xd3, ...sof(64, 48), ...sos, 0xff, 0xd9]);
    expect(readImageSize(file)).toMatchObject({ width: 64, height: 48 });
  });

  it("refuses reserved markers, which decoders skip without reading a length", () => {
    //The marker's length covers the 40 scans after it, so only the reserved-marker rule can catch them.
    const reserved = [0xff, 0x02, (2 + 40 * 12) >> 8, (2 + 40 * 12) & 255];
    expect(checkDataImage(jpegData([sof(64, 64), sos, reserved, ...new Array(40).fill(sos)]))).toBeNull();
  });

  it("treats SOI and RST as standalone markers when counting frame headers", () => {
    expect(checkDataImage(jpegData([sof(8, 8), [0xff, 0xd8], sof(60000, 60000), sos]))).toBeNull();
    expect(checkDataImage(jpegData([sof(8, 8), [0xff, 0xd0], sof(60000, 60000), sos]))).toBeNull();
  });

  it("refuses a segment length below 2", () => {
    const file = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, ...sof(64, 64), ...sos, 0xff, 0xd9]);
    expect(readImageSize(file)).toBeNull();
  });

  it("refuses more than 32 scans, each a full decode pass", () => {
    expect(checkDataImage(jpegData([sof(64, 64), ...new Array(32).fill(sos)]))).not.toBeNull();
    expect(checkDataImage(jpegData([sof(64, 64), ...new Array(33).fill(sos)]))).toBeNull();
  });
});

describe("JPEG second images", () => {
  const jpegFile = (parts) => Uint8Array.from([0xff, 0xd8, ...parts.flat(), 0xff, 0xd9]);
  const check = (bytes) => checkDataImage(`data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`);
  const image = (w, h, scans = 1) => jpegFile([sof(w, h), ...new Array(scans).fill(sos)]);
  const join = (...parts) => concatParts(parts);

  const mpf = (first, extras, { offsets, tags = 1, count = extras.length + 1 } = {}) => {
    const entryBytes = 16 * count;
    const ifdSize = 2 + 12 * (1 + tags) + 4;
    const length = 2 + 4 + 8 + ifdSize + entryBytes;
    const base = 10;
    const positions = [];
    let at = first.length + 2 + length;
    for (const e of extras) {
      positions.push(at);
      at += e.length;
    }
    const out = [0xff, 0xe2, length >> 8, length & 255, 0x4d, 0x50, 0x46, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8];
    const w16 = (v) => out.push(v >> 8, v & 255);
    const w32 = (v) => out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
    w16(1 + tags);
    w16(0xb001);
    w16(4);
    w32(1);
    w32(count);
    const entriesAt = 8 + 2 + 12 * (1 + tags) + 4;
    for (let t = 0; t < tags; t++) {
      w16(0xb002);
      w16(7);
      w32(entryBytes);
      w32(entriesAt);
    }
    w32(0);
    for (let k = 0; k < count; k++) {
      w32(0x20000);
      w32(0);
      const listed = offsets && offsets[k - 1] !== undefined ? offsets[k - 1] : (positions[k - 1] || 0) - base;
      w32(k === 0 ? 0 : listed);
      w16(0);
      w16(0);
    }
    return join(first.subarray(0, 2), Uint8Array.from(out), first.subarray(2), ...extras);
  };

  it("refuses a 16x16 JPEG followed by a 30000x30000 JPEG", () => {
    expect(check(join(image(16, 16), image(30000, 30000)))).toBeNull();
  });

  it("accepts a 4000x3000 photo with a 1000x750 gain map, appended or listed in an MPF index", () => {
    const photo = image(4000, 3000);
    const gain = image(1000, 750);
    expect(check(join(photo, gain))).not.toBeNull();
    expect(check(mpf(photo, [gain]))).not.toBeNull();
  });

  it("refuses when the images together exceed the pixel budget", () => {
    expect(check(join(image(7000, 6000), image(3000, 3000)))).toBeNull();
    expect(check(mpf(image(7000, 6000), [image(3000, 3000)]))).toBeNull();
  });

  it("refuses an MPF index with 5 entries and more than 4 stored images", () => {
    const small = image(16, 16);
    expect(check(mpf(small, [small, small, small, small]))).toBeNull();
    expect(check(mpf(small, [small, small, small]))).not.toBeNull();
    expect(check(join(small, small, small, small, small))).toBeNull();
    expect(check(join(small, small, small, small))).not.toBeNull();
  });

  it("counts an appended image whose SOI is followed by bytes before its first marker", () => {
    const withJunk = Uint8Array.from([0xff, 0xd8, 0x00, 0x12, ...image(30000, 30000).subarray(2)]);
    expect(check(join(image(16, 16), withJunk))).toBeNull();
    const smallWithJunk = Uint8Array.from([0xff, 0xd8, 0x00, 0x12, ...image(16, 16).subarray(2)]);
    expect(check(join(image(16, 16), smallWithJunk))).not.toBeNull();
  });

  it("refuses an extra image that does not parse, instead of skipping it", () => {
    expect(check(join(image(16, 16), Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 0, 0])))).toBeNull();
    expect(check(join(image(16, 16), Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])))).toBeNull();
  });

  it("applies the plain-JPEG and side checks to extra images", () => {
    const extraTwoFrames = jpegFile([sof(8, 8), sos, sof(60000, 60000), sos]);
    expect(check(join(image(16, 16), extraTwoFrames))).toBeNull();
    expect(check(join(image(16, 16), image(16, 16, 33)))).toBeNull();
    expect(check(join(image(16, 16), image(9000, 10)))).toBeNull();
    expect(check(join(image(16, 16), image(0, 10)))).toBeNull();
  });

  it("counts an image an MPF entry points to inside the first image", () => {
    const big = image(30000, 30000);
    const payload = Array.from(big);
    const first = jpegFile([
      [0xff, 0xfe, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload],
      sof(16, 16),
      sos,
    ]);
    expect(check(first)).not.toBeNull();
    const probe = mpf(first, [], { count: 2, offsets: [1] });
    const embedded = probe.findIndex((_, i) => i > 2 && big.every((v, k) => probe[i + k] === v));
    expect(embedded).toBeGreaterThan(0);
    expect(check(mpf(first, [], { count: 2, offsets: [embedded - 10] }))).toBeNull();
  });

  it("refuses an MPF entry with a zero or out-of-range offset", () => {
    const small = image(16, 16);
    expect(check(mpf(small, [small], { offsets: [0] }))).toBeNull();
    expect(check(mpf(small, [small], { offsets: [5000000] }))).toBeNull();
    expect(check(mpf(small, [small], { offsets: [20] }))).toBeNull();
  });

  it("refuses an MPF index that ends before its tables", () => {
    const small = image(16, 16);
    const file = mpf(small, [small]);
    const shortened = Uint8Array.from(file);
    shortened[4] = 0;
    shortened[5] = 20;
    expect(check(file)).not.toBeNull();
    expect(check(shortened)).toBeNull();
  });

  const mpfSegment = [0xff, 0xe2, 0x00, 0x06, 0x4d, 0x50, 0x46, 0x00];

  it("refuses an image with two MPF segments, first or extra", () => {
    const twoMpf = jpegFile([mpfSegment, mpfSegment, sof(16, 16), sos]);
    expect(check(twoMpf)).toBeNull();
    expect(check(join(image(16, 16), twoMpf))).toBeNull();
  });

  it("refuses an image with many repeated MPF segments, first or extra", () => {
    const manyMpf = jpegFile([...new Array(100000).fill(mpfSegment), sof(16, 16), sos]);
    expect(check(manyMpf)).toBeNull();
    expect(check(join(image(16, 16), manyMpf))).toBeNull();
  });

  it("refuses a second MPF entry tag", () => {
    const small = image(16, 16);
    expect(check(mpf(small, [small], { tags: 2 }))).toBeNull();
  });

  it("counts an MPF image that is also found after the first EOI once", () => {
    const small = image(16, 16);
    expect(check(mpf(small, [small, small, small]))).not.toBeNull();
  });
});

describe("loadCheckedImage", () => {
  const padded = (header, size) => {
    const out = new Uint8Array(size);
    out.set(header);
    return out;
  };
  const files = {
    small: pngHeader(512, 512),
    huge: pngHeader(60000, 60000),
    hugepadded: padded(pngHeader(60000, 60000), 3000000),
    bigphoto: padded(jpegHeader(6000, 4000), 200000),
    exifphoto: exifJpeg(6000, 4000),
    svgsized: text(
      "<svg xmlns='http://www.w3.org/2000/svg' width='512' height='256' viewBox='0 0 512 256'><rect/></svg>"
    ),
    hugeexif: exifJpeg(60000, 60000),
    html: text("<!doctype html><p>not an image</p>"),
    bightml: text("<!doctype html>" + "x".repeat(999985)),
    gif: gifFile(400, 300, 1),
    smallsvg: text("<svg xmlns='http://www.w3.org/2000/svg'><script>x</script></svg>"),
    bigsvg: text("<svg xmlns='http://www.w3.org/2000/svg'>" + " ".repeat(300000) + "</svg>"),
    oversvg: text("<svg xmlns='http://www.w3.org/2000/svg'>" + " ".repeat(1100000) + "</svg>"),
    bigpng: padded(pngHeader(512, 512), 21000000),
  };
  const at = (name) => `${IPFS_GATEWAY}/ipfs/${CIDV0}/${name}`;
  const other = (name) => `https://other.example/${name}`;
  let reads;
  let cancels;

  //Serves `files` by last path segment on any host, in 1000-byte chunks.
  const fakeFetch = jest.fn(async (url) => {
    const body = files[String(url).split("/").pop()];
    if (!body) return { ok: false, status: 404, body: null };
    let offset = 0;
    const reader = {
      read: async () => {
        if (offset >= body.length) return { done: true, value: undefined };
        const value = body.subarray(offset, offset + 1000);
        offset += value.length;
        reads[url] = offset;
        return { done: false, value };
      },
      cancel: jest.fn(async () => {
        cancels.push(url);
      }),
    };
    return { ok: true, status: 200, body: { getReader: () => reader } };
  });
  const serve = fakeFetch.getMockImplementation();

  beforeEach(() => {
    reads = {};
    cancels = [];
    fakeFetch.mockClear();
    fakeFetch.mockImplementation(serve);
    global.fetch = fakeFetch;
    URL.createObjectURL = jest.fn(() => "blob:test");
  });

  const live = [];
  const controllersFor = (n) => {
    const controllers = Array.from({ length: n }, () => new AbortController());
    live.push(...controllers);
    return controllers;
  };

  afterEach(async () => {
    live.splice(0).forEach((c) => c.abort());
    await new Promise((resolve) => setTimeout(resolve, 10));
    delete global.fetch;
    delete URL.createObjectURL;
  });

  it("makes one plain GET with no credentials, no Range header and no referrer", async () => {
    await loadCheckedImage(at("small"));
    await loadCheckedImage(other("small"));
    expect(fakeFetch).toHaveBeenCalledTimes(2);
    fakeFetch.mock.calls.forEach(([, init]) => {
      expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
      expect(init.headers).toBeUndefined();
    });
  });

  describe("on the IPFS gateway", () => {
    it("returns the gateway URL itself after the check", async () => {
      expect(await loadCheckedImage(at("small"))).toBe(at("small"));
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    });

    it("allows a real-shaped GIF and a 24 MP photo", async () => {
      expect(await loadCheckedImage(at("gif"))).toBe(at("gif"));
      expect(await loadCheckedImage(at("bigphoto"))).toBe(at("bigphoto"));
    });

    it("decides a JPEG whose size comes after 64 KB of metadata on the full body", async () => {
      expect(await loadCheckedImage(at("exifphoto"))).toBe(at("exifphoto"));
      expect(await loadCheckedImage(at("hugeexif"))).toBeNull();
    });

    it("does not treat a non-CID path on the gateway host as gateway content", async () => {
      const url = `${IPFS_GATEWAY}/ipfs/../x/small`;
      expect(await loadCheckedImage(url)).not.toBe(url);
    });

    it.each(["smallsvg", "bigsvg", "oversvg", "svgsized"])("refuses the gateway SVG %s", async (name) => {
      expect(await loadCheckedImage(at(name))).toBeNull();
    });

    it("stops reading an SVG once the head is checked", async () => {
      expect(await loadCheckedImage(at("oversvg"))).toBeNull();
      expect(reads[at("oversvg")]).toBe(66000);
      expect(cancels).toEqual([at("oversvg")]);
    });

    it("returns null for an oversized image", async () => {
      expect(await loadCheckedImage(at("huge"))).toBeNull();
    });

    it("stops the download once the header of a padded oversized image is read", async () => {
      expect(await loadCheckedImage(at("hugepadded"))).toBeNull();
      expect(reads[at("hugepadded")]).toBe(66000);
      expect(cancels).toEqual([at("hugepadded")]);
    });

    it("cancels the body of a rejected response", async () => {
      const cancel = jest.fn(async () => {});
      fakeFetch.mockImplementationOnce(async () => ({ ok: false, status: 500, body: { cancel } }));
      expect(await loadCheckedImage(at("small"))).toBeNull();
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    it("returns null for bytes that are not an image, or a missing file", async () => {
      expect(await loadCheckedImage(at("html"))).toBeNull();
      expect(await loadCheckedImage(at("missing"))).toBeNull();
    });

    it("stops reading a large body that is not an image at the head check", async () => {
      expect(await loadCheckedImage(at("bightml"))).toBeNull();
      expect(reads[at("bightml")]).toBe(66000);
      expect(cancels).toEqual([at("bightml")]);
    });

    it("stops a download over 20 MB at the cap", async () => {
      expect(await loadCheckedImage(at("bigpng"))).toBeNull();
      expect(reads[at("bigpng")]).toBe(20001000);
      expect(cancels).toEqual([at("bigpng")]);
    });
  });

  describe("on other https hosts", () => {
    it("returns a blob URL of the checked bytes", async () => {
      expect(await loadCheckedImage(other("small"))).toBe("blob:test");
      expect(URL.createObjectURL.mock.calls[0][0].type).toBe("image/png");
    });

    it("returns a blob URL for a JPEG whose size comes after 64 KB of metadata", async () => {
      expect(await loadCheckedImage(other("exifphoto"))).toBe("blob:test");
    });

    it("refuses SVG", async () => {
      expect(await loadCheckedImage(other("smallsvg"))).toBeNull();
      expect(await loadCheckedImage(other("bigsvg"))).toBeNull();
      expect(await loadCheckedImage(other("svgsized"))).toBeNull();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    });

    it("returns a blob copy, not the URL, for an IPFS path on another host", async () => {
      expect(await loadCheckedImage(other(`ipfs/${CIDV0}/small`))).toBe("blob:test");
    });

    it("returns null for an oversized image", async () => {
      expect(await loadCheckedImage(other("huge"))).toBeNull();
    });

    it("returns null when the host blocks the read", async () => {
      fakeFetch.mockImplementation(async () => {
        throw new TypeError("Failed to fetch");
      });
      expect(await loadCheckedImage(other("small"))).toBeNull();
    });
  });

  const stalledFetch = (url, init) =>
    new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const fetchCalls = async (n) => {
    while (fakeFetch.mock.calls.length < n) await Promise.resolve();
  };

  it("gives up after 30 seconds on a stalled host", async () => {
    jest.useFakeTimers();
    try {
      fakeFetch.mockImplementation(stalledFetch);
      const result = loadCheckedImage(other("small"));
      await fetchCalls(1);
      jest.advanceTimersByTime(29999);
      expect(fakeFetch.mock.calls[0][1].signal.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      expect(await result).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("aborts the fetch when the caller's signal aborts", async () => {
    fakeFetch.mockImplementation(stalledFetch);
    const controller = new AbortController();
    const result = loadCheckedImage(other("small"), { signal: controller.signal });
    await fetchCalls(1);
    controller.abort();
    expect(await result).toBeNull();
  });

  it("runs at most four checks at once and lets a waiting check be aborted", async () => {
    fakeFetch.mockImplementation(stalledFetch);
    const controllers = [0, 1, 2, 3, 4, 5].map(() => new AbortController());
    const results = controllers.map((c) => loadCheckedImage(other("small"), { signal: c.signal }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fakeFetch).toHaveBeenCalledTimes(4);
    controllers[5].abort();
    expect(await results[5]).toBeNull();
    controllers[0].abort();
    expect(fakeFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(await results[0]).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fakeFetch).toHaveBeenCalledTimes(5);
    controllers.forEach((c) => c.abort());
    expect(await Promise.all(results)).toEqual([null, null, null, null, null, null]);
  });

  const race = (promise) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve("delayed"), 200))]);

  it("keeps four stalled checks on another host from delaying a gateway check", async () => {
    fakeFetch.mockImplementation((url, init) =>
      String(url).startsWith(IPFS_GATEWAY) ? serve(url, init) : stalledFetch(url, init)
    );
    const controllers = controllersFor(5);
    const results = controllers.map((c, n) => loadCheckedImage(other(`hang${n}`), { signal: c.signal }));
    expect(await race(loadCheckedImage(at("small")))).toBe(at("small"));
    controllers.forEach((c) => c.abort());
    await Promise.all(results);
  });

  it("keeps four stalled gateway checks from delaying a check on another host", async () => {
    fakeFetch.mockImplementation((url, init) =>
      String(url).startsWith(IPFS_GATEWAY) ? stalledFetch(url, init) : serve(url, init)
    );
    const controllers = controllersFor(4);
    const results = controllers.map((c, n) => loadCheckedImage(at(`hang${n}`), { signal: c.signal }));
    expect(await race(loadCheckedImage(other("small")))).toBe("blob:test");
    controllers.forEach((c) => c.abort());
    await Promise.all(results);
  });

  it("limits each pool to four checks", async () => {
    fakeFetch.mockImplementation(stalledFetch);
    const controllers = controllersFor(12);
    const results = controllers.map((c, n) =>
      loadCheckedImage(n % 2 ? at(`g${n}`) : other(`o${n}`), { signal: c.signal })
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    const started = fakeFetch.mock.calls.map(([url]) => String(url));
    expect(started.filter((url) => url.startsWith(IPFS_GATEWAY))).toHaveLength(4);
    expect(started.filter((url) => !url.startsWith(IPFS_GATEWAY))).toHaveLength(4);
    controllers.forEach((c) => c.abort());
    await Promise.all(results);
  });

  it("starts the 30 second timeout when a check gets its slot, not when it queues", async () => {
    fakeFetch.mockImplementation(stalledFetch);
    const setTimeoutSpy = jest.spyOn(global, "setTimeout");
    const timeouts = () => setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 30000).length;
    const controllers = controllersFor(5);
    try {
      const results = controllers.map((c, n) => loadCheckedImage(other(`q${n}`), { signal: c.signal }));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(fakeFetch).toHaveBeenCalledTimes(4);
      expect(timeouts()).toBe(4);
      controllers[0].abort();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(fakeFetch).toHaveBeenCalledTimes(5);
      expect(timeouts()).toBe(5);
      controllers.forEach((c) => c.abort());
      await Promise.all(results);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("never fetches a URL that is not https", async () => {
    expect(await loadCheckedImage("http://other.example/small")).toBeNull();
    expect(await loadCheckedImage("javascript:alert(1)")).toBeNull();
    expect(await loadCheckedImage(undefined)).toBeNull();
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});

describe("checkDataImage", () => {
  const b64 = (bytes) => Buffer.from(bytes).toString("base64");

  it("returns the URI for a base64 image within the limits", () => {
    const uri = `data:image/png;base64,${b64(pngHeader(64, 64))}`;
    expect(checkDataImage(uri)).toBe(uri);
    expect(checkDataImage(`data:image/gif;base64,${b64(gifFile(400, 300, 1))}`)).not.toBeNull();
    expect(checkDataImage(`data:image/jpg;base64,${b64(jpegHeader(64, 64))}`)).not.toBeNull();
  });

  it("returns null for an oversized image, non-image bytes, bad base64 or another scheme", () => {
    expect(checkDataImage(`data:image/png;base64,${b64(pngHeader(60000, 60000))}`)).toBeNull();
    expect(checkDataImage(`data:text/html;base64,${b64(text("<p>x</p>"))}`)).toBeNull();
    expect(checkDataImage(`data:image/png;base64,${b64(text("<p>x</p>"))}`)).toBeNull();
    expect(checkDataImage("data:image/png;base64,!!!")).toBeNull();
    expect(checkDataImage("https://x.example/a.png")).toBeNull();
  });

  it("refuses SVG and input over the byte limit before decoding", () => {
    expect(
      checkDataImage(`data:image/svg+xml;base64,${b64(text("<svg xmlns='http://www.w3.org/2000/svg'/>"))}`)
    ).toBeNull();
    const atob = jest.spyOn(global, "atob");
    expect(checkDataImage(`data:image/png;base64,${"A".repeat(30000000)}`)).toBeNull();
    expect(atob).not.toHaveBeenCalled();
    atob.mockRestore();
  });
});

describe("image structure edge cases", () => {
  const bytes = (...parts) => Uint8Array.from(parts.flat());
  const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const ascii = (text) => Array.from(text, (c) => c.charCodeAt(0));
  const chunk = (type, length, data = []) => [...u32(length), ...ascii(type), ...data, 0, 0, 0, 0];
  const pngStart = [
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk("IHDR", 13, [...u32(100), ...u32(100), 8, 6, 0, 0, 0]),
  ];
  const gif = (looping) =>
    bytes(
      [71, 73, 70, 56, 57, 97, 10, 0, 10, 0, 0, 0, 0],
      [0x21, 0xff, 11, ...ascii("NETSCAPE2.0"), ...looping],
      [0x2c, 0, 0, 0, 0, 10, 0, 10, 0, 0, 2, 2, 0x44, 1, 0, 0x3b]
    );
  const sof = (w, h) => [0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0];
  const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0x34];
  const jpeg = (...parts) => [0xff, 0xd8, ...parts.flat(), 0xff, 0xd9];
  const checkJpeg = (file) => checkDataImage(`data:image/jpeg;base64,${Buffer.from(file).toString("base64")}`);

  it("rejects a PNG that reaches IEND without IDAT, and keeps one whose IDAT is past the bytes read", () => {
    expect(readImageSize(bytes(pngStart, chunk("IEND", 0)))).toBeNull();
    expect(readImageSize(bytes(pngStart, [...u32(100_000), ...ascii("tEXt"), 1, 2, 3]))).not.toBeNull();
  });

  it("rejects a GIF looping block with more than one sub-block", () => {
    expect(readImageSize(gif([3, 1, 0, 0, 0]))).not.toBeNull();
    expect(readImageSize(gif([3, 1, 0, 0, 1, 2, 0]))).toBeNull();
  });

  it("counts a JPEG stored inside a segment of an appended image", () => {
    const inner = jpeg(sof(30000, 30000), sos);
    const segment = [0xff, 0xef, (inner.length + 2) >> 8, (inner.length + 2) & 255, ...inner];
    expect(checkJpeg([...jpeg(sof(640, 480), sos), ...jpeg(segment, sof(16, 16), sos)])).toBeNull();
    expect(
      checkJpeg([...jpeg(sof(640, 480), sos), ...jpeg([0xff, 0xef, 0, 4, 1, 2], sof(16, 16), sos)])
    ).not.toBeNull();
  });
});
