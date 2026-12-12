import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markingConnectPresses } from "../wallet/index.ts";
import { renderRouting, settle, urlOf } from "../test/routing/renderRouting.tsx";
import { chainPlate } from "../test/shell/chainPlate.ts";
import { framedRoutes } from "../test/shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createTestWallet, TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { Button } from "../ui/index.ts";
import { matchPath } from "./routes.ts";
import { selectedMenuItem } from "./menuItem.ts";
import { createAppRoutes, useSubject, type AppRoutingProps, type JoinCourtPageProps, type PageProps } from "./index.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Whose data the page would read. */
function SubjectLine() {
  const { chainId, account } = useSubject();
  return <p data-testid="subject">{`${String(chainId)} ${account ?? "none"}`}</p>;
}

function Subjected({ name }: { readonly name: string }) {
  return (
    <main>
      <h1>{name}</h1>
      <SubjectLine />
    </main>
  );
}

function Plain({ chainLabel }: PageProps) {
  return (
    <main>
      <h1>Page</h1>
      <p>{chainLabel}</p>
    </main>
  );
}

function Join({ chainLabel, courtId, selectCourt }: JoinCourtPageProps) {
  return (
    <main>
      <h1>Join a Court</h1>
      <p>{chainLabel}</p>
      <p data-testid="court">{courtId.toString()}</p>
      <SubjectLine />
      <Button text="Select Token Listing" onPress={() => selectCourt(3n)} />
    </main>
  );
}

const Routes = createAppRoutes({
  Home: Plain,
  EmailConfirmation: Plain,
  Courts: () => <Subjected name="Courts" />,
  JoinCourt: Join,
  Cases: Plain,
  Case: Plain,
  Tokens: Plain,
  ConvertPnk: Plain,
});

const court = () => screen.getByTestId("court").textContent;
const subject = () => screen.getByTestId("subject").textContent;

async function openAt(path: string, Routing: typeof Routes = Routes) {
  const view = renderRouting(Routing, { config: createTestWallet().config, entries: [path] });
  await settle();
  return view;
}

async function connectedAt(
  path: string,
  chainId: number,
  Routing: (props: AppRoutingProps) => React.ReactNode = Routes,
) {
  const wallet = await createConnectedTestWallet({ chainId });
  const view = renderRouting(Routing, { config: wallet.config, entries: [path] });
  await settle();
  return { wallet, view };
}

describe("the Join a Court route", () => {
  it("is a Courts page under its chain, which selects Courts in the menu", async () => {
    expect(matchPath("/1/courts/join")).toEqual({ kind: "courts", pageChain: 1 });
    expect(selectedMenuItem("/1/courts/join")).toBe("courts");
    const view = await openAt("/1/courts/join");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Join a Court");
    expect(screen.getByRole("main").textContent).toContain("Ethereum Mainnet");
    expect(court()).toBe("0");
    expect(urlOf(view.current())).toBe("/1/courts/join");
  });

  it("opens on the court the address names", async () => {
    await openAt("/1/courts/join?court=23");
    expect(court()).toBe("23");
  });

  for (const value of ["023", "-1", "1e3", "1".repeat(30), "abc", "", "0x1", " 1"]) {
    it(`opens on the General Court for court=${JSON.stringify(value)}, the address as it is`, async () => {
      const path = `/1/courts/join?court=${encodeURIComponent(value)}`;
      const view = await openAt(path);
      expect(court()).toBe("0");
      expect(view.seen.map(urlOf)).toEqual([path]);
    });
  }

  it("takes the largest court id a contract holds, 2^96 - 1, and no larger", async () => {
    await openAt(`/1/courts/join?court=${(2n ** 96n - 1n).toString()}`);
    expect(court()).toBe((2n ** 96n - 1n).toString());
  });

  for (const path of ["/1/courts/joinx", "/1/courts/join/x"])
    it(`${path} is a 404`, async () => {
      await openAt(path);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Page not found");
    });

  it("puts a picked court in the address by a replace, so the visit keeps one history entry", async () => {
    const view = await openAt("/1/courts/join");
    fireEvent.click(screen.getByRole("button", { name: "Select Token Listing" }));
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/1/courts/join", search: "?court=3", action: "REPLACE" });
    expect(view.seen).toHaveLength(2);
    expect(court()).toBe("3");
  });

  for (const [from, search] of [
    ["/1/courts/join?ref=mail#rules", "?ref=mail&court=3"],
    ["/1/courts/join?court=5&ref=mail#rules", "?court=3&ref=mail"],
  ] as const)
    it(`replaces only the court in ${from}, keeping the other parameters and the fragment`, async () => {
      const view = await openAt(from);
      fireEvent.click(screen.getByRole("button", { name: "Select Token Listing" }));
      await settle();
      expect(view.current()).toMatchObject({ pathname: "/1/courts/join", search, hash: "#rules", action: "REPLACE" });
    });

  it("keeps the court of an address without a chain on its redirect, an arrival", async () => {
    const view = await openAt("/courts/join?court=5");
    expect(view.seen.map(urlOf)).toEqual(["/courts/join?court=5", "/1/courts/join?court=5"]);
    expect(court()).toBe("5");
  });
});

describe("a move to another chain opens Join a Court on that chain's General Court", () => {
  it("when the page follows the wallet to its chain", async () => {
    const { wallet, view } = await connectedAt("/1/courts/join?court=23&x=1#top", 1);
    act(() => {
      wallet.changeChain(100);
    });
    await settle();
    expect(view.current()).toMatchObject({
      pathname: "/100/courts/join",
      search: "?x=1",
      hash: "#top",
      action: "REPLACE",
    });
    expect(court()).toBe("0");
  });

  it("when the switch dialog is closed", async () => {
    const { view } = await connectedAt("/1/courts/join?court=23", 100);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(urlOf(view.current())).toBe("/100/courts/join");
  });

  it("when the chain menu is pressed without a wallet", async () => {
    const view = renderRouting(framedRoutes(undefined, Routes), {
      config: createTestWallet().config,
      entries: ["/1/courts/join?court=23"],
    });
    await settle();
    const user = userEvent.setup();
    await user.click(chainPlate());
    await user.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Gnosis Chain" }));
    await settle();
    expect(urlOf(view.current())).toBe("/100/courts/join");
  });

  it("when a Connect press brings a wallet on another court chain", async () => {
    const wallet = createTestWallet({ chainId: 100 });
    const connect = markingConnectPresses(wallet.config, {
      hasEmbeddedWallet: () => Promise.resolve(false),
      async open() {
        await wallet.connect();
        return { ok: true };
      },
    });
    const view = renderRouting(Routes, {
      config: wallet.config,
      entries: ["/1/courts/join?court=5"],
      wallet: { connect },
    });
    await settle();
    await act(async () => {
      await connect.open(1);
    });
    await settle();
    expect(view.current()).toMatchObject({ pathname: "/100/courts/join", search: "", action: "REPLACE" });
  });

  it("when Back returns to an address without a chain whose legacy parameter names another chain", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    const view = renderRouting(Routes, {
      config: wallet.config,
      entries: ["/courts/join?court=5&requiredChainId=1", "/100/cases"],
    });
    await settle();
    await act(async () => {
      await view.navigate()(-1);
    });
    await settle();
    expect(view.seen.slice(1).map((location) => [location.action, urlOf(location)])).toEqual([
      ["POP", "/courts/join?court=5&requiredChainId=1"],
      ["REPLACE", "/100/courts/join"],
    ]);
    expect(court()).toBe("0");
  });

  it("but keeps the court when the chain stays, as the legacy parameter's removal", async () => {
    const view = await openAt("/1/courts/join?court=5&requiredChainId=1");
    expect(urlOf(view.current())).toBe("/1/courts/join?court=5");
  });
});

describe("useSubject", () => {
  it("names the page's chain and the account of a wallet on another court chain", async () => {
    await connectedAt("/1/courts", 100);
    expect(subject()).toBe(`1 ${TEST_ACCOUNT}`);
  });

  it("names no account without a wallet", async () => {
    await openAt("/100/courts");
    expect(subject()).toBe("100 none");
  });

  it("gives a page no subject while the wallet is on a chain the court does not read: the page is not shown", async () => {
    await connectedAt("/1/courts", 137);
    expect(screen.queryByTestId("subject")).toBeNull();
  });

  it("names the chain an address without one is shown on", async () => {
    await connectedAt("/courts", 100);
    expect(subject()).toBe(`100 ${TEST_ACCOUNT}`);
  });

  it("throws outside the routed pages", () => {
    function Outside() {
      useSubject();
      return null;
    }
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderRouting(() => <Outside />, { config: createTestWallet().config })).toThrow(
      "useSubject is for the pages AppRouting renders.",
    );
  });
});
