import { onlineManager } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { data, refusal } from "../../core/testing/atlas-fixture.ts";
import { atlasServices, settingsAnswer, storedSignIn } from "../../test/atlas/atlasServices.tsx";
import { testStorage } from "../../test/routing/renderRouting.tsx";
import { coreWalletDouble } from "../../test/wallet/coreWalletDouble.ts";
import { OTHER_ACCOUNT, TEST_ACCOUNT } from "../../test/wallet/testWallet.ts";
import { useEmailSettings, type EmailSettingsView } from "../atlasReads.ts";
import { useAtlasOrigin, useAtlasPending, useAtlasToasts } from "./atlasOutcomes.ts";
import { useEmailWrite } from "./useEmailWrite.ts";

const A = TEST_ACCOUNT;
/** Long after the stepped clock's start: the stored sign-in holds through every test. */
const LATER = Date.UTC(2030, 0, 1);

function setup() {
  const storage = testStorage(storedSignIn(A, LATER));
  const double = coreWalletDouble(A);
  return { ...atlasServices({ wallet: double.wallet, storage }), storage, double };
}

type Setup = ReturnType<typeof setup>;

const operations = (t: Setup) => t.transport.calls().map((call) => call.operation);

const ignore = () => undefined;

const shown = (view: EmailSettingsView) => (view.status === "ready" ? view.loaded.settings : undefined);

/** The popover's settings view for A, with its Save and Unsubscribe presses. */
async function openView(t: Setup) {
  const view = renderHook(
    () => ({ settings: useEmailSettings(A), origin: useAtlasOrigin(A), write: useEmailWrite() }),
    { wrapper: t.Wrapper },
  );
  await waitFor(() => {
    expect(view.result.current.settings.status).toBe("ready");
  });
  const shownPress = () => {
    const { settings, origin, write } = view.result.current;
    if (settings.status !== "ready") throw new Error("The settings are not shown.");
    return { write, press: { origin: origin.origin, account: A, loaded: settings.loaded } };
  };
  const save = (email: string) => {
    const { write, press } = shownPress();
    act(() => {
      write.save({ ...press, email, onReplaced: ignore });
    });
  };
  const resend = () => {
    const { write, press } = shownPress();
    act(() => {
      write.resend({ ...press, onReplaced: ignore });
    });
  };
  const unsubscribe = () => {
    const { write, press } = shownPress();
    act(() => {
      write.unsubscribe(press);
    });
  };
  return { view, save, resend, unsubscribe };
}

/** The page around the popover: it stays mounted when the popover closes, and its query client resumes a paused read
 * once the network is back. */
const mountPage = (t: Setup) => renderHook(() => useAtlasPending(A), { wrapper: t.Wrapper });

afterEach(() => {
  onlineManager.setOnline(true);
});

describe("useEmailWrite", () => {
  it("a Save with the popover closed reads the settings once after its result, and a later open reads again", async () => {
    const t = setup();
    t.transport.answer(settingsAnswer("old@example.com"));
    const { view, save } = await openView(t);
    const saving = t.transport.hold();
    save("new@example.com");
    view.unmount();
    t.transport.answer(settingsAnswer("new@example.com"));
    await saving.release(data({ updateEmail: true }));
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
    t.transport.answer(settingsAnswer("new@example.com"));
    const reopened = renderHook(() => useEmailSettings(A), { wrapper: t.Wrapper });
    expect(reopened.result.current.status).toBe("loading");
    await waitFor(() => {
      expect(shown(reopened.result.current)).toMatchObject({ email: "new@example.com" });
    });
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
  });

  it("an open during that read takes no answer from it: it reads once more and shows that read", async () => {
    const t = setup();
    t.transport.answer(settingsAnswer("old@example.com"));
    const { view, save } = await openView(t);
    const saving = t.transport.hold();
    save("new@example.com");
    view.unmount();
    const refresh = t.transport.hold();
    await saving.release(data({ updateEmail: true }));
    await waitFor(() => {
      expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser"]);
    });
    const reopened = renderHook(() => useEmailSettings(A), { wrapper: t.Wrapper });
    t.transport.answer(settingsAnswer("newest@example.com"));
    await refresh.release(settingsAnswer("new@example.com"));
    await waitFor(() => {
      expect(shown(reopened.result.current)).toMatchObject({ email: "newest@example.com" });
    });
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail", "GetUser", "GetUser"]);
  });

  it("a Save that ends after the wallet moved to another account sends nothing more and shows its result nowhere", async () => {
    const t = setup();
    const toasts = vi.fn();
    renderHook(() => useAtlasToasts(OTHER_ACCOUNT, toasts, vi.fn()), { wrapper: t.Wrapper });
    t.transport.answer(settingsAnswer("old@example.com"));
    const { view, save } = await openView(t);
    const saving = t.transport.hold();
    save("new@example.com");
    t.double.switchAccount(OTHER_ACCOUNT);
    await saving.release(data({ updateEmail: true }));
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
    expect(view.result.current.origin.line).toBeUndefined();
    expect(toasts).not.toHaveBeenCalled();
  });

  it("a Save that ends after the wallet moved to another account reads nothing, also once the wallet is back before the network", async () => {
    const t = setup();
    mountPage(t);
    t.transport.answer(settingsAnswer("old@example.com"));
    const { view, save } = await openView(t);
    const saving = t.transport.hold();
    save("new@example.com");
    view.unmount();
    t.double.switchAccount(OTHER_ACCOUNT);
    act(() => {
      onlineManager.setOnline(false);
    });
    await saving.release(data({ updateEmail: true }));
    t.double.switchAccount(A);
    act(() => {
      onlineManager.setOnline(true);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
  });

  it("a Save that Atlas answers by refusing the token, with no newer sign-in stored, reads nothing, also once another tab signs in before the network is back", async () => {
    const t = setup();
    mountPage(t);
    t.transport.answer(settingsAnswer("old@example.com"));
    const { view, save } = await openView(t);
    const saving = t.transport.hold();
    save("new@example.com");
    view.unmount();
    act(() => {
      onlineManager.setOnline(false);
    });
    await saving.release(refusal("Invalid token", "InvalidTokenError"));
    for (const [key, value] of Object.entries(storedSignIn(A, LATER + 60_000))) t.storage.items.set(key, value);
    act(() => {
      onlineManager.setOnline(true);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(operations(t)).toEqual(["GetUser", "UpdateEmail"]);
  });

  it.each([
    ["Save", "another account"],
    ["Resend", "another account"],
    ["Unsubscribe", "another account"],
    ["Save", "no account"],
    ["Resend", "no account"],
    ["Unsubscribe", "no account"],
  ] as const)("%s, pressed for the account once the wallet shows %s, starts nothing", async (action, shownNow) => {
    const t = setup();
    const page = mountPage(t);
    t.transport.answer(settingsAnswer("old@example.com"));
    const opened = await openView(t);
    t.double.switchAccount(shownNow === "another account" ? OTHER_ACCOUNT : "");
    if (action === "Save") opened.save("new@example.com");
    else if (action === "Resend") opened.resend();
    else opened.unsubscribe();
    const entry = page.result.current;
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(operations(t)).toEqual(["GetUser"]);
    expect(entry).toBeUndefined();
  });

  it("a Save refused before any request shows its line and reads nothing after it", async () => {
    const t = setup();
    t.transport.answer(settingsAnswer("old@example.com"));
    const { view, save } = await openView(t);
    save("not an email");
    await waitFor(() => {
      expect(view.result.current.origin.line).toMatchObject({ line: { tone: "error" } });
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(operations(t)).toEqual(["GetUser"]);
    expect(view.result.current.settings.status).toBe("ready");
  });
});
