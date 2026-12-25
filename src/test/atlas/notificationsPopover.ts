import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { settle } from "../routing/renderRouting.tsx";

// The header's notification settings popover as page tests reach it, and words it shows. No state, so a test that
// loads the app's modules afresh can use it too.

export const SIGNED_OUT = "Sign in with your wallet to change your email for notifications.";
export const WALLET_TIMEOUT = "Your wallet has not answered this request for 5 minutes.";
export const UNSUBSCRIBED = "You have been unsubscribed from email notifications.";

export const dialog = () => screen.getByRole("dialog", { name: "Notification Settings" });
export const signIn = () => within(dialog()).getByRole("button", { name: "Sign In" }) as HTMLButtonElement;

/** The operations Atlas got, in order. */
export const operations = (t: { readonly transport: { calls(): readonly { readonly operation: string }[] } }) =>
  t.transport.calls().map((call) => call.operation);

/**
 * Presses the trigger: it opens the popover, or closes it wherever focus is (jsdom gives a disabled button no key). An
 * open popover hides the rest of the page from assistive tech.
 */
export async function toggle(t: { readonly user: UserEvent }) {
  const button = screen.queryByRole("button", { name: "Notification settings", hidden: true });
  if (button === null) throw new Error("There is no notification settings trigger.");
  await t.user.click(button);
  await settle();
}
