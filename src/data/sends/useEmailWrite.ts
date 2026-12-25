import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  readAtlasSignIn,
  resendVerificationEmail,
  saveEmail,
  unsubscribeFromEmails,
  type EmailSaveResult,
  type EmailSettingsResult,
} from "../../core/index.ts";
import { refreshAfterWrite } from "../atlasReads.ts";
import { notifyAtlasSignIn } from "../atlasSignIn.ts";
import { useServices } from "../ServicesProvider.tsx";
import { deliverAtlas, sameAccount, startAtlasPress, type AtlasAction } from "./atlasOutcomes.ts";
import { unsubscribeLine, writeLine, type AtlasWords } from "./atlasWords.ts";

/** One press of Save, Resend or Unsubscribe. */
interface EmailWritePress {
  /** The pressing view's origin (useAtlasOrigin). */
  readonly origin: string;
  readonly account: string;
  /** The read the view shows (useEmailSettings' `loaded`): core sends nothing without it. */
  readonly loaded: EmailSettingsResult;
}

/** A press of Save or Resend. */
interface ReplacingPress extends EmailWritePress {
  /**
   * Runs at the result while the wallet still shows the account. With no argument if the settings are read again after
   * it; else, for a Save Atlas acknowledged, with the email it saved, which replaces a typed email only if they are the
   * same: one typed while the Save ran is newer.
   */
  readonly onReplaced: (saved?: string) => void;
}

interface EmailWrite {
  readonly save: (press: ReplacingPress & { readonly email: string }) => void;
  readonly resend: (press: ReplacingPress) => void;
  readonly unsubscribe: (press: EmailWritePress) => void;
}

/**
 * The email writes. A press starts nothing, and makes no entry, while the wallet shows another account or none, or an
 * Atlas press of the account runs. After each result its line shows once and every view reads the sign-in from storage
 * again. A Save or Resend whose request was sent then has the settings read again, if the wallet still shows the
 * account and storage still signs it in: Atlas may have changed them even when its answer is an error.
 */
export function useEmailWrite(): EmailWrite {
  const services = useServices();
  const client = useQueryClient();
  return useMemo(() => {
    const { atlas, config, wallet } = services;
    const start = (label: AtlasAction, press: EmailWritePress) =>
      sameAccount(press.account, wallet.account)
        ? startAtlasPress({ account: press.account, label, origin: press.origin })
        : undefined;
    const settle = (id: string, words: AtlasWords) => {
      deliverAtlas(id, words, wallet.account);
      notifyAtlasSignIn();
    };
    const writeEmail = (
      action: "save" | "resend",
      press: ReplacingPress,
      write: () => Promise<EmailSaveResult>,
      email?: string,
    ) => {
      const id = start(action, press);
      if (id === undefined) return;
      void write().then((result) => {
        settle(id, writeLine(action, result));
        // Decided at the result: a read that waits for the network would otherwise go out once the account or a
        // sign-in is back.
        if (!sameAccount(press.account, wallet.account)) return;
        const sent = result.ok || result.state === "unknown";
        if (sent && readAtlasSignIn(atlas, config, press.account).signedIn) {
          press.onReplaced();
          void refreshAfterWrite(client, services, press.account);
        } else if (result.ok && email !== undefined) press.onReplaced(email);
      });
    };
    return {
      save: (press) =>
        writeEmail(
          "save",
          press,
          () => saveEmail(atlas, config, press.account, press.email, press.loaded),
          press.email,
        ),
      resend: (press) =>
        writeEmail("resend", press, () => resendVerificationEmail(atlas, config, press.account, press.loaded)),
      unsubscribe: (press) => {
        const id = start("unsubscribe", press);
        if (id === undefined) return;
        // Unlike Save and Resend, nothing is read after it: a successful one signs the account out, and a failed one
        // keeps the confirmation open with its line.
        void unsubscribeFromEmails(atlas, config, press.account, press.loaded).then((result) => {
          settle(id, unsubscribeLine(result));
        });
      },
    };
  }, [client, services]);
}
