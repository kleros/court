import { onlineManager, queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { readAtlasSignIn, readEmailSettings, type EmailSettings, type EmailSettingsResult } from "../core/index.ts";
import { notifyAtlasSignIn } from "./atlasSignIn.ts";
import { queryKey } from "./queryKeys.ts";
import { unlessCancelled } from "./readRules.ts";
import { sameAccount } from "./sends/atlasOutcomes.ts";
import { markResult, nextMark, startedAfter, useFloor } from "./sends/freshness.ts";
import type { Services } from "./services.ts";
import { useServices } from "./ServicesProvider.tsx";

/**
 * An "email-settings" query's data: core's result, a failure included, the mark taken when the read started, and
 * whether the account's sign-in in storage changed while the read ran (ended, or another tab signed in anew).
 */
interface SettingsAnswer {
  readonly result: EmailSettingsResult;
  readonly started: number;
  readonly signInChanged: boolean;
}

/** The settings belong to the account on every chain, so the key's chain is 0 and a chain change reads nothing. */
const settingsKey = (account: string) => queryKey("email-settings", 0, account);

/**
 * The one settings read, of a view and of the read after a write. Nothing is sent once the wallet shows another
 * account than `account`. A failure is an answer like any other, so no Error holding Atlas's text exists.
 */
function settingsQuery(services: Services, account: string) {
  // Compared as a string: the same sign-in reads the same.
  const signIn = () => JSON.stringify(readAtlasSignIn(services.atlas, services.config, account));
  return queryOptions({
    queryKey: settingsKey(account),
    queryFn: async ({ signal }): Promise<SettingsAnswer> => {
      const started = nextMark();
      if (!sameAccount(account, services.wallet.account))
        return { result: { ok: false, error: "no-account" }, started, signInChanged: false };
      const sentWith = signIn();
      const read = readEmailSettings(services.atlas, services.config, account).then((result) => {
        // Before a cancellation drops the answer: core has removed a refused sign-in from storage either way.
        if (!result.ok && result.error === "signed-out") notifyAtlasSignIn();
        return result;
      });
      const result = await unlessCancelled(signal, read);
      // Checked here: the views hear of a sign-in's change when notified, which can come after this answer.
      return { result, started, signInChanged: signIn() !== sentWith };
    },
  });
}

/** What the settings view shows; `loaded` is the read core's writes take. */
export type EmailSettingsView = { readonly onRetry: () => void } & (
  | { readonly status: "ready"; readonly loaded: { readonly ok: true; readonly settings: EmailSettings } }
  | { readonly status: "loading" | "failed" }
);

/**
 * The account's email settings, read at every mount: the caller mounts once per open and per sign-in. Only an answer
 * read after the mount and after the account's last write or confirmation, with no sign-in change while it ran, shows;
 * until then, and while a read runs or waits for the network, the view shows none. Any other answer that succeeded is
 * read once more; a failure is not (Retry reads again). An answer that Atlas signed the account out makes every view
 * read the sign-in from storage again.
 */
export function useEmailSettings(account: string): EmailSettingsView {
  const services = useServices();
  const [opened] = useState(nextMark);
  const query = useQuery(settingsQuery(services, account));
  const floor = useFloor(0, account);
  const answer = query.status === "success" && query.fetchStatus === "idle" ? query.data : undefined;
  const counts = answer !== undefined && !answer.signInChanged && startedAfter(answer.started, opened, floor);
  const older = answer?.result.ok === true && !counts;
  const { refetch } = query;
  useEffect(() => {
    if (older) void refetch();
  }, [older, refetch]);
  // Joins a running read: a Retry pressed again before the view shows it running would otherwise cancel a read that
  // has already gone to Atlas, and send another.
  const onRetry = useCallback(() => {
    void refetch({ cancelRefetch: false });
  }, [refetch]);
  if (answer === undefined) return { status: query.status === "error" ? "failed" : "loading", onRetry };
  if (!answer.result.ok) return { status: "failed", onRetry };
  return counts ? { status: "ready", loaded: answer.result, onRetry } : { status: "loading", onRetry };
}

/**
 * After a write's result: the account's settings are read again, also with no view open (a view opened meanwhile
 * joins the read and then reads once more, being newer than it). Earlier answers stop counting at once. A running
 * read is cancelled first because client.query joins a running read instead of starting one.
 */
export async function refreshAfterWrite(client: QueryClient, services: Services, account: string): Promise<void> {
  markResult(client, 0, account, {});
  await client.cancelQueries({ queryKey: settingsKey(account) });
  // Starts once there is a network: a read waiting for it is cancelled when the last view showing it closes.
  await online();
  // Rejects when a later result, or the close of a view that joined it, cancels the read: nothing reads again then.
  await client.query(settingsQuery(services, account)).catch(() => undefined);
}

/** Resolves when TanStack Query counts the browser online: at once, or when the network comes back. */
function online(): Promise<void> {
  return new Promise((resolve) => {
    if (onlineManager.isOnline()) {
      resolve();
      return;
    }
    const stop = onlineManager.subscribe((isOnline) => {
      if (!isOnline) return;
      stop();
      resolve();
    });
  });
}

/**
 * For a confirmed email: a view that shows the account's settings reads them again, and only that read counts; with
 * no view nothing is sent.
 */
export function useEmailSettingsInvalidation(): (account: string) => void {
  const client = useQueryClient();
  return useCallback(
    (account: string) => {
      markResult(client, 0, account, {});
      const key = settingsKey(account);
      // The view may have started its read for this result already: the refetch joins it.
      void client
        .cancelQueries({ queryKey: key })
        .then(() => client.invalidateQueries({ queryKey: key }, { cancelRefetch: false }));
    },
    [client],
  );
}
