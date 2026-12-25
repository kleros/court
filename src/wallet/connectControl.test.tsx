import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRoutes, useSubject, type PageProps } from "../routing/index.ts";
import { renderRouting, settle } from "../test/routing/renderRouting.tsx";
import { describeConnect } from "../test/shell/connectSuite.tsx";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createTestWallet } from "../test/wallet/testWallet.ts";
import { ConnectButton } from "../ui/index.ts";
import { useConnect, useWallet, type ConnectResult, type WalletConnect } from "./index.ts";

const reports = vi.hoisted(() => ({ embedded: vi.fn() }));

vi.mock("../shell/sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../shell/sentry.ts")>()),
  reportEmbeddedWallet: reports.embedded,
}));

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reports.embedded.mockReset();
});

/** A page's Connect Wallet, as a page draws it without a wallet: the document's Connect on the page's chain. */
function PageConnect() {
  const { chainId } = useSubject();
  const wallet = useWallet();
  const connect = useConnect();
  if (wallet.kind === "connected") return null;
  return <ConnectButton busy={connect.busy} isDisabled={connect.disabled} onPress={() => connect.press(chainId)} />;
}

function ConnectPage({ chainLabel }: PageProps) {
  return (
    <main>
      <h1>{chainLabel}</h1>
      <PageConnect />
    </main>
  );
}

const Routes = createAppRoutes({
  Home: ConnectPage,
  EmailConfirmation: ConnectPage,
  Courts: ConnectPage,
  JoinCourt: ConnectPage,
  Cases: ConnectPage,
  Case: ConnectPage,
  Tokens: ConnectPage,
  ConvertPnk: ConnectPage,
});

const inMain = () => within(screen.getByRole("main", { hidden: true }));
const pageControl = () => within(screen.getByRole("main")).getByRole("button", { name: /^Connect/ });
const headerControl = () => within(screen.getByRole("banner")).getByRole("button", { name: /^Connect/ });

describeConnect("Connect Wallet on a page", {
  control: pageControl,
  queryControl: () => inMain().queryByRole("button", { name: /^Connect/, hidden: true }),
  routes: () => framedRoutes(undefined, Routes),
  path: "/1/courts/join?court=5",
  movedTo: "/100/courts/join",
  drawnWhileWaiting: true,
  reportEmbedded: reports.embedded,
});

describe("the document's one Connect", () => {
  async function open(answer: () => Promise<ConnectResult>) {
    const wallet = createTestWallet({ chainId: 100 });
    const connect: WalletConnect = { open: vi.fn(answer), hasEmbeddedWallet: () => Promise.resolve(false) };
    renderRouting(framedRoutes(undefined, Routes), {
      config: wallet.config,
      entries: ["/1/courts"],
      wallet: { connect },
    });
    await settle();
    return connect;
  }

  it("shows a page's press as busy on the header's control too", async () => {
    let finish!: (result: ConnectResult) => void;
    await open(() => new Promise((resolve) => (finish = resolve)));
    await userEvent.setup().click(pageControl());
    expect(headerControl().getAttribute("aria-label")).toBe("Connecting");
    expect(pageControl().getAttribute("aria-label")).toBe("Connecting");
    finish({ ok: true });
    await settle();
    expect(headerControl().getAttribute("aria-label")).toBe("Connect Wallet");
  });

  for (const [control, name] of [
    [pageControl, "the page's"],
    [headerControl, "the header's"],
  ] as const)
    it(`shows one notice in the frame for a window that failed after a press on ${name} control`, async () => {
      await open(() => Promise.resolve({ ok: false, reason: "failed" }));
      await userEvent.setup().click(control());
      await settle();
      expect(
        screen.getAllByRole("alert").filter((alert) => alert.textContent?.includes("The wallet window did not open")),
      ).toHaveLength(1);
      expect(within(screen.getByRole("main")).queryByRole("alert")).toBeNull();
    });
});
