import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each test loads the module afresh: its answers are kept for the document.
let check: typeof import("./fileTypeCheck.ts");
let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;

beforeEach(async () => {
  vi.resetModules();
  check = await import("./fileTypeCheck.ts");
  fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error("no network")));
  vi.stubGlobal("fetch", fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const FILE = "https://files.kleros.invalid/ipfs/Qm/terms.pdf";

function answers(response: Response | Error) {
  fetch.mockImplementation(() => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response)));
}

async function answerFor(href: string) {
  check.checkFileType(href);
  await vi.waitFor(() => expect(check.fileTypeAnswer(href)).toBeDefined());
  return check.fileTypeAnswer(href);
}

const typed = (type: string | undefined, init: ResponseInit = {}) =>
  new Response(null, { ...init, headers: type === undefined ? {} : { "content-type": type } });

describe("a file server's type answer", () => {
  it("asks once with HEAD for the exact address, without cookies or a referrer", async () => {
    answers(typed("application/pdf"));
    const first = check.checkFileType(`${FILE}#page=2`);
    expect(check.checkFileType(FILE)).toBe(first);
    expect(fetch.mock.calls).toEqual([[FILE, { method: "HEAD", credentials: "omit", referrerPolicy: "no-referrer" }]]);
    expect(await first).toBe("file");
  });

  it("is none while the request is out", () => {
    fetch.mockImplementation(() => new Promise(() => undefined));
    check.checkFileType(FILE);
    expect(check.fileTypeAnswer(FILE)).toBeUndefined();
  });

  it.each([
    // Any type that is not HTML, XML or XSLT opens directly.
    ["application/pdf", "file"],
    ["image/png", "file"],
    ["image/jpeg", "file"],
    ["audio/mpeg", "file"],
    ["video/mp4", "file"],
    ["text/plain; charset=utf-8", "file"],
    ["application/octet-stream", "file"],
    ["application/json", "file"],
    ["application/zip", "file"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "file"],
    ["text/csv", "file"],
    ["text/markdown", "file"],
    // HTML, XSLT and every XML type (text/xml, application/xml, any type ending in +xml) get the leaving warning first.
    ["text/html", "page"],
    ["text/html; charset=utf-8", "page"],
    ["TEXT/HTML", "page"],
    ["application/xhtml+xml", "page"],
    ["application/xml", "page"],
    ["text/xml", "page"],
    ["image/svg+xml", "page"],
    ["text/xsl", "page"],
    ["application/mathml+xml", "page"],
    ["application/rdf+xml", "page"],
    ["application/vnd.wap.xhtml+xml", "page"],
    ["application/vnd.example+xml", "page"],
    ["image/vnd.example+xml", "page"],
    ["video/vnd.example+xml", "page"],
    [undefined, "unknown"],
    ["", "unknown"],
    ["pdf", "unknown"],
    ["text/ html", "unknown"],
    // Two Content-Type headers reach fetch joined by a comma; the browser would open the file as the last one.
    ["application/pdf, text/html", "unknown"],
    ["application/pdf;charset=utf-8, text/html", "unknown"],
    // Types the browser replaces with a type it sniffs from the bytes.
    ["*/*", "unknown"],
    ["application/*", "unknown"],
    ["unknown/unknown", "unknown"],
    ["application/unknown", "unknown"],
  ])("is %s -> %s", async (type, answer) => {
    answers(typed(type));
    expect(await answerFor(FILE)).toBe(answer);
  });

  it("is unknown for a failed request, an error status or a redirect", async () => {
    answers(new Error("refused"));
    expect(await answerFor(`${FILE}?a`)).toBe("unknown");
    answers(typed("application/pdf", { status: 404 }));
    expect(await answerFor(`${FILE}?b`)).toBe("unknown");
    const redirected = typed("application/pdf");
    Object.defineProperty(redirected, "redirected", { value: true });
    answers(redirected);
    expect(await answerFor(`${FILE}?c`)).toBe("unknown");
  });

  it("belongs to the whole address: a query is another address, a fragment is not", async () => {
    answers(typed("application/pdf"));
    expect(await answerFor(FILE)).toBe("file");
    expect(check.fileTypeAnswer(`${FILE}#x`)).toBe("file");
    expect(check.fileTypeAnswer(`${FILE}?filename=terms.html`)).toBeUndefined();
    answers(typed("text/html"));
    expect(await answerFor(`${FILE}?filename=terms.html`)).toBe("page");
    expect(check.fileTypeAnswer(FILE)).toBe("file");
  });
});
