import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../data/index.ts";
import { createAppRoutes, type PageProps } from "../routing/index.ts";
import { Button } from "../ui/index.ts";
import { renderRouting, settle } from "../test/routing/renderRouting.tsx";
import { chainPlate } from "../test/shell/chainPlate.ts";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";

const failing = vi.hoisted(() => ({
  part: undefined as "theme" | "footer" | "notice" | "toasts" | "account" | "mail" | undefined,
}));
const reports = vi.hoisted(() => ({ render: vi.fn() }));

/** A frame part that throws while `failing.part` names it, as a part with a bug would. */
const failWhen = vi.hoisted(
  () =>
    <P extends object>(part: NonNullable<typeof failing.part>, Real: (props: P) => React.ReactNode) =>
    (props: P) => {
      if (failing.part === part) throw new Error("SENTINEL-render-failure");
      return Real(props);
    },
);

vi.mock("./ThemeButton.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof import("./ThemeButton.tsx")>();
  return { ...real, ThemeButton: failWhen("theme", real.ThemeButton) };
});

vi.mock("./SiteFooter.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof import("./SiteFooter.tsx")>();
  return { ...real, SiteFooter: failWhen("footer", real.SiteFooter) };
});

vi.mock("../ui/index.ts", async (importOriginal) => {
  const ui = await importOriginal<typeof import("../ui/index.ts")>();
  return { ...ui, LiveNotice: failWhen("notice", ui.LiveNotice) };
});

vi.mock("./ToastStack.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof import("./ToastStack.tsx")>();
  return { ...real, ToastStack: failWhen("toasts", real.ToastStack) };
});

vi.mock("./AccountPanel.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof import("./AccountPanel.tsx")>();
  return { ...real, AccountPanel: failWhen("account", real.AccountPanel) };
});

// The notification settings popover's content reads the account's sign-in first.
vi.mock("../data/index.ts", async (importOriginal) => {
  const data = await importOriginal<typeof import("../data/index.ts")>();
  return {
    ...data,
    useAtlasSignInState: (account: string) => {
      if (failing.part === "mail") throw new Error("SENTINEL-render-failure");
      return data.useAtlasSignInState(account);
    },
  };
});

vi.mock("./sentry.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sentry.ts")>()),
  reportRenderError: reports.render,
}));

beforeEach(() => {
  stubOfflineFetch();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  failing.part = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reports.render.mockReset();
});

let presses = 0;
function CourtsWithAButton({ chainLabel }: PageProps) {
  return (
    <main>
      <h1>Courts</h1>
      <p>{chainLabel}</p>
      <Button text="Stake" onPress={() => (presses += 1)} />
    </main>
  );
}
const PlainPage = ({ chainLabel }: PageProps) => <main>{chainLabel}</main>;
const Routes = createAppRoutes({
  Home: PlainPage,
  EmailConfirmation: PlainPage,
  Courts: CourtsWithAButton,
  JoinCourt: PlainPage,
  Cases: PlainPage,
  Case: PlainPage,
  Tokens: PlainPage,
  ConvertPnk: PlainPage,
});

async function open(canConnect = true, connected = false) {
  const wallet = connected ? await createConnectedTestWallet() : createTestWallet();
  renderRouting(framedRoutes(createQueryClient(), Routes), {
    config: wallet.config,
    entries: ["/1/courts"],
    wallet: { canConnect },
  });
  await settle();
}

/** The fallback that says `text`; the toast stack's alert region is always there too, empty. */
const fallbackSaying = (text: string) =>
  screen.getAllByRole("alert").find((alert) => alert.textContent?.includes(text));

function expectPageWorks() {
  presses = 0;
  fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Stake" }));
  expect(presses).toBe(1);
}

describe("a frame part that fails while rendering", () => {
  it("in the header shows the header's fallback, reports once and leaves the page working", async () => {
    failing.part = "theme";
    await open();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(fallbackSaying("The header could not be shown.")).toBeDefined();
    expect(document.body.textContent).not.toContain("SENTINEL-render-failure");
    expect(reports.render).toHaveBeenCalledTimes(1);
    expect(Object.keys(reports.render.mock.calls[0]?.[1] as object)).toContain("componentStack");
    expectPageWorks();
    expect(screen.getByRole("contentinfo").textContent).toBe("Kleros Court");
  });

  it("in the footer leaves the header and the page working", async () => {
    failing.part = "footer";
    await open();
    expect(screen.queryByRole("contentinfo")).toBeNull();
    expect(fallbackSaying("The footer could not be shown.")).toBeDefined();
    expect(chainPlate()).toBeTruthy();
    expectPageWorks();
  });

  it("in the banner region leaves the header controls and the page working", async () => {
    failing.part = "notice";
    // Without a project id the banner region holds Connect's notice.
    await open(false);
    expect(fallbackSaying("A notice could not be shown.")).toBeDefined();
    expect(chainPlate()).toBeTruthy();
    expectPageWorks();
  });

  it("in the toast stack shows its fallback, reports once and leaves the header and the page working", async () => {
    failing.part = "toasts";
    await open();
    expect(fallbackSaying("A message could not be shown.")).toBeDefined();
    expect(reports.render).toHaveBeenCalledTimes(1);
    expect(Object.keys(reports.render.mock.calls[0]?.[1] as object)).toContain("componentStack");
    expect(chainPlate()).toBeTruthy();
    expectPageWorks();
  });

  it("in the account popover shows its fallback there, reports once and leaves the header and the page working", async () => {
    failing.part = "account";
    await open(true, true);
    const user = userEvent.setup();
    const accountPlate = () =>
      within(screen.getByRole("banner", { hidden: true })).getByRole("button", { name: /^Account /, hidden: true });
    await user.click(accountPlate());
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Account" });
    expect(within(dialog).getByRole("alert").textContent).toContain("The account could not be shown.");
    expect(reports.render).toHaveBeenCalledTimes(1);
    expect(Object.keys(reports.render.mock.calls[0]?.[1] as object)).toContain("componentStack");
    await user.keyboard("{Escape}");
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(accountPlate()).toBeTruthy();
    expect(chainPlate()).toBeTruthy();
    expectPageWorks();
  });

  it("in the notification settings popover shows its fallback there, reports once and leaves the header and the page working", async () => {
    failing.part = "mail";
    await open(true, true);
    const user = userEvent.setup();
    const trigger = () =>
      within(screen.getByRole("banner", { hidden: true })).getByRole("button", {
        name: "Notification settings",
        hidden: true,
      });
    await user.click(trigger());
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Notification Settings" });
    expect(within(dialog).getByRole("alert").textContent).toContain("Notification settings could not be shown.");
    expect(reports.render).toHaveBeenCalledTimes(1);
    expect(Object.keys(reports.render.mock.calls[0]?.[1] as object)).toContain("componentStack");
    await user.keyboard("{Escape}");
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger()).toBeTruthy();
    expect(chainPlate()).toBeTruthy();
    expectPageWorks();
  });

  it("comes back on Retry once the part renders again", async () => {
    failing.part = "footer";
    await open();
    failing.part = undefined;
    await act(async () => {
      fireEvent.click(
        within(fallbackSaying("The footer could not be shown.") as HTMLElement).getByRole("button", { name: "Retry" }),
      );
    });
    expect(screen.getByRole("contentinfo").textContent).toBe("Kleros Court");
  });
});
