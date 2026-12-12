import { courtChainIds } from "../core/index.ts";
import { captureEmailConfirmation } from "../routing/index.ts";
import { retireServiceWorkers } from "./serviceWorkers.ts";
import type { Theme } from "./theme.ts";

/** What the wallet needs of the theme store: the theme, and each change of it. */
interface ThemeSource {
  get(): Theme;
  subscribe(listener: () => void): () => void;
}

/** What the document creates once boot's guards passed, and how it renders them. */
interface BootFactories<T extends ThemeSource, W extends { setThemeMode(mode: Theme): void }, S, Q> {
  readonly initSentry: () => void;
  readonly browserStorage: () => Storage | undefined;
  readonly createTheme: (storage: Storage | undefined) => T;
  /** The wallet, its AppKit window in the theme the page opened in. */
  readonly createWallet: (origin: string, themeMode: Theme) => W;
  /** Core's sessions for the document, over the wallet and the boot's storage. */
  readonly createServices: (wallet: W, storage: Storage | undefined) => S;
  readonly createQueryClient: () => Q;
  readonly render: (
    root: HTMLElement,
    app: {
      readonly theme: T;
      readonly wallet: W;
      readonly storage: Storage | undefined;
      readonly services: S;
      readonly queryClient: Q;
    },
  ) => void;
}

/** True when the page is inside a frame, or when the browser will not say. */
function isFramed(win: Window): boolean {
  try {
    return win.top !== win.self;
  } catch {
    return true;
  }
}

/**
 * A first path segment written percent-encoded (`/%31%30%30/courts`) that decodes to a court chain is rewritten to its
 * plain form, with the rest of the path, the query and the fragment as `location` gives them (an empty `?` or `#` is
 * dropped), so the chain segment the app swaps is the one the router reads. A segment that does not decode is left to
 * the router.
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
 * The document's boot, in steps: (1) the framed guard, (2) the email confirmation capture, (3) the chain segment
 * rewrite, (4) Sentry, (5) the retirement of Court's old service workers, then the boot's storage object, (6) the theme
 * store over it, (7) the wallet, (8) core's sessions over the wallet and the storage, then the QueryClient and the
 * render, once each. A framed page shows only a link that opens
 * Court in a new tab; a confirmation link that cannot be taken out of the address bar shows a plain message. Either
 * stops the boot before Sentry, the wallet, any request or React starts. Steps 3 to 6 each fail alone: the app starts
 * without what failed.
 */
export function boot<T extends ThemeSource, W extends { setThemeMode(mode: Theme): void }, S, Q>(
  win: Window,
  factories: BootFactories<T, W, S, Q>,
): void {
  const root = win.document.getElementById("root");
  if (root === null) throw new Error("#root is missing from index.html");

  if (isFramed(win)) {
    const link = win.document.createElement("a");
    link.href = "/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Open Kleros Court";
    root.replaceChildren(link);
    return;
  }

  try {
    captureEmailConfirmation(win);
  } catch {
    const message = win.document.createElement("p");
    message.textContent = "Kleros Court could not open this link. Open Kleros Court from its home page.";
    root.replaceChildren(message);
    return;
  }

  try {
    plainChainSegment(win);
  } catch {
    // The URL stays as it is; the router reads it as written.
  }

  try {
    factories.initSentry();
  } catch {
    // The app runs without error reports.
  }

  retireServiceWorkers(win);

  const storage = factories.browserStorage();
  let theme: T;
  try {
    theme = factories.createTheme(storage);
  } catch {
    // The theme then holds for this page only.
    theme = factories.createTheme(undefined);
  }
  const wallet = factories.createWallet(win.location.origin, theme.get());
  theme.subscribe(() => {
    wallet.setThemeMode(theme.get());
  });
  const services = factories.createServices(wallet, storage);
  const queryClient = factories.createQueryClient();
  factories.render(root, { theme, wallet, storage, services, queryClient });
}
