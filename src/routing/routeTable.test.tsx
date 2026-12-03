import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceholderRoutes } from "../test/routing/placeholderRoutes.tsx";
import { renderRouting, testStorage, urlOf } from "../test/routing/renderRouting.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createTestWallet } from "../test/wallet/testWallet.ts";
import { createAppRoutes, type CasePageProps, type PageProps } from "./index.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Renders the app's routes at `path` with no wallet, after the router settles. */
async function at(path: string, storage?: Storage) {
  const view = renderRouting(PlaceholderRoutes, { config: createTestWallet().config, entries: [path], storage });
  await screen.findByRole("main");
  return view;
}

const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const mainText = () => screen.getByRole("main").textContent;

describe("the route table", () => {
  for (const [path, name, chain] of [
    ["/1", "Home", "Ethereum Mainnet"],
    ["/1/", "Home", "Ethereum Mainnet"],
    ["/100/courts", "Courts", "Gnosis Chain"],
    ["/100/courts/", "Courts", "Gnosis Chain"],
    ["/1/COURTS", "Courts", "Ethereum Mainnet"],
    ["/10200/cases", "My Cases", "Gnosis Testnet Chiado"],
    ["/11155111/tokens", "Buy PNK", "Ethereum Testnet Sepolia"],
    ["/1/convert-pnk", "Convert PNK", "Ethereum Mainnet"],
    ["/1/cases/12", "Case 12", "Ethereum Mainnet"],
    ["/1/cases/%31%32", "Case 12", "Ethereum Mainnet"],
    ["/1/cases/0", "Case 0", "Ethereum Mainnet"],
  ] as const) {
    it(`${path} shows ${name} on ${chain}, the URL as it is`, async () => {
      const view = await at(path);
      expect(heading()).toBe(name);
      expect(mainText()).toContain(chain);
      expect(urlOf(view.current())).toBe(path);
      expect(view.seen).toHaveLength(1);
    });
  }

  for (const path of [
    "/1/nope",
    "/100/courts/extra",
    "/1/courts%E0",
    "/1/cases/5/votes",
    "/1/courts%0A",
    "/1/x%E2%80%A8",
    "/100/cases/5/%0A",
  ]) {
    it(`${path} shows the 404 with the page's chain`, async () => {
      const view = await at(path);
      expect(heading()).toBe("Page not found");
      expect(mainText()).toContain(path.startsWith("/100") ? "Gnosis Chain" : "Ethereum Mainnet");
      expect(urlOf(view.current())).toBe(path);
    });
  }

  for (const path of [
    "/1/cases/0156",
    "/1/cases/0X1",
    "/1/cases/0x1",
    "/1/cases/1e3",
    "/1/cases/%E0",
    `/1/cases/${"9".repeat(79)}`,
  ]) {
    it(`${path} shows the case-not-found state, never the segment`, async () => {
      const view = await at(path);
      expect(heading()).toBe("Case not found");
      expect(mainText()).toContain("Ethereum Mainnet");
      const segment = path.split("/")[3] ?? "";
      expect(mainText()).not.toContain(segment);
      expect(urlOf(view.current())).toBe(path);
    });
  }

  for (const path of [
    "//foo",
    "//foo%0A",
    "/01/courts",
    "/1.0/courts",
    "/137/courts",
    "/%E0%A4%A/courts",
    "//evil/x",
    "/\\evil/x",
    "/%2F%2Fevil",
  ]) {
    it(`${path} shows the 404 in place, a path of this site, on the chain it is shown on`, async () => {
      const view = await at(path);
      expect(heading()).toBe("Page not found");
      expect(mainText()).toBe("Page not foundEthereum Mainnet");
      expect(urlOf(view.current())).toBe(path);
      expect(view.seen).toHaveLength(1);
    });
  }

  it("a chain label never comes from an unprefixed 404's segment", async () => {
    await at("/137/courts");
    expect(mainText()).toBe("Page not foundEthereum Mainnet");
  });
});

describe("a case route", () => {
  function recordingRoutes() {
    const mounted: bigint[] = [];
    function Case({ caseId }: CasePageProps) {
      mounted.push(caseId);
      return (
        <main>
          <h1>Recorded case</h1>
        </main>
      );
    }
    const Plain = ({ chainLabel }: PageProps) => (
      <main>
        <h1>Page</h1>
        <p>{chainLabel}</p>
      </main>
    );
    const Routes = createAppRoutes({
      Home: Plain,
      EmailConfirmation: Plain,
      Courts: Plain,
      JoinCourt: Plain,
      Cases: Plain,
      Case,
      Tokens: Plain,
      ConvertPnk: Plain,
    });
    return { Routes, mounted };
  }

  for (const path of ["/1/cases/12", "/1/cases/%31%32"]) {
    it(`mounts the case page for ${path}, with the parsed number`, async () => {
      const { Routes, mounted } = recordingRoutes();
      renderRouting(Routes, { config: createTestWallet().config, entries: [path] });
      await screen.findByRole("heading", { name: "Recorded case" });
      expect(new Set(mounted)).toEqual(new Set([12n]));
    });
  }

  for (const path of ["/1/cases/0156", "/1/cases/%E0", "/cases/0156"]) {
    it(`never mounts the case page for ${path}`, async () => {
      const { Routes, mounted } = recordingRoutes();
      renderRouting(Routes, { config: createTestWallet().config, entries: [path] });
      await screen.findByRole("heading", { name: "Case not found" });
      expect(mounted).toEqual([]);
    });
  }
});

describe("an unprefixed URL", () => {
  for (const [path, expected] of [
    ["/", "/1/"],
    ["/courts", "/1/courts"],
    ["/COURTS", "/1/COURTS"],
    ["/cases/5", "/1/cases/5"],
    ["/tokens", "/1/tokens"],
    ["/courts?requiredChainId=100", "/100/courts"],
    ["/courts?requiredChainId=100abc", "/100/courts"],
    ["/courts?requiredChainId=137", "/1/courts"],
    ["/courts?x=%41&requiredChainId=100&y=2", "/100/courts?x=A&y=2"],
    ["/courts?x=%41#h", "/1/courts?x=%41#h"],
    ["/#/x", "/1/#/x"],
  ] as const) {
    it(`${path} is replaced by ${expected}, with no wallet and nothing stored`, async () => {
      const view = await at(path);
      expect(urlOf(view.current())).toBe(expected);
      expect(view.current().action).toBe("REPLACE");
      expect(view.seen.map(urlOf)).toEqual([path, expected]);
    });
  }

  it("takes the chain stored by an earlier visit without a wallet", async () => {
    const view = await at("/courts", testStorage({ "@@kleros/court/fallback-chain-id": "100" }));
    expect(urlOf(view.current())).toBe("/100/courts");
  });

  for (const [name, storage] of [
    ["storage that throws", testStorage({}, true)],
    ["no storage", undefined],
    ["a stored value that is no court chain", testStorage({ "@@kleros/court/fallback-chain-id": "137" })],
  ] as const) {
    it(`with ${name}, goes to Ethereum`, async () => {
      const view = await at("/courts", storage);
      expect(urlOf(view.current())).toBe("/1/courts");
    });
  }

  it("/cases/0156 shows the case-not-found state in place, with no redirect", async () => {
    const view = await at("/cases/0156");
    expect(heading()).toBe("Case not found");
    expect(view.seen.map(urlOf)).toEqual(["/cases/0156"]);
  });
});

describe("the legacy parameter on a page with a chain", () => {
  it("is dropped, the path's chain kept", async () => {
    const view = await at("/1/courts?requiredChainId=100");
    expect(view.seen.map(urlOf)).toEqual(["/1/courts?requiredChainId=100", "/1/courts"]);
    expect(view.current().action).toBe("REPLACE");
    expect(heading()).toBe("Courts");
  });

  it("stays on a 404", async () => {
    const view = await at("/100/foo?requiredChainId=foo");
    expect(view.seen.map(urlOf)).toEqual(["/100/foo?requiredChainId=foo"]);
  });
});
