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
const text = (s) => new TextEncoder().encode(s);

describe("toGatewayUrl", () => {
  it("maps IPFS paths in their common forms to the Kleros gateway", () => {
    expect(toGatewayUrl(`/ipfs/${CIDV0}/logo.png`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}/logo.png`);
    expect(toGatewayUrl(`ipfs://${CIDV0}`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}`);
    expect(toGatewayUrl(`ipfs/${CIDV1}`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV1}`);
    expect(toGatewayUrl(`https://ipfs.io/ipfs/${CIDV0}/a.png`)).toBe(`${IPFS_GATEWAY}/ipfs/${CIDV0}/a.png`);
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
    ].forEach((input) => expect(toGatewayUrl(input)).toBeNull());
  });
});

describe("readImageSize and isAllowedSize", () => {
  it("uses the agreed limits", () => {
    expect(LIMITS).toEqual({
      maxSide: 8192,
      maxPixels: 50000000,
      maxBytes: 20000000,
      maxSvgBytes: 1000000,
      headBytes: 65536,
    });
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
    html: text("<!doctype html><p>not an image</p>"),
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

  afterEach(() => {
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

    it("allows SVG up to 1 MB and stops a larger one at the cap", async () => {
      expect(await loadCheckedImage(at("smallsvg"))).toBe(at("smallsvg"));
      expect(await loadCheckedImage(at("bigsvg"))).toBe(at("bigsvg"));
      expect(await loadCheckedImage(at("oversvg"))).toBeNull();
      expect(reads[at("oversvg")]).toBe(1001000);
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

    it("returns null for bytes that are not an image, or a missing file", async () => {
      expect(await loadCheckedImage(at("html"))).toBeNull();
      expect(await loadCheckedImage(at("missing"))).toBeNull();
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

    it("refuses SVG", async () => {
      expect(await loadCheckedImage(other("smallsvg"))).toBeNull();
      expect(await loadCheckedImage(other("bigsvg"))).toBeNull();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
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
  });

  it("returns null for an oversized image, non-image bytes, bad base64 or another scheme", () => {
    expect(checkDataImage(`data:image/png;base64,${b64(pngHeader(60000, 60000))}`)).toBeNull();
    expect(checkDataImage(`data:text/html;base64,${b64(text("<p>x</p>"))}`)).toBeNull();
    expect(checkDataImage(`data:image/png;base64,${b64(text("<p>x</p>"))}`)).toBeNull();
    expect(checkDataImage("data:image/png;base64,!!!")).toBeNull();
    expect(checkDataImage("https://x.example/a.png")).toBeNull();
  });
});
