// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_IPFS_GATEWAY } from "../core/index.ts";
import { REFUSED_PICTURES } from "../test/creatorLinks.ts";
import {
  gif,
  jpegOf,
  padded,
  png,
  repeat,
  segment,
  sof,
  textFile,
  webpLossless,
} from "../test/safe-content/pictureFiles.ts";
import { pictureSource, watchPicture } from "./pictureCheck.ts";

const CID_V0 = "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o";
const CID_V1 = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const FILES = `${DEFAULT_IPFS_GATEWAY}/ipfs`;

describe("where a picture comes from", () => {
  it.each([
    [`/ipfs/${CID_V0}/logo.png`, `${FILES}/${CID_V0}/logo.png`],
    [`ipfs/${CID_V1}`, `${FILES}/${CID_V1}`],
    [`ipfs://${CID_V0}`, `${FILES}/${CID_V0}`],
    [`ipfs://ipfs/${CID_V0}`, `${FILES}/${CID_V0}`],
    [`ipfs://${CID_V0}?filename=a.png`, `${FILES}/${CID_V0}`],
    [`ipfs://${CID_V0}#top`, `${FILES}/${CID_V0}`],
    [` /ipfs/${CID_V0}/a.png `, `${FILES}/${CID_V0}/a.png`],
    [`https://site.invalid/ipfs/${CID_V0}/a.png?x=1`, `${FILES}/${CID_V0}/a.png`],
    [`HTTPS://site.invalid/ipfs/${CID_V0}/a.png`, `${FILES}/${CID_V0}/a.png`],
    [`${FILES}/${CID_V0}/a%20b.png`, `${FILES}/${CID_V0}/a%20b.png`],
    [`ipfs://b${"a".repeat(50)}`, `${FILES}/b${"a".repeat(50)}`],
    [`ipfs://b${"a".repeat(199)}`, `${FILES}/b${"a".repeat(199)}`],
  ])("%j is a file of the file server", (src, url) => {
    expect(pictureSource(src)).toEqual({ kind: "file", url });
  });

  it.each([
    ["https://site.invalid/a.png", "https://site.invalid/a.png"],
    [" HTTPS://Site.invalid/A.png ", "https://site.invalid/A.png"],
    ["https://site.invalid/not/ipfs/a.png", "https://site.invalid/not/ipfs/a.png"],
    [`https://site.invalid/ipfs/b${"a".repeat(49)}`, `https://site.invalid/ipfs/b${"a".repeat(49)}`],
    [`https://site.invalid/ipfs/b${"a".repeat(200)}`, `https://site.invalid/ipfs/b${"a".repeat(200)}`],
  ])("%j is on another website", (src, url) => {
    expect(pictureSource(src)).toEqual({ kind: "website", url });
  });

  it.each([
    ...REFUSED_PICTURES,
    "",
    undefined,
    7,
    "/ipfs/short/a.png",
    `/ipfs/${CID_V0}?x=1`,
    `/ipfs/${CID_V0}/../../x`,
    `/ipfs/${CID_V0}/../${CID_V0}X`,
    `/ipfs/${CID_V0}/../../ipns/${CID_V0}`,
    `/ipfs/${CID_V0}/a..%2F..%2Fx`,
    `/ipfs/${CID_V0}/a..%5C..%5Cx`,
    `/ipfs/ipfs:${CID_V0}/a.png`,
    `/ipfs/${CID_V0}@site.invalid`,
    `ipfs://b${"a".repeat(49)}`,
    `ipfs://b${"a".repeat(200)}`,
    "https://name@site.invalid/a.png",
    "https://name:word@site.invalid/a.png",
    `https://name@site.invalid/ipfs/${CID_V0}/a.png`,
    `https://:word@site.invalid/ipfs/${CID_V0}/a.png`,
  ])("%j is no picture", (src) => {
    expect(pictureSource(src)).toBeUndefined();
  });
});

describe("a picture written in the text itself", () => {
  const inline = (type: string, file: Uint8Array) =>
    `data:image/${type};base64,${Buffer.from(file).toString("base64")}`;

  it.each([
    ["png", png(64, 64)],
    ["jpeg", jpegOf(sof(64, 64))],
    ["jpg", jpegOf(sof(64, 64))],
    ["gif", gif(64, 64)],
    ["webp", webpLossless(64, 64)],
  ])("is shown as written: %s", (type, file) => {
    const src = inline(type, file);
    expect(pictureSource(src)).toEqual({ kind: "inline", url: src });
  });

  it("is read without the spaces the formatter encoded", () => {
    const src = inline("png", png(64, 64));
    expect(pictureSource(src.replace("iVBO", "iVBO%20"))).toEqual({ kind: "inline", url: src });
  });

  it.each([
    ["one too large", inline("png", png(8193, 1))],
    ["no picture", inline("png", textFile("<p>x</p>"))],
    ["bytes that do not decode", "data:image/png;base64,%%%"],
    ["an SVG", inline("svg+xml", textFile("<svg xmlns='http://www.w3.org/2000/svg'/>"))],
    ["a page", inline("png", png(64, 64)).replace("image/png", "text/html")],
    ["text not in base64", "data:image/png,iVBORw0KGgo"],
  ])("is refused: %s", (_name, src) => {
    expect(pictureSource(src)).toBeUndefined();
  });
});

/** What the file server holds, by the last segment of the address. */
const files: Readonly<Record<string, Uint8Array>> = {
  "small.png": png(640, 480),
  "large.png": padded(png(8193, 1), 65_537),
  "photo.jpg": jpegOf(...repeat(2, segment(0xe1, repeat(60_000, 0))), sof(6000, 4000)),
  "large-photo.jpg": jpegOf(...repeat(2, segment(0xe1, repeat(60_000, 0))), sof(9000, 4000)),
  "page.png": textFile("<!doctype html>".padEnd(65_537, "x")),
  "short-page.png": textFile("<!doctype html>"),
  "20-megabytes.png": padded(png(640, 480), 20_000_000),
  "over-20-megabytes.png": padded(png(640, 480), 20_000_001),
};
/** Where the chunk of a file that starts at `from` ends: the first two end at 65,535 and 65,536 bytes. */
const chunkEnd = (from: number) => (from < 65_535 ? 65_535 : from < 65_536 ? 65_536 : from + 1000);

let read: Record<string, number>;
let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;

/** Sends a file in chunks and counts the bytes read; an abort ends the download. */
const serve: typeof globalThis.fetch = (input, init) => {
  const name = String(input).split("/").at(-1) ?? "";
  const file = files[name];
  if (file === undefined) return Promise.resolve(new Response("not found", { status: 404 }));
  let at = 0;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      start(controller) {
        init?.signal?.addEventListener("abort", () => {
          controller.error(new Error("aborted"));
        });
      },
      pull(controller) {
        if (at >= file.length) {
          controller.close();
          return;
        }
        const end = Math.min(chunkEnd(at), file.length);
        controller.enqueue(new Uint8Array(file.subarray(at, end)));
        at = end;
        read[name] = at;
      },
    },
    { highWaterMark: 0 },
  );
  return Promise.resolve(new Response(body));
};

/** A server that takes the request and never answers; as in a browser, an aborted request is not sent. */
const stall: typeof globalThis.fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    const abort = () => {
      reject(new Error("aborted"));
    };
    if (init?.signal?.aborted === true) abort();
    init?.signal?.addEventListener("abort", abort);
  });

const at = (name: string) => `${FILES}/${CID_V0}/${name}`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const leave = new Set<() => void>();

/** The verdicts one picture on the page is given; it leaves at `stop`, or when the test ends. */
function watch(name: string) {
  const verdicts: boolean[] = [];
  const stopWatching = watchPicture(at(name), (allowed) => verdicts.push(allowed));
  const stop = () => {
    if (leave.delete(stop)) stopWatching();
  };
  leave.add(stop);
  return { verdicts, stop };
}

/** The verdict on a file nobody else shows. */
async function verdictOn(name: string): Promise<boolean | undefined> {
  const { verdicts, stop } = watch(name);
  await vi.waitFor(() => expect(verdicts).toHaveLength(1), { timeout: 10_000 });
  stop();
  return verdicts[0];
}

beforeEach(() => {
  read = {};
  fetch = vi.fn<typeof globalThis.fetch>(serve);
  vi.stubGlobal("fetch", fetch);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const stop of leave) stop();
  await settle();
  vi.unstubAllGlobals();
});

describe("the check of a file on the file server", () => {
  it("is one GET with no cookie and no referrer", async () => {
    expect(await verdictOn("small.png")).toBe(true);
    expect(fetch.mock.calls.map(([address]) => address)).toEqual([at("small.png")]);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    expect(fetch.mock.calls[0]?.[1]?.headers).toBeUndefined();
  });

  it.each([
    ["photo.jpg", true],
    ["large-photo.jpg", false],
    ["short-page.png", false],
    ["missing.png", false],
    ["20-megabytes.png", true],
    ["over-20-megabytes.png", false],
  ])("of %s: allowed %s", async (name, allowed) => {
    expect(await verdictOn(name)).toBe(allowed);
  });

  it.each(["large.png", "page.png"])(
    "stops the download of %s once its first 65,536 bytes rule it out",
    async (name) => {
      expect(await verdictOn(name)).toBe(false);
      expect(read[name]).toBe(65_536);
      expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    },
  );

  it("fails when the server cannot be reached", async () => {
    fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await verdictOn("small.png")).toBe(false);
  });

  it("gives up after 30 seconds, counted from its own start", async () => {
    vi.useFakeTimers();
    fetch.mockImplementation(stall);
    const first = ["1", "2", "3", "4"].map(watch);
    await vi.advanceTimersByTimeAsync(10_000);
    const waiting = watch("5");
    expect(fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(first.map(({ verdicts }) => verdicts)).toEqual(repeat(4, []));
    await vi.advanceTimersByTimeAsync(1);
    expect(first.map(({ verdicts }) => verdicts)).toEqual(repeat(4, [false]));
    expect(fetch).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(waiting.verdicts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(waiting.verdicts).toEqual([false]);
  });

  it("runs at most four at once, and a picture that left while it waited asks nothing", async () => {
    fetch.mockImplementation(stall);
    const pictures = ["1", "2", "3", "4", "5", "6"].map(watch);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(4);
    // The fifth leaves while it waits, so the place the first gives up goes to the sixth.
    pictures[4]?.stop();
    pictures[0]?.stop();
    await settle();
    const live = fetch.mock.calls.filter(([, init]) => init?.signal?.aborted === false).map(([address]) => address);
    expect(live).toEqual([at("2"), at("3"), at("4"), at("6")]);
  });
});

describe("pictures with the same address", () => {
  it("share one check, and each is told its verdict, also one that comes later", async () => {
    const first = watch("small.png");
    const second = watch("small.png");
    await vi.waitFor(() => expect(second.verdicts).toEqual([true]));
    expect(first.verdicts).toEqual([true]);
    const third = watch("small.png");
    await settle();
    expect(third.verdicts).toEqual([true]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keep the check going when one leaves, tell it nothing more, and stop it with the last", async () => {
    fetch.mockImplementation(stall);
    const first = watch("small.png");
    const second = watch("small.png");
    await settle();
    const signal = fetch.mock.calls[0]?.[1]?.signal;
    first.stop();
    expect(signal?.aborted).toBe(false);
    second.stop();
    expect(signal?.aborted).toBe(true);
    await settle();
    expect([...first.verdicts, ...second.verdicts]).toEqual([]);
  });

  it("are checked again when one comes after the last left", async () => {
    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await verdictOn("small.png")).toBe(false);
    expect(await verdictOn("small.png")).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
