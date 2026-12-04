import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConnectPrompt } from "./ConnectPrompt.tsx";

describe("the connect prompt", () => {
  it("says to connect a wallet and presses Connect Wallet", () => {
    const onPress = vi.fn();
    render(<ConnectPrompt busy={false} isDisabled={false} onPress={onPress} />);
    expect(screen.getByText("Connect your wallet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect Wallet" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("shows the Connect busy as Connecting, not pressable", () => {
    render(<ConnectPrompt busy isDisabled onPress={() => undefined} />);
    expect(screen.getByRole("button", { name: "Connecting" }).hasAttribute("disabled")).toBe(true);
  });
});
