// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchFile, isFileTooLarge } from "./ipfs.ts";

// The per-file byte cap (T22#2) as a final outcome: a caller that repeats failed GETs (core/casefile.ts) stops at once
// on a 2xx body above the cap, and keeps repeating every other failure.

const CAP = 24 * 1024 * 1024;
const MiB = new Uint8Array(1024 * 1024).fill(0x61);

/** A lazy body of `total` bytes of "a" in 1 MiB chunks, served with `status`. */
function serve(total: number, status = 200) {
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (total <= 0) return controller.close();
      const chunk = MiB.subarray(0, Math.min(MiB.length, total));
      total -= chunk.length;
      controller.enqueue(chunk);
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>(async () => new Response(body, { status })),
  );
}

async function rejection(): Promise<unknown> {
  try {
    await fetchFile("u");
  } catch (error) {
    return error;
  }
  throw new Error("fetchFile resolved");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchFile: the size error as a final outcome (isFileTooLarge)", () => {
  it("marks the size error of a 2xx body above 24 MiB, with the same message", async () => {
    serve(CAP + 1);
    const error = await rejection();
    expect(error).toEqual(new Error(`File larger than ${CAP} bytes`));
    expect(isFileTooLarge(error)).toBe(true);
  });

  it("leaves the size error of a non-2xx body above 24 MiB unmarked: a failed request", async () => {
    serve(CAP + 1, 503);
    const error = await rejection();
    expect(error).toEqual(new Error(`File larger than ${CAP} bytes`));
    expect(isFileTooLarge(error)).toBe(false);
  });

  it("leaves status and network errors unmarked", async () => {
    serve(10, 404);
    expect(isFileTooLarge(await rejection())).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    expect(isFileTooLarge(await rejection())).toBe(false);
    expect(isFileTooLarge(new Error(`File larger than ${CAP} bytes`))).toBe(false);
    expect(isFileTooLarge(undefined)).toBe(false);
  });
});
