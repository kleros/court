import { courtChainIds } from "../core/index.ts";
import { captureEmailConfirmation } from "../routing/index.ts";

/** What the document creates once boot's guards passed, and how it renders them. */
interface BootFactories<W, Q> {
  readonly browserStorage: () => Storage | undefined;
  readonly createWallet: (origin: string) => W;
  readonly createQueryClient: () => Q;
  readonly render: (
    root: HTMLElement,
    app: { readonly wallet: W; readonly storage: Storage | undefined; readonly queryClient: Q },
  ) => void;
}

/** Replaces the root's content with plain elements, without React. */
function showPlain(root: HTMLElement, element: HTMLElement): void {
  root.replaceChildren(element);
}

/** Step 1. True when the page is inside a frame, or when the browser will not say. */
function isFramed(win: Window): boolean {
  try {
    return win.top !== win.self;
  } catch {
    return true;
  }
}

/**
 * Step 3. A first path segment written percent-encoded (`/%31%30%30/courts`) that decodes to a court chain is rewritten
 * to its plain form, the rest of the URL byte for byte, so the chain segment the app swaps is the one the router reads.
 * A segment that does not decode is left to the router.
 */
function plainChainSegment(win: Window): void {
  const { pathname, search, hash, origin } = win.location;
  const segment = pathname.split("/")[1] ?? "";
  if (!segment.includes("%")) return;
  const decoded = decodeURI(segment);
  if (!courtChainIds.map(String).includes(decoded)) return;
  const rest = pathname.slice(segment.length + 1);
  win.history.replaceState(win.history.state, "", `${origin}/${decoded}${rest}${search}${hash}`);
}

/**
 * The document's boot: the framed guard, the email confirmation capture and the chain segment rewrite, each in its own
 * try/catch, then storage, the wallet, the QueryClient and the render, once each. A framed page shows only a link that
 * opens Court in a new tab; a confirmation link that cannot be taken out of the address bar shows a plain message.
 * Either stops the boot before the wallet, any request or React starts.
 */
export function boot<W, Q>(win: Window, factories: BootFactories<W, Q>): void {
  const root = win.document.getElementById("root");
  if (root === null) throw new Error("#root is missing from index.html");

  if (isFramed(win)) {
    const link = win.document.createElement("a");
    link.href = "/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Open Kleros Court";
    showPlain(root, link);
    return;
  }

  try {
    captureEmailConfirmation(win);
  } catch {
    const message = win.document.createElement("p");
    message.textContent = "Kleros Court could not open this link. Open Kleros Court from its home page.";
    showPlain(root, message);
    return;
  }

  try {
    plainChainSegment(win);
  } catch {
    // The URL stays as it is; the router reads it as written.
  }

  const storage = factories.browserStorage();
  const wallet = factories.createWallet(win.location.origin);
  const queryClient = factories.createQueryClient();
  factories.render(root, { wallet, storage, queryClient });
}
