import { useEffect, useReducer, useState } from "react";
import { canUpdateEmail, minutesUntilEmailUpdate, validateEmail, type EmailSettings } from "../core/index.ts";
import {
  useAtlasOrigin,
  useAtlasPending,
  useAtlasSignInLock,
  useEmailSettings,
  useEmailWrite,
  useServices,
  type AtlasAction,
} from "../data/index.ts";
import {
  AlertMessage,
  Button,
  ClosableAlert,
  FormStack,
  InfoCard,
  PressLine,
  QueryState,
  Stack,
  TextField,
} from "../ui/index.ts";

const FIELD_ERROR = { required: "Please enter your email.", invalid: "Please enter a valid email." } as const;
const MINUTE_MS = 60_000;

const inMinutes = (minutes: number) => `${String(minutes)} ${minutes === 1 ? "minute" : "minutes"}`;

/** The account's typed email, held by the popover's owner (EmailNotifications) so that it outlives a close. */
export interface EmailDraft {
  /** None typed: the field shows the read's email. */
  readonly email: string | undefined;
  readonly type: (email: string) => void;
  /**
   * For a Save's or Resend's `onReplaced`: with no `saved`, the read after the press replaces the typed email; with it,
   * only a typed email equal to `saved` goes.
   */
  readonly drop: (saved?: string) => void;
}

/**
 * The signed-in account's settings, read at each mount, and the line of this view's newest press after them. A success
 * comes first when the read after it failed, so that it does not read as a failed save.
 */
export function SettingsView({ account, draft }: { readonly account: string; readonly draft: EmailDraft }) {
  const view = useEmailSettings(account);
  const { origin, line } = useAtlasOrigin(account);
  // Reset at each mount, so each lasts one open of the popover; the typed email (`draft`) is the owner's, so it
  // outlives a close.
  const [closed, setClosed] = useState<string>();
  const [noticeClosed, setNoticeClosed] = useState(false);
  const [asking, setAsking] = useState(false);
  const shown = line === undefined || line.id === closed ? undefined : line;
  const result =
    shown === undefined ? null : (
      <PressLine
        tone={shown.line.tone}
        text={shown.line.text}
        onClose={() => {
          setClosed(shown.id);
        }}
      />
    );
  const first = view.status === "failed" && shown?.line.tone === "success";
  return (
    <>
      {first ? result : null}
      <QueryState
        isLoading={view.status === "loading"}
        isError={view.status === "failed"}
        data={view.status === "ready" ? view.loaded : undefined}
        errorTitle="Your email settings could not be loaded."
        onRetry={view.onRetry}
      >
        {(loaded) => (
          <Settings
            account={account}
            origin={origin}
            loaded={loaded}
            draft={draft}
            noticeClosed={noticeClosed}
            onCloseNotice={() => {
              setNoticeClosed(true);
            }}
            asking={asking}
            onAsk={setAsking}
          />
        )}
      </QueryState>
      {first ? null : result}
    </>
  );
}

/**
 * The session clock's time at this render. While that is before `until`, the view renders again a minute later or at
 * `until`, whichever comes first: a wait shown counts down and ends on time.
 */
function useClockUntil(until: number | null): number {
  const { atlas } = useServices();
  const [wakes, rerender] = useReducer((count: number) => count + 1, 0);
  const now = atlas.clock.now();
  // Whether to wake is taken at the render: `until` can pass before the effect runs, and a render that shows the wait
  // must still be followed by one that ends it.
  const left = until === null ? 0 : until - now;
  // `wakes` runs the effect again after each wake, also when the clock still reads as before it and `left` is unchanged
  // (a browser may coarsen time).
  useEffect(() => {
    if (until === null || left <= 0) return;
    // When to wake is read again here: time passes between the render and its effect, and the wait ends at `until`.
    const remaining = until - atlas.clock.now();
    if (remaining <= 0) {
      rerender();
      return;
    }
    const stop = new AbortController();
    void atlas.clock.sleep(Math.min(MINUTE_MS, remaining), stop.signal).then(() => {
      if (!stop.signal.aborted) rerender();
    });
    return () => {
      stop.abort();
    };
  }, [atlas, until, left, wakes]);
  return now;
}

/** What the view shows over one read. */
function Settings({
  account,
  origin,
  loaded,
  draft,
  noticeClosed,
  onCloseNotice,
  asking,
  onAsk,
}: {
  readonly account: string;
  readonly origin: string;
  readonly loaded: { readonly ok: true; readonly settings: EmailSettings };
  readonly draft: EmailDraft;
  readonly noticeClosed: boolean;
  readonly onCloseNotice: () => void;
  readonly asking: boolean;
  readonly onAsk: (asking: boolean) => void;
}) {
  const { save, resend, unsubscribe } = useEmailWrite();
  const pending = useAtlasPending(account);
  const lock = useAtlasSignInLock(account);
  const { settings } = loaded;
  const now = useClockUntil(settings.emailUpdateableAt);
  const email = settings.email ?? "";
  const typed = draft.email;
  const check = typed === undefined ? undefined : validateEmail(typed);
  const error = check === undefined || check.ok ? undefined : FIELD_ERROR[check.error];
  // The minutes read 0 in the wait's last 30 seconds: the wait ends when canUpdateEmail says so.
  const wait = canUpdateEmail(settings, now) ? undefined : inMinutes(minutesUntilEmailUpdate(settings, now));
  // Letter case counts: an email that differs from the read only in case is a change, sent as typed.
  const blocked = typed === undefined || typed === email || error !== undefined || wait !== undefined;
  // A control busy while its own press runs, named by aria-label: the library hides a loading Button's text, and its
  // name with it. Not disabled while busy, which would grey it out, so it can still be pressed: useEmailWrite starts no
  // second press, and Unsubscribe asks nothing while one runs. Any other press of the account disables it; a sign-in,
  // whose button is not here, also shows the open-request line while a request of the account waits in the wallet.
  const press = (action: AtlasAction, unavailable = false) => ({
    isLoading: pending === action,
    isDisabled: pending !== action && (unavailable || pending !== undefined),
  });
  const pressed = { origin, account, loaded };
  return (
    <>
      <p>This is the email where notifications are sent.</p>
      {wait === undefined ? null : <p>{`You have recently updated your email. It can be updated again in ${wait}.`}</p>}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked) save({ ...pressed, email: typed, onReplaced: draft.drop });
        }}
      >
        <FormStack
          actions={
            <Button type="submit" text="Save" aria-label="Save" {...press("save", blocked)} className="w-full" />
          }
        >
          <TextField
            aria-label="Email"
            placeholder="Email"
            value={typed ?? email}
            onChange={draft.type}
            variant={error === undefined ? undefined : "error"}
            message={error}
            isInvalid={error !== undefined}
            // ARIA validation keeps the app's error look: native validation would set the input's custom validity, so
            // the browser's own invalid state would style the input as well.
            validationBehavior="aria"
            className="w-full"
          />
        </FormStack>
      </form>
      {email === "" ? null : asking ? (
        <Stack gap={2}>
          <AlertMessage
            variant="warning"
            title="Unsubscribe from all notifications?"
            msg="You will stop receiving notifications from all Kleros Products until you subscribe again."
          />
          <Button
            small
            variant="secondary"
            text="Cancel"
            isDisabled={pending === "unsubscribe"}
            className="w-full"
            onPress={() => {
              onAsk(false);
            }}
          />
          <Button
            small
            text="Confirm unsubscribe"
            aria-label="Confirm unsubscribe"
            {...press("unsubscribe")}
            className="w-full"
            onPress={() => {
              unsubscribe(pressed);
            }}
          />
        </Stack>
      ) : (
        // Busy only in a view opened while an unsubscribe runs: the view that pressed shows its question.
        <Button
          variant="secondary"
          text="Unsubscribe"
          aria-label="Unsubscribe"
          {...press("unsubscribe")}
          className="w-full"
          onPress={() => {
            if (pending === undefined) onAsk(true);
          }}
        />
      )}
      {email === "" || settings.isEmailVerified || noticeClosed ? null : (
        <ClosableAlert
          variant="warning"
          role="note"
          title="Email not verified"
          msg="Please verify your email address to receive notifications."
          onClose={onCloseNotice}
        >
          {wait === undefined ? null : <p>{`You can request a new verification email in ${wait}`}</p>}
          <Button
            small
            variant="secondary"
            text="Resend verification email"
            aria-label="Resend verification email"
            {...press("resend", wait !== undefined)}
            onPress={() => {
              resend({ ...pressed, onReplaced: draft.drop });
            }}
          />
        </ClosableAlert>
      )}
      {pending === "sign-in" && lock.notice !== undefined ? <InfoCard>{lock.notice}</InfoCard> : null}
    </>
  );
}
