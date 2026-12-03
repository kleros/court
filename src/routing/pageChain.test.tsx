import { act, fireEvent, screen } from "@testing-library/react";
import { Link, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceholderRoutes } from "../test/routing/placeholderRoutes.tsx";
import { renderRouting, settle, testStorage, urlOf } from "../test/routing/renderRouting.tsx";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createReturningTestWallet, createTestWallet } from "../test/wallet/testWallet.ts";
import { paths, samePageOn, useFrameChains, type AppRoutingProps } from "./index.ts";

beforeEach(() => {
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The frame's chains for the current location, written where the test reads them; no routes, so the URL stays. */
function ChainsProbe({ storage }: AppRoutingProps) {
  const { pageChain, headerChain } = useFrameChains(storage);
  return <output aria-label="chains">{`page ${String(pageChain)} header ${String(headerChain)}`}</output>;
}

const chains = () => screen.getByRole("status", { name: "chains" }).textContent;

const FALLBACK_KEY = "@@kleros/court/fallback-chain-id";

describe("the chains the frame names", () => {
  for (const [url, expected] of [
    ["/1/x", "page 1 header 1"],
    ["/100/cases/5", "page 100 header 100"],
    ["/courts?requiredChainId=100", "page 100 header 100"],
    ["/137/courts", "page 1 header 1"],
    ["/courts", "page 1 header 1"],
  ] as const) {
    it(`${url} without a wallet: ${expected}`, async () => {
      renderRouting(ChainsProbe, { config: createTestWallet().config, entries: [url] });
      await settle();
      expect(chains()).toBe(expected);
    });
  }

  it("a URL without a chain, the chain stored and no wallet: the stored chain", async () => {
    const storage = testStorage({ [FALLBACK_KEY]: "100" });
    renderRouting(ChainsProbe, { config: createTestWallet().config, entries: ["/courts"], storage });
    await settle();
    expect(chains()).toBe("page 100 header 100");
  });

  it("a URL whose first segment is no court chain takes the unprefixed order: legacy, wallet, stored, Ethereum", async () => {
    const storage = testStorage({ [FALLBACK_KEY]: "10200" });
    renderRouting(ChainsProbe, { config: createTestWallet().config, entries: ["/137/courts"], storage });
    await settle();
    expect(chains()).toBe("page 10200 header 10200");
  });

  it("a URL whose first segment is no court chain: the legacy parameter over the wallet and the stored chain", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    const storage = testStorage({ [FALLBACK_KEY]: "10200" });
    renderRouting(ChainsProbe, { config: wallet.config, entries: ["/137/courts?requiredChainId=11155111"], storage });
    await settle();
    expect(chains()).toBe("page 11155111 header 100");
  });

  it("a URL whose first segment is no court chain: the wallet's chain over the stored one", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    const storage = testStorage({ [FALLBACK_KEY]: "10200" });
    renderRouting(ChainsProbe, { config: wallet.config, entries: ["/137/courts"], storage });
    await settle();
    expect(chains()).toBe("page 100 header 100");
  });

  it("a URL without a chain with the wallet on Gnosis: Gnosis for both", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    renderRouting(ChainsProbe, { config: wallet.config, entries: ["/courts"] });
    await settle();
    expect(chains()).toBe("page 100 header 100");
  });

  it("a 404 on Ethereum with the wallet on Gnosis: the page names Ethereum, the header Gnosis", async () => {
    const wallet = await createConnectedTestWallet({ chainId: 100 });
    renderRouting(ChainsProbe, { config: wallet.config, entries: ["/1/nope"] });
    await settle();
    expect(chains()).toBe("page 1 header 100");
  });

  for (const [kind, chainId] of [
    ["a network Court does not run on", 137],
    ["a network the wallet could not name", 0],
  ] as const) {
    it(`the wallet on ${kind}: the header names the page's chain`, async () => {
      const wallet = await createConnectedTestWallet({ chainId });
      renderRouting(ChainsProbe, { config: wallet.config, entries: ["/100/courts"] });
      await settle();
      expect(chains()).toBe("page 100 header 100");
    });
  }
});

describe("samePageOn", () => {
  /** Shows samePageOn(location, 100) for the current location. */
  function DestinationProbe() {
    const location = useLocation();
    return <output aria-label="destination">{JSON.stringify(samePageOn(location, 100))}</output>;
  }
  const destinationAt = async (entry: NonNullable<Parameters<typeof renderRouting>[1]["entries"]>) => {
    renderRouting(DestinationProbe, { config: createTestWallet().config, entries: entry });
    await settle();
    return JSON.parse(screen.getByRole("status", { name: "destination" }).textContent ?? "") as unknown;
  };

  it("swaps the chain segment, keeps the rest and the hash, drops the legacy parameter and carries the state", async () => {
    expect(
      await destinationAt([
        { pathname: "/1/courts", search: "?requiredChainId=1&x=1", hash: "#top", state: { emailConfirmation: "id-1" } },
      ]),
    ).toEqual({ to: { pathname: "/100/courts", search: "?x=1", hash: "#top" }, state: { emailConfirmation: "id-1" } });
  });

  it("on a case says which chain it came from, the number written from the parsed id", async () => {
    expect(await destinationAt(["/1/cases/5"])).toEqual({
      to: { pathname: "/100/cases/5", search: "", hash: "" },
      state: { followedFrom: 1 },
    });
  });

  it("keeps a case number that does not parse as written, and says nothing of where it came from", async () => {
    expect(await destinationAt(["/1/cases/0156"])).toEqual({
      to: { pathname: "/100/cases/0156", search: "", hash: "" },
      state: {},
    });
  });

  it("prepends the chain outside a chain, where the page stays a 404, and carries no state that is not a plain object", async () => {
    expect(await destinationAt([{ pathname: "/a/b", state: "not an object" }])).toEqual({
      to: { pathname: "/100/a/b", search: "", hash: "" },
      state: {},
    });
  });
});

describe("a header link on a document opened without a chain, pushed before the wallet's first answer", () => {
  /** The app's routes under a header whose links carry the header's chain. */
  function WithHeaderLinks(props: AppRoutingProps) {
    const { headerChain } = useFrameChains(props.storage);
    return (
      <>
        <nav>
          <Link to={paths.courts(headerChain)}>Courts</Link>
          <Link to={paths.case(headerChain, 5n)}>Case 5</Link>
        </nav>
        <PlaceholderRoutes {...props} />
      </>
    );
  }

  async function openAtRootThenPress(link: string) {
    const wallet = await createReturningTestWallet();
    const view = renderRouting(WithHeaderLinks, { config: wallet.config, entries: ["/"], reconnectOnMount: true });
    await settle();
    // The wallet has not answered: the link carries the chain the page is shown on.
    const pressed = screen.getByRole("link", { name: link });
    expect(pressed.getAttribute("href")).toMatch(/^\/1\//);
    act(() => {
      fireEvent.click(pressed);
    });
    await settle();
    act(() => {
      wallet.authorizeRemembered();
    });
    await settle();
    act(() => {
      wallet.endProbe();
    });
    await settle();
    return view;
  }

  it("to Courts follows the wallet's answer, Gnosis, by a replace", async () => {
    const view = await openAtRootThenPress("Courts");
    expect(view.current()).toMatchObject({ pathname: "/100/courts", action: "REPLACE" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("to a case asks to switch, never a silent follow", async () => {
    const view = await openAtRootThenPress("Case 5");
    expect(urlOf(view.current())).toBe("/1/cases/5");
    expect(screen.getByRole("dialog")).not.toBeNull();
  });
});
