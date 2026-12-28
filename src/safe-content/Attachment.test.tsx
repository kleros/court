import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_IPFS_GATEWAY } from "../core/index.ts";
import { courtConfig } from "../env.ts";
import { onScreen } from "../test/case/caseEnv.ts";
import { TEST_KLEROS_ORIGINS } from "../test/creatorLinks.ts";
import { recordOpened } from "../test/safe-content/openedAddresses.ts";
import { LeavingDialog } from "../ui/LeavingDialog/LeavingDialog.tsx";
import { StrokeIcon } from "../ui/StrokeIcon/StrokeIcon.tsx";
import { Attachment, CreatorLink, type LeavingLinkProps } from "./index.ts";

vi.mock("../env.ts", async (importOriginal) =>
  (await import("../test/case/caseEnv.ts")).mockedEnv(await importOriginal<typeof import("../env.ts")>()),
);

const ORIGINS = { sites: TEST_KLEROS_ORIGINS.sites, fileServers: [DEFAULT_IPFS_GATEWAY] };
const PolicyLink = (props: LeavingLinkProps) => <CreatorLink {...props} origins={ORIGINS} Warning={LeavingDialog} />;

let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
let opened: ReturnType<typeof recordOpened>;

beforeEach(() => {
  fetch = vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error("no network")));
  vi.stubGlobal("fetch", fetch);
  opened = recordOpened();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let fileCount = 0;
/** The path of a file no other test asks about: the answer about a file's type is kept for the document. */
const freshPath = (name = "terms.pdf") => {
  fileCount += 1;
  return `/ipfs/b${"a".repeat(50 + fileCount)}/${name}`;
};

/** The document link, once the file server's answer about its type has arrived. */
async function show(uri: string, fileType?: string) {
  const view = render(
    <Attachment uri={uri} fileType={fileType} label="Primary Documents" LeavingLink={PolicyLink} Icon={StrokeIcon} />,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
}

const serverAnswers = (type: string) => {
  fetch.mockImplementation(() => Promise.resolve(new Response(null, { headers: { "content-type": type } })));
};
const link = () => screen.getByRole("link", { name: "Primary Documents" });
const icon = (container: HTMLElement) => container.querySelector("svg") as SVGSVGElement;

describe("a file of a case", () => {
  it("is one link over its label and its icon, which opens the file in a new tab with no referrer", async () => {
    serverAnswers("application/pdf");
    const path = freshPath();
    const { container } = await show(path);
    expect(link().getAttribute("href")).toBe(`${DEFAULT_IPFS_GATEWAY}${path}`);
    expect(link().getAttribute("target")).toBe("_blank");
    expect(link().getAttribute("rel")).toBe("noopener noreferrer");
    expect(container.childNodes).toHaveLength(1);
    expect(container.firstChild).toBe(link());
    expect(screen.getByText("Primary Documents").closest("a")).toBe(link());
    expect(icon(container).closest("a")).toBe(link());
  });

  it.each([
    ["a page", "text/html", /^This file opens as a web page\./],
    ["a file of unknown type", "", /^We could not check what kind of file this is\./],
  ])("warns before %s, on a press of its label and of its icon", async (_name, type, reason) => {
    serverAnswers(type);
    const path = freshPath();
    const { container } = await show(path);
    expect(link().hasAttribute("href")).toBe(false);
    for (const place of [screen.getByText("Primary Documents"), icon(container)]) {
      fireEvent.click(place);
      const dialog = screen.getByRole("dialog", { name: "You are leaving Kleros Court" });
      expect(within(dialog).getByText(reason)).toBeTruthy();
      expect(dialog.textContent).toContain(`${DEFAULT_IPFS_GATEWAY}${path}`);
      expect(opened).toEqual([]);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    }
  });

  it.each([
    ["terms.pdf", undefined, "pdf"],
    ["terms.PDF?download=1#page=2", undefined, "pdf"],
    ["photo.jpeg", undefined, "image"],
    ["notes.txt", undefined, "document"],
    ["call.mp4", undefined, "video"],
    ["bundle.zip", undefined, "link"],
    ["terms", undefined, "link"],
    ["constructor", "constructor", "link"],
    ["terms", "pdf", "pdf"],
    ["terms", ".PDF", "pdf"],
    ["terms.txt", "png", "image"],
    ["terms.pdf", "", "pdf"],
  ] as const)("shows for %s, said to be %s, the %s icon", async (name, fileType, expected) => {
    const { container } = await show(freshPath(name), fileType);
    const wanted = render(<StrokeIcon name={expected} />).container;
    expect(icon(container).innerHTML).toBe(icon(wanted).innerHTML);
  });
});

it("can show its icon alone: the label still names the link", async () => {
  serverAnswers("application/pdf");
  const { container } = render(
    <Attachment uri={freshPath()} label="Evidence file" labelHidden LeavingLink={PolicyLink} Icon={StrokeIcon} />,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.getByText("Evidence file").className).toBe("sr-only");
  expect(icon(container).closest("a")).toBe(screen.getByRole("link", { name: "Evidence file" }));
});

describe("a file address the court does not accept", () => {
  it.each([
    "javascript:alert(1)",
    "https://site.invalid/terms.pdf",
    `https://site.invalid${freshPath()}`,
    "/ipfs/short/terms.pdf",
    `${freshPath("")}../terms.pdf`,
    `${freshPath("")}%2e%2e/terms.pdf`,
  ])("%j is text that names it, with no link and no request", async (uri) => {
    await show(uri);
    expect(screen.queryByRole("link")).toBeNull();
    expect(document.body.textContent).toBe(`Primary DocumentsThis file link was not accepted: “${uri}”`);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is every one while the file server is not https", async () => {
    onScreen.config = { ...courtConfig, ipfsGateway: "http://gateway.invalid" };
    await show(freshPath());
    onScreen.config = undefined;
    expect(screen.queryByRole("link")).toBeNull();
    expect(document.body.textContent).toContain("This file link was not accepted");
  });

  it("shows the first 120 characters of a longer one, apart from the direction of the sentence", async () => {
    await show(`\u202E${"x".repeat(200)}`);
    expect(document.querySelector("bdi")?.textContent).toBe(`\u202E${"x".repeat(119)}…`);
  });
});
