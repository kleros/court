import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { addresses, calldata, words } from "../../core/testing/rpc-fixture.ts";
import { E18, JUROR, OTHER, stakeSetLog, stakingSpec } from "../../core/testing/staking-fixture.ts";
import { ToastHost } from "../../shell/ToastHost.tsx";
import { Button, shortenAddress } from "../../ui/index.ts";
import { mined, RECEIPT_BLOCK, stakeServices, txHash } from "../../test/data/stakeServices.tsx";
import { nextFrame } from "../../test/shell/framedRoutes.tsx";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { useStakeWindow } from "./stakeWindow.tsx";

const page = vi.hoisted(() => ({
  subject: { chainId: 1, account: undefined as `0x${string}` | undefined },
}));

vi.mock("../../routing/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../routing/index.ts")>()),
  useSubject: () => page.subject,
}));

vi.mock("../../wallet/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../wallet/index.ts")>()),
  useNetworkSwitch: () => ({ switching: null, switchTo: () => Promise.resolve({ ok: true }) }),
}));

vi.mock("../../core/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/index.ts")>()),
  readPolicyUri: () => Promise.resolve(`/ipfs/Qm${"p".repeat(44)}/policy.json`),
  loadPolicy: () => Promise.resolve({ policy: { name: "Humanity Court" }, problems: [] }),
  isContractWallet: () => Promise.resolve(false),
}));

const COURT = 7n;
const BASE = 5_000n * E18;

/** A page with a trigger per court and the one window, as the Courts pages render it. */
function CourtList({ courts }: { readonly courts: readonly bigint[] }) {
  const stake = useStakeWindow();
  return (
    <main>
      <h1>Courts</h1>
      {courts.map((court) => (
        <Button
          key={court.toString()}
          text={`Open ${court.toString()}`}
          onPress={() => {
            stake.open(court);
          }}
        />
      ))}
      {stake.window}
    </main>
  );
}

function setup(answers: Parameters<typeof stakeServices>[1] = {}) {
  page.subject = { chainId: 1, account: JUROR };
  const t = stakeServices(stakingSpec(1, [[COURT, BASE]], { courts: [8n] }), answers);
  const view = render(<CourtList courts={[COURT, 8n]} />, { wrapper: t.Wrapper });
  const rerender = (courts: readonly bigint[] = [COURT, 8n]) => {
    view.rerender(<CourtList courts={courts} />);
  };
  return { t, view, rerender };
}

const dialog = () => screen.queryByRole("dialog");

describe("useStakeWindow", () => {
  it("opens on the pressed court for the page's chain and account, and closes for good on a chain change", async () => {
    const { rerender } = setup();
    await userEvent.setup().click(screen.getByRole("button", { name: "Open 7" }));
    expect(await screen.findByRole("heading", { name: "Stake PNK in Humanity Court" })).toBeDefined();
    page.subject = { chainId: 100, account: JUROR };
    rerender();
    expect(dialog()).toBeNull();
    page.subject = { chainId: 1, account: JUROR };
    rerender();
    expect(dialog()).toBeNull();
  });

  it("closes on an account change and on a disconnect, and never opens without an account", async () => {
    const { rerender } = setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open 7" }));
    expect(await screen.findByRole("dialog")).toBeDefined();
    page.subject = { chainId: 1, account: OTHER };
    rerender();
    expect(dialog()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open 8" }));
    expect(await screen.findByRole("dialog")).toBeDefined();
    page.subject = { chainId: 1, account: undefined };
    rerender();
    expect(dialog()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open 8" }));
    expect(dialog()).toBeNull();
  });

  it("keeps the window for the same account in another letter case", async () => {
    const { rerender } = setup();
    await userEvent.setup().click(screen.getByRole("button", { name: "Open 7" }));
    expect(await screen.findByRole("dialog")).toBeDefined();
    page.subject = { chainId: 1, account: JUROR.toUpperCase().replace("0X", "0x") as `0x${string}` };
    rerender();
    expect(dialog()).not.toBeNull();
  });

  it("ends a send pressed before an account change as one toast under its court and chain", async () => {
    const answer = heldAnswer();
    const kl = addresses[1].klerosLiquid;
    const { t, rerender } = setup({ send: () => answer.promise });
    const value = BASE + 98_000n * E18;
    t.chain.add({
      chainId: 1,
      to: kl,
      data: calldata("stakeOf(address,uint96)", JUROR, COURT),
      result: words(value),
      block: RECEIPT_BLOCK,
    });
    t.receipts.set(txHash(9), mined([stakeSetLog(kl, JUROR, COURT, value, value)]));
    render(<ToastHost />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open 7" }));
    await user.click(await screen.findByRole("button", { name: "Stake 98,000\u00A0PNK" }));
    await waitFor(() => {
      expect(t.log).toContain("sendTransaction");
    });
    // The juror switches accounts in the wallet, and the page follows.
    t.switchAccount(OTHER);
    page.subject = { chainId: 1, account: OTHER };
    rerender();
    expect(dialog()).toBeNull();
    answer.resolve(txHash(9));
    expect(await screen.findByText("Stake set. The stake in Humanity Court is now 103,000 PNK.")).toBeDefined();
    expect(screen.getAllByText(/Stake set/)).toHaveLength(1);
    expect(
      screen.getByText(new RegExp(`^Humanity Court on Ethereum Mainnet, account ${shortenAddress(JUROR)}$`, "i")),
    ).toBeDefined();
  });

  it("moves focus into the window, keeps the page out of reach, and returns focus to a trigger still there", async () => {
    setup();
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", { name: "Open 7" });
    await user.click(trigger);
    const window = await screen.findByRole("dialog");
    expect(window.contains(document.activeElement)).toBe(true);
    const main = trigger.closest("main") as HTMLElement;
    expect(main.inert || main.closest('[aria-hidden="true"]') !== null).toBe(true);
    await user.keyboard("{Escape}");
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open 7" }));
  });

  it("sends focus to the page's heading when the trigger is gone", async () => {
    const { rerender } = setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open 7" }));
    await screen.findByRole("dialog");
    rerender([8n]);
    await user.click(screen.getByRole("button", { name: "Back" }));
    await nextFrame();
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Courts" }));
    expect(screen.getByRole("heading", { name: "Courts" }).tabIndex).toBe(-1);
  });
});
