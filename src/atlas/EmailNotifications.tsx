import { useState, type ReactNode } from "react";
import { atlasConfigured } from "../core/index.ts";
import {
  useAtlasOrigin,
  useAtlasPending,
  useAtlasSignIn,
  useAtlasSignInChecks,
  useAtlasSignInLock,
  useAtlasSignInState,
  useServices,
} from "../data/index.ts";
import {
  Button,
  HEADER_ICON,
  HeaderPopover,
  InfoCard,
  PressLine,
  SectionBoundary,
  Stack,
  StrokeIcon,
  type SectionBoundaryProps,
} from "../ui/index.ts";
import { useWallet } from "../wallet/index.ts";
import { SettingsView, type EmailDraft } from "./SettingsView.tsx";

interface EmailNotificationsProps {
  /**
   * The page's Connect Wallet, shown in the popover without a wallet below the sm breakpoint only. It gets the popover's
   * close: an open popover keeps everything outside it inert, the wallet's window included.
   */
  readonly connect: (close: () => void) => ReactNode;
  /** Reports a render failure of the popover's content. */
  readonly onError: SectionBoundaryProps["onError"];
}

/** The header's email notification settings; nothing when the build names no Atlas. */
export function EmailNotifications(props: EmailNotificationsProps) {
  const { config } = useServices();
  return atlasConfigured(config) ? <Notifications {...props} /> : null;
}

/**
 * The trigger and its popover. It stays mounted while the popover is closed, so the sign-in checks run from the page's
 * first connected account on, and a typed email outlives a close; the popover's content mounts at each open.
 */
function Notifications({ connect, onError }: EmailNotificationsProps) {
  const wallet = useWallet();
  const account = wallet.kind === "connected" ? wallet.address : undefined;
  useAtlasSignInChecks(account);
  const draft = useDraft(account);
  return (
    <HeaderPopover
      trigger={{
        variant: "icon",
        label: "Notification settings",
        children: <StrokeIcon name="mail" className={HEADER_ICON} />,
      }}
      title="Notification Settings"
      placement="end"
      width="w-80"
    >
      {(close) => (
        <SectionBoundary failure="Notification settings could not be shown." onError={onError} className="p-4">
          <Stack gap={3} className="px-4 pt-3 pb-4 text-sm">
            {account === undefined ? (
              <>
                <p>Connect your wallet to change your email for notifications.</p>
                <div className="sm:hidden">{connect(close)}</div>
              </>
            ) : (
              // One view per account: after a switch away and back, a running press's result goes to the toast, as
              // for a reopened popover.
              <AccountSettings key={account} account={account} draft={draft} />
            )}
          </Stack>
        </SectionBoundary>
      )}
    </HeaderPopover>
  );
}

/**
 * The typed email. It stays until the page reloads, until the wallet shows another account or none (also when it comes
 * back to this one), or until a Save or Resend has the settings read again or Atlas saves this email; a read on open,
 * after a sign-in or after a confirmation keeps it.
 */
function useDraft(account: string | undefined): EmailDraft {
  const [typed, setTyped] = useState<{ readonly account: string | undefined; readonly email: string }>();
  if (typed !== undefined && typed.account !== account) setTyped(undefined);
  return {
    email: typed?.email,
    type: (email) => {
      setTyped({ account, email });
    },
    // Compared in the updater: a press holds the `drop` of the render it was pressed in, whose typed email is the one
    // sent.
    drop: (saved) => {
      setTyped((held) => (saved === undefined || held?.email === saved ? undefined : held));
    },
  };
}

/**
 * The account's view, signed in or not as storage says at each render and after each sign-in change. The settings view
 * mounts with each sign-in, so a read begun for an earlier one never shows under it.
 */
function AccountSettings({ account, draft }: { readonly account: string; readonly draft: EmailDraft }) {
  const signIn = useAtlasSignInState(account);
  return signIn.signedIn ? <SettingsView account={account} draft={draft} /> : <SignIn account={account} />;
}

/**
 * Sign In and its result. While the account's own press runs, Sign In is busy and no open-request line shows, though
 * its signature is a request open in the wallet. Any other request of the account open on the connection's chain
 * disables it with that line, which also takes the place of the result while a signature core stopped waiting for is
 * still open: the result shows once the wallet answers.
 */
function SignIn({ account }: { readonly account: string }) {
  const { origin, line } = useAtlasOrigin(account);
  const pending = useAtlasPending(account);
  const lock = useAtlasSignInLock(account);
  const { press } = useAtlasSignIn();
  const [closed, setClosed] = useState<string>();
  const signing = pending === "sign-in";
  const notice = signing ? undefined : lock.notice;
  return (
    <>
      <p>Sign in with your wallet to change your email for notifications.</p>
      {/* Named by aria-label: the library hides a loading Button's text, and its name with it. Not disabled while
          busy, which would grey it out; a press then starts nothing (useAtlasSignIn). */}
      <Button
        text="Sign In"
        aria-label="Sign In"
        isLoading={signing}
        isDisabled={!signing && lock.disabled}
        className="w-full"
        onPress={() => {
          press({ origin, account });
        }}
      />
      {notice !== undefined ? (
        <InfoCard>{notice}</InfoCard>
      ) : line === undefined || line.id === closed ? null : (
        <PressLine
          tone={line.line.tone}
          text={line.line.text}
          onClose={() => {
            setClosed(line.id);
          }}
        />
      )}
    </>
  );
}
