/**
 * The answer a Kleros file server gives for one exact address, when asked for its type (a HEAD request):
 * - `page`: HTML, an XSLT style sheet or an XML type, which browsers can open as a page that runs script, so the leaving
 *   warning comes first;
 * - `file`: any other type; it opens directly (a PDF, a picture, video, text, an archive, an office file);
 * - `unknown`: the check failed, was redirected or answered with an error status, or its type is missing, unreadable,
 *   more than one, or one the browser replaces with its own guess.
 */
export type FileTypeAnswer = "file" | "page" | "unknown";

/** HTML, XSLT and the XML types of MIME Sniffing besides those ending in +xml. */
const PAGE_TYPES: ReadonlySet<string> = new Set(["text/html", "text/xsl", "text/xml", "application/xml"]);

/** Whether `essence` is a page type: a listed type or any type ending in +xml (SVG and XHTML among them). */
function isPageType(essence: string): boolean {
  return PAGE_TYPES.has(essence) || essence.endsWith("+xml");
}

/** A media type's essence (type/subtype, RFC 9110 token characters), lower case. */
const MEDIA_TYPE = /^[!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+$/;

/** Types the browser does not take as given: it sniffs a type from the bytes (MIME Sniffing 7.1), a page included. */
const SNIFFED_TYPES: ReadonlySet<string> = new Set(["unknown/unknown", "application/unknown"]);

function answerOf(response: Response): FileTypeAnswer {
  if (response.redirected || !response.ok) return "unknown";
  const value = response.headers.get("content-type") ?? "";
  // Several Content-Type headers reach fetch joined by commas, and the browser opens the file by the last valid one:
  // only one type is read.
  if (value.includes(",")) return "unknown";
  const essence = value.split(";")[0]?.trim().toLowerCase() ?? "";
  // A wildcard names no type, so the browser sniffs one.
  if (!MEDIA_TYPE.test(essence) || essence.includes("*") || SNIFFED_TYPES.has(essence)) return "unknown";
  return isPageType(essence) ? "page" : "file";
}

/** The address a type answer belongs to: the whole parsed address, scheme, host, port, path and query; not the fragment. */
function checkedAddress(href: string): string {
  const url = new URL(href);
  url.hash = "";
  return url.href;
}

/** The checks of the document, by checked address, and the answers that arrived. */
const checks = new Map<string, Promise<FileTypeAnswer>>();
const answers = new Map<string, FileTypeAnswer>();

/**
 * Asks the file server for the type of `href` once per document, and gives the answer when it arrives. The answer is
 * kept under the address it was asked for, a failed check included, so a link drawn again asks nothing more and an
 * answer never lands on another address. The request carries no cookie and no referrer.
 */
export function checkFileType(href: string): Promise<FileTypeAnswer> {
  const address = checkedAddress(href);
  const asked = checks.get(address);
  if (asked !== undefined) return asked;
  const check = fetch(address, { method: "HEAD", credentials: "omit", referrerPolicy: "no-referrer" })
    .then(answerOf, (): FileTypeAnswer => "unknown")
    .then((answer) => {
      answers.set(address, answer);
      return answer;
    });
  checks.set(address, check);
  return check;
}

/** The kept answer for `href`'s checked address; undefined while it is out or before it was asked. */
export function fileTypeAnswer(href: string): FileTypeAnswer | undefined {
  return answers.get(checkedAddress(href));
}
