import { describe, expect, it } from "vitest";
import type { CourtChainId } from "../core/index.ts";
import {
  chainDecision,
  type ChainDecision,
  type DecisionWallet,
  type Navigation,
  type RouteKind,
} from "./chainDecision.ts";

const NAVIGATIONS: readonly Navigation[] = ["arrival", "history-move", "wallet-change", "connect"];

const PAGE: CourtChainId = 1;
const OTHER: CourtChainId = 100;

const render: ChainDecision = { kind: "render" };
const gate: ChainDecision = { kind: "gate" };
const unsupported: ChainDecision = { kind: "unsupported" };
const toOther: ChainDecision = { kind: "replace", chainId: OTHER };

/**
 * A wallet on another court chain than the page's (on `outside`, the page has no chain): what each page does, by how
 * it was reached. `connect` is the first decision of a connection a Connect press brought.
 */
const OTHER_COURT_CHAIN: Readonly<Record<RouteKind, Readonly<Record<Navigation, ChainDecision>>>> = {
  home: { arrival: gate, "history-move": toOther, "wallet-change": toOther, connect: toOther },
  "email-confirmation": { arrival: render, "history-move": toOther, "wallet-change": toOther, connect: toOther },
  courts: { arrival: gate, "history-move": toOther, "wallet-change": toOther, connect: toOther },
  cases: { arrival: gate, "history-move": toOther, "wallet-change": toOther, connect: toOther },
  case: { arrival: gate, "history-move": gate, "wallet-change": toOther, connect: gate },
  "invalid-case": { arrival: render, "history-move": render, "wallet-change": render, connect: render },
  tokens: { arrival: toOther, "history-move": toOther, "wallet-change": toOther, connect: toOther },
  convert: { arrival: toOther, "history-move": toOther, "wallet-change": toOther, connect: toOther },
  "not-found": { arrival: render, "history-move": render, "wallet-change": toOther, connect: render },
  outside: { arrival: render, "history-move": render, "wallet-change": toOther, connect: render },
};

const pageChainOf = (route: RouteKind) => (route === "outside" ? undefined : PAGE);

describe("the chain decision, for every page, wallet and way of reaching the page", () => {
  for (const route of Object.keys(OTHER_COURT_CHAIN) as RouteKind[]) {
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

  it("a Connect press that brings a wallet on a chain Court does not run on shows the unsupported screen", () => {
    expect(decide("courts", { kind: "connected", chainId: 137 }, "connect")).toEqual(unsupported);
    expect(decide("courts", { kind: "connected", chainId: undefined }, "connect")).toEqual(unsupported);
  });

  it("a Connect press that brings a wallet on the page's chain renders, not a replace", () => {
    expect(decide("courts", { kind: "connected", chainId: PAGE }, "connect")).toEqual(render);
  });

  it("a Connect press on Buy PNK and Convert PNK follows the wallet as any arrival there does", () => {
    expect(decide("tokens", { kind: "connected", chainId: OTHER }, "connect")).toEqual(toOther);
    expect(decide("convert", { kind: "connected", chainId: OTHER }, "connect")).toEqual(toOther);
  });

  it("a Connect press outside a chain renders the 404 in place", () => {
    expect(decide("outside", { kind: "connected", chainId: OTHER }, "connect")).toEqual(render);
  });

  it("a Connect press follows the wallet on Home, Courts, My Cases and the confirmation page, where an arrival meets the dialog", () => {
    for (const route of ["home", "courts", "cases"] as const) {
      expect(decide(route, { kind: "connected", chainId: OTHER }, "arrival")).toEqual(gate);
      expect(decide(route, { kind: "connected", chainId: OTHER }, "connect")).toEqual(toOther);
    }
    expect(decide("email-confirmation", { kind: "connected", chainId: OTHER }, "arrival")).toEqual(render);
    expect(decide("email-confirmation", { kind: "connected", chainId: OTHER }, "connect")).toEqual(toOther);
  });

  it("a Connect press on a case shows the dialog, as Back or Forward there does", () => {
    expect(decide("case", { kind: "connected", chainId: OTHER }, "connect")).toEqual(gate);
  });
});
