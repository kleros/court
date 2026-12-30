import type { CaseFileLoad } from "../../core/index.ts";
import { fieldsOf, textOf } from "./caseView.ts";

/** "14 Nov 2023 22:13 UTC", for a time in seconds as the index gives it; undefined for anything else. */
export function submissionDate(seconds: unknown): string | undefined {
  // The index's answer is not checked before. 11 digits end in the year 5138, so the text always has the same length.
  if (typeof seconds !== "string" || !/^\d{1,11}$/.test(seconds)) return undefined;
  return `${new Date(Number(seconds) * 1000).toUTCString().slice(5, 22)} UTC`;
}

/** The name a case file gives an address, whatever the letter case of either. */
export function aliasOf(address: string, load: CaseFileLoad | undefined): string | undefined {
  const aliases = fieldsOf(fieldsOf(load?.caseFile).aliases);
  const key = Object.keys(aliases).find((name) => name.toLowerCase() === address.toLowerCase());
  return key === undefined ? undefined : textOf(aliases, key);
}
