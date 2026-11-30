import { describe, expect, it } from "vitest";
import type { CourtChainId } from "../core/index.ts";
import {
  chainDecision,
  type ChainDecision,
  type DecisionWallet,
  type Navigation,
  type RouteKind,
} from "./chainDecision.ts";

const ROUTE_KINDS: readonly RouteKind[] = [
  "home",
  "email-confirmation",
  "courts",
  "cases",
  "case",
  "invalid-case",
  "tokens",
  "convert",
  "not-found",
  "outside",
];
const NAVIGATIONS: readonly Navigation[] = ["arrival", "history-move", "wallet-change"];

const PAGE: CourtChainId = 1;
const OTHER: CourtChainId = 100;

const render: ChainDecision = { kind: "render" };
const gate: ChainDecision = { kind: "gate" };
const unsupported: ChainDecision = { kind: "unsupported" };
const toOther: ChainDecision = { kind: "replace", chainId: OTHER };

/**
 * A wallet on another court chain than the page's (on `outside`, the page has no chain): what each page does, by how
 * it was reached.
 */
const OTHER_COURT_CHAIN: Readonly<Record<RouteKind, Readonly<Record<Navigation, ChainDecision>>>> = {
  home: { arrival: gate, "history-move": toOther, "wallet-change": toOther },
  "email-confirmation": { arrival: render, "history-move": toOther, "wallet-change": toOther },
  courts: { arrival: gate, "history-move": toOther, "wallet-change": toOther },
  cases: { arrival: gate, "history-move": toOther, "wallet-change": toOther },
  case: { arrival: gate, "history-move": gate, "wallet-change": toOther },
  "invalid-case": { arrival: render, "history-move": render, "wallet-change": render },
  tokens: { arrival: toOther, "history-move": toOther, "wallet-change": toOther },
  convert: { arrival: toOther, "history-move": toOther, "wallet-change": toOther },
  "not-found": { arrival: render, "history-move": render, "wallet-change": toOther },
  outside: { arrival: render, "history-move": render, "wallet-change": toOther },
};

const pageChainOf = (route: RouteKind) => (route === "outside" ? undefined : PAGE);

describe("the chain decision, for every page, wallet and way of reaching the page", () => {
  for (const route of ROUTE_KINDS) {
    for (const navigation of NAVIGATIONS) {
      const decide = (wallet: DecisionWallet) =>
        chainDecision({ route, pageChain: pageChainOf(route), wallet, navigation });

      it(`${route}, ${navigation}, no wallet: renders the URL's chain`, () => {
        expect(decide({ kind: "none" })).toEqual(render);
      });

      it(`${route}, ${navigation}, a wallet being restored: renders the URL's chain`, () => {
        expect(decide({ kind: "restoring" })).toEqual(render);
      });

      it(`${route}, ${navigation}, a wallet on a chain Court does not run on: the unsupported-network screen`, () => {
        expect(decide({ kind: "connected", chainId: 137 })).toEqual(unsupported);
      });

      it(`${route}, ${navigation}, a wallet on an unknown network: the unsupported-network screen`, () => {
        expect(decide({ kind: "connected", chainId: undefined })).toEqual(unsupported);
      });

      if (route !== "outside") {
        it(`${route}, ${navigation}, a wallet on the page's chain: renders`, () => {
          expect(decide({ kind: "connected", chainId: PAGE })).toEqual(render);
        });
      }

      it(`${route}, ${navigation}, a wallet on another court chain: ${JSON.stringify(OTHER_COURT_CHAIN[route][navigation])}`, () => {
        expect(decide({ kind: "connected", chainId: OTHER })).toEqual(OTHER_COURT_CHAIN[route][navigation]);
      });
    }
  }
});

describe("the chain decision where two rules could apply", () => {
  const decide = (route: RouteKind, wallet: DecisionWallet, navigation: Navigation) =>
    chainDecision({ route, pageChain: pageChainOf(route), wallet, navigation });

  it("an unsupported wallet on Buy PNK shows the unsupported screen, not a follow", () => {
    expect(decide("tokens", { kind: "connected", chainId: 137 }, "arrival")).toEqual(unsupported);
  });

  it("an unsupported wallet after a chain change shows the unsupported screen, not a follow", () => {
    expect(decide("courts", { kind: "connected", chainId: 137 }, "wallet-change")).toEqual(unsupported);
  });

  it("Back or Forward with no wallet renders the URL's chain, not a follow", () => {
    expect(decide("courts", { kind: "none" }, "history-move")).toEqual(render);
  });

  it("Back or Forward while the wallet is restored renders, not a follow", () => {
    expect(decide("courts", { kind: "restoring" }, "history-move")).toEqual(render);
  });

  it("a chain change on a page outside a chain follows the wallet, not the 404 in place", () => {
    expect(decide("outside", { kind: "connected", chainId: OTHER }, "wallet-change")).toEqual(toOther);
  });

  it("a chain change on a case follows the wallet, not the dialog", () => {
    expect(decide("case", { kind: "connected", chainId: OTHER }, "wallet-change")).toEqual(toOther);
  });

  it("a chain change on a case number that does not parse renders it in place, not a follow", () => {
    expect(decide("invalid-case", { kind: "connected", chainId: OTHER }, "wallet-change")).toEqual(render);
  });

  it("a chain change to the page's own chain renders", () => {
    expect(decide("case", { kind: "connected", chainId: PAGE }, "wallet-change")).toEqual(render);
  });

  it("Back or Forward on a page outside a chain renders, not a follow", () => {
    expect(decide("outside", { kind: "connected", chainId: OTHER }, "history-move")).toEqual(render);
  });

  it("the wallet on the page's chain renders Buy PNK, not a replace", () => {
    expect(decide("tokens", { kind: "connected", chainId: PAGE }, "arrival")).toEqual(render);
  });

  it("Back or Forward to Courts follows the wallet, not the dialog", () => {
    expect(decide("courts", { kind: "connected", chainId: OTHER }, "history-move")).toEqual(toOther);
  });

  it("Back or Forward to a case shows the dialog, never a silent follow", () => {
    expect(decide("case", { kind: "connected", chainId: OTHER }, "history-move")).toEqual(gate);
  });
});
