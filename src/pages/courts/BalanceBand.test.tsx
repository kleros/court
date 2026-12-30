import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { FailedFigure } from "../../ui/index.ts";
import { BalanceBand } from "./BalanceBand.tsx";

const classes = (element: Element | null | undefined) => (element?.getAttribute("class") ?? "").split(/\s+/);

function drawBand(wallet: ReactNode) {
  render(
    <BalanceBand
      wallet={wallet}
      staked={<span>3 PNK</span>}
      locked={<span>4 PNK</span>}
      stakedHelp={["Staked help."]}
      lockedHelp={["Locked help."]}
    />,
  );
  const band = screen.getByRole("group", { name: "Your PNK" });
  const [walletFace, staked, locked] = band.children;
  return {
    band,
    wallet: walletFace,
    figures: walletFace?.children[1],
    staked,
    seam: staked?.firstElementChild,
    locked,
    lockedSeam: locked?.firstElementChild,
  };
}

describe("the balance band", () => {
  it("is one group with the wallet face and the staked and locked faces, each total with its help mark", () => {
    render(
      <BalanceBand
        wallet={
          <>
            <span>1 PNK</span>
            <span>2 ETH</span>
          </>
        }
        staked={<span>3 PNK</span>}
        locked={<span>4 PNK</span>}
        stakedHelp={["3.0 PNK", "Staked help."]}
        lockedHelp={["4 PNK", "Locked help.", "When it unlocks."]}
      />,
    );
    const band = screen.getByRole("group", { name: "Your PNK" });
    expect(band.textContent).toContain("Your wallet balance1 PNK2 ETH");
    expect(band.textContent).toContain("You Have3 PNKStaked");
    expect(band.textContent).toContain("You Have4 PNKLocked");
    expect(within(band).getByRole("button", { name: "About Staked" }).getAttribute("aria-description")).toBe(
      "3.0 PNK Staked help.",
    );
    expect(within(band).getByRole("button", { name: "About Locked" }).getAttribute("aria-description")).toBe(
      "4 PNK Locked help. When it unlocks.",
    );
  });

  it.each([
    // The wallet's content brings a breakpoint class of its own, which the band leaves to it.
    { shown: "the wallet's balances", wallet: <span className="lg:block">1 PNK</span> },
    {
      shown: "a failed balance",
      wallet: (
        <FailedFigure
          text="PNK not loaded"
          title="PNK balance not loaded"
          retryLabel="Retry PNK balance"
          onRetry={vi.fn()}
        />
      ),
    },
  ])("stands its faces side by side from 900 px when the wallet face shows $shown", ({ wallet: content }) => {
    const { band, wallet, figures, staked, seam, locked, lockedSeam } = drawBand(content);
    expect(classes(band)).toEqual(expect.arrayContaining(["lg:min-h-28", "lg:flex-nowrap"]));
    expect(classes(wallet)).toContain("lg:basis-8/25");
    expect(classes(figures)).toEqual(expect.arrayContaining(["lg:flex-col", "lg:items-start"]));
    expect(classes(staked)).toContain("lg:basis-9/25");
    expect(classes(seam)).toContain("max-lg:hidden");
    expect(classes(locked)).toContain("lg:flex-1");
    // One layout from 900 px: nothing in the band's faces and seams waits for a wider screen.
    for (const element of [band, wallet, figures, staked, seam, locked, lockedSeam])
      expect(classes(element).filter((name) => /^(max-)?xl:/.test(name))).toEqual([]);
  });

  it("opens a help mark's text from its 24 px target by the keyboard, with no max height, and closes it on Escape", async () => {
    const { band } = drawBand(<span>1 PNK</span>);
    const mark = within(band).getByRole("button", { name: "About Staked" });
    expect(classes(mark)).toEqual(expect.arrayContaining(["size-6", "-my-1"]));
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(mark);
    const tip = await screen.findByRole("tooltip");
    expect(tip.textContent).toContain("Staked help.");
    expect(classes(tip)).toContain("max-h-none!");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });
});
