import { QueryClient } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";
import { readOnlyWallet } from "./wallet/index.ts";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

function renderApp() {
  render(<App wallet={readOnlyWallet()} storage={undefined} queryClient={new QueryClient()} />);
}

describe("App", () => {
  it("shows the court's name", () => {
    renderApp();
    expect(screen.getByRole("heading", { name: "Kleros Court" })).toBeTruthy();
  });

  it("opened at / without a wallet shows Home on Ethereum Mainnet", async () => {
    renderApp();
    expect(await screen.findByRole("heading", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("main").textContent).toContain("Ethereum Mainnet");
    expect(window.location.pathname).toBe("/1/");
  });
});
