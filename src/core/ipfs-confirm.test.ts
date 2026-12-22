// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { answer, rejection, stubGateway, utf16le, utf8, type GatewayAnswer } from "../test/gateway-double.ts";
import { fetchConfirmedFile, fetchFile, isFileTooLarge, parseJsonLikeAxios } from "./ipfs.ts";

// D-58: fetchConfirmedFile downloads a file judged invalid from its bytes once more with cache mode 'reload'. A body
// that passes is used; equal bytes with no declared length above what arrived keep the second verdict; anything else
// is a failed download. Small hand-written bodies; each answer is a fresh Response.

const URL_ = "http://gateway.invalid/ipfs/file.json";
const ACCEPT = "application/json, text/plain, */*";
const FULL = '{"title":"Case","description":"A complete file"}';
const CUT = FULL.slice(0, 20);
const BAD = "<html>Not found</html>";
const OTHER_BAD = "<html>Gateway error</html>";

/** The test loader's verdict: a JSON object is valid; anything else is invalid, labelled by what it is. */
type Verdict = { readonly kind: "object" | "not-json" | "not-object"; readonly text: string };

/** A judge with the status rule of a loader: exactly 200 (policy, evidence) or any 2xx (case file). */
function judge(rule: "200" | "2xx" = "200") {
  return ({ status, text }: { status: number; text: string }) => {
    if (rule === "200" && status !== 200) throw new Error(`Returned status code ${status}`);
    const parsed = parseJsonLikeAxios(text);
    const kind =
      parsed === undefined
        ? "not-json"
        : typeof parsed.json === "object" && parsed.json !== null && !Array.isArray(parsed.json)
          ? "object"
          : "not-object";
    return { value: { kind, text } as Verdict, invalid: kind !== "object" };
  };
}

/** Serves the two downloads of one call. */
function serve(first: () => GatewayAnswer, second = first) {
  return stubGateway((_url, n) => (n === 0 ? first() : second()));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the request init: cache mode only", () => {
  it("without the option the init has no cache key and only the Accept header", async () => {
    const http = serve(() => answer(FULL));
    await fetchFile(URL_);
    expect(http.requests[0]?.init).toEqual({ headers: { Accept: ACCEPT } });
    expect(http.requests[0]?.init).not.toHaveProperty("cache");
  });

  it("with the option the init has cache 'reload' and the same headers (no Cache-Control, Pragma or If-*)", async () => {
    const http = serve(() => answer(FULL));
    await fetchConfirmedFile(URL_, { cache: "reload" }, judge());
    expect(http.requests[0]?.init).toEqual({ headers: { Accept: ACCEPT }, cache: "reload" });
  });

  it("the second download goes to the same URL with the same headers and signal, with cache 'reload'", async () => {
    const http = serve(
      () => answer(CUT),
      () => answer(FULL),
    );
    const { signal } = new AbortController();
    await fetchConfirmedFile(URL_, { signal }, judge());
    expect(http.requests).toEqual([
      { url: URL_, init: { headers: { Accept: ACCEPT }, signal } },
      { url: URL_, init: { headers: { Accept: ACCEPT }, signal, cache: "reload" } },
    ]);
  });

  it("a first download with the option uses 'reload' too; the second keeps it", async () => {
    const http = serve(
      () => answer(BAD),
      () => answer(FULL),
    );
    await fetchConfirmedFile(URL_, { cache: "reload" }, judge());
    expect(http.requests.map((request) => request.init?.cache)).toEqual(["reload", "reload"]);
  });

  it("the second download takes confirmSignal's signal when given; a throw there skips it and rejects the call", async () => {
    const own = new AbortController();
    let http = serve(
      () => answer(BAD),
      () => answer(FULL),
    );
    const first = new AbortController();
    await fetchConfirmedFile(URL_, { signal: first.signal, confirmSignal: () => own.signal }, judge());
    expect(http.requests.map((request) => request.init?.signal)).toEqual([first.signal, own.signal]);

    http = serve(() => answer(BAD));
    const error = await rejection(
      fetchConfirmedFile(
        URL_,
        {
          confirmSignal: () => {
            throw new Error("no time left");
          },
        },
        judge(),
      ),
    );
    expect(error.message).toBe("no time left");
    expect(http.requests).toHaveLength(1);
  });
});

describe("the D-58 rule", () => {
  it("a valid first body is the result after one download", async () => {
    const http = serve(() => answer(FULL));
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "object", text: FULL });
    expect(http.requests).toHaveLength(1);
  });

  it("the judge gets the bytes as they came, a byte-order mark and invalid UTF-8 included", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xff, 0xc3]);
    serve(() => answer(bytes));
    const read = fetchConfirmedFile(URL_, {}, (file) => ({ value: file, invalid: false }));
    expect(await read).toEqual({ status: 200, bytes, text: "a\ufffd\ufffd", data: "a\ufffd\ufffd" });
  });

  it("a cut body, then the full one: the full one is the result", async () => {
    const http = serve(
      () => answer(CUT, { declared: FULL.length }),
      () => answer(FULL),
    );
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "object", text: FULL });
    expect(http.requests).toHaveLength(2);
  });

  it("the same cut twice with the full length declared: a failed download (Network Error)", async () => {
    serve(() => answer(CUT, { declared: FULL.length }));
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
  });

  it("the same cut twice with no Content-Length: the cut's verdict (the known limit)", async () => {
    serve(() => answer(CUT));
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "not-json", text: CUT });
  });

  it("equal bad bodies with a declared length above the bytes on one answer only: a failed download, either one", async () => {
    serve(
      () => answer(BAD, { declared: BAD.length + 1 }),
      () => answer(BAD, { declared: BAD.length }),
    );
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
    serve(
      () => answer(BAD, { declared: BAD.length }),
      () => answer(BAD, { declared: BAD.length + 1 }),
    );
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
  });

  it("the same complete bad body twice, its length declared: its verdict", async () => {
    const http = serve(() => answer(BAD, { declared: BAD.length }));
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "not-json", text: BAD });
    expect(http.requests).toHaveLength(2);
  });

  it("two different bad bodies: a failed download (Network Error), no third download", async () => {
    const http = serve(
      () => answer(BAD),
      () => answer(OTHER_BAD),
    );
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
    expect(http.requests).toHaveLength(2);
  });

  it("a second download that fails gives its own failure, with no third download: network error, 404, 500", async () => {
    for (const [second, message] of [
      [() => "network error" as const, "Network Error"],
      [() => answer("gone", { status: 404 }), "Request failed with status code 404"],
      [() => answer("", { status: 500 }), "Request failed with status code 500"],
    ] as const) {
      const http = serve(() => answer(BAD), second);
      expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe(message);
      expect(http.requests).toHaveLength(2);
    }
  });

  it("a second download ended by its signal is a failed download (Network Error)", async () => {
    const controller = new AbortController();
    const http = serve(
      () => answer(BAD),
      () => "never",
    );
    const call = rejection(fetchConfirmedFile(URL_, { signal: controller.signal }, judge()));
    await vi.waitFor(() => expect(http.requests).toHaveLength(2));
    controller.abort();
    expect((await call).message).toBe("Network Error");
  });

  it("a valid-looking 206 on the second download: refused under the 200 rule, used under the 2xx rule", async () => {
    serve(
      () => answer(BAD),
      () => answer(FULL, { status: 206 }),
    );
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge("200")))).message).toBe("Returned status code 206");
    serve(
      () => answer(BAD),
      () => answer(FULL, { status: 206 }),
    );
    expect(await fetchConfirmedFile(URL_, {}, judge("2xx"))).toEqual({ kind: "object", text: FULL });
  });

  it("a 2xx second download over the byte cap is the size outcome (isFileTooLarge), with no third download", async () => {
    const http = serve(
      () => answer(BAD),
      () => answer(`{"title":"${"a".repeat(64)}"}`),
    );
    const error = await rejection(fetchConfirmedFile(URL_, { maxBytes: 32 }, judge()));
    expect(isFileTooLarge(error)).toBe(true);
    expect(http.requests).toHaveLength(2);
  });

  it("equal bytes that pass only under the second answer's charset are used", async () => {
    const bytes = utf16le(FULL);
    serve(
      () => answer(bytes, { headers: { "Content-Type": "application/json" } }),
      () => answer(bytes, { headers: { "Content-Type": "application/json; charset=utf-16le" } }),
    );
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "object", text: FULL });
  });

  it("equal bytes that fail under both charsets with different verdicts: the second verdict", async () => {
    const bytes = utf16le("null");
    serve(
      () => answer(bytes, { headers: { "Content-Type": "application/json" } }),
      () => answer(bytes, { headers: { "Content-Type": "application/json; charset=utf-16le" } }),
    );
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "not-object", text: "null" });
  });

  it("a byte-order mark counts as bytes: the same bad text with and without one is a failed download", async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(BAD)]);
    serve(
      () => answer(bom),
      () => answer(BAD),
    );
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
    serve(() => answer(bom));
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "not-json", text: BAD });
  });

  it("an empty body twice with no declared length is equal bytes; one declaring a length above 0 is a failed download", async () => {
    serve(() => answer(""));
    expect(await fetchConfirmedFile(URL_, {}, judge())).toEqual({ kind: "not-json", text: "" });
    serve(() => answer("", { declared: 5 }));
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
  });

  it("two different invalid byte runs that decode to the same text are different bytes: a failed download", async () => {
    const first = new Uint8Array([0x7b, 0xff, 0x7d]);
    const second = new Uint8Array([0x7b, 0xfe, 0x7d]);
    expect(new TextDecoder().decode(first)).toBe(new TextDecoder().decode(second));
    serve(
      () => answer(first),
      () => answer(second),
    );
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
  });

  it("the second download starts only after the first body was read", async () => {
    let close: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(utf8(BAD));
        close = () => controller.close();
      },
    });
    const http = serve(
      () => new Response(body),
      () => answer(FULL),
    );
    const call = fetchConfirmedFile(URL_, {}, judge());
    await vi.waitFor(() => expect(http.requests).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(http.requests).toHaveLength(1);
    close();
    expect(await call).toEqual({ kind: "object", text: FULL });
    expect(http.requests).toHaveLength(2);
  });

  it("a first download that fails, or a first status the judge refuses, ends the call with no second download", async () => {
    let http = serve(() => "network error");
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Network Error");
    expect(http.requests).toHaveLength(1);
    http = serve(() => answer(FULL, { status: 206 }));
    expect((await rejection(fetchConfirmedFile(URL_, {}, judge()))).message).toBe("Returned status code 206");
    expect(http.requests).toHaveLength(1);
  });
});
