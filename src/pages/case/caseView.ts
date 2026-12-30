import {
  evidenceDisplay,
  isSafeNavigationUrl,
  questionPage,
  type CaseFileLoad,
  type CourtConfig,
} from "../../core/index.ts";
import type { CaseFileView, CaseSnapshot } from "../../data/index.ts";

/** What the case card shows of a case file. A field the file does not have, or not in the right form, is undefined. */
interface CaseView {
  readonly title: string | undefined;
  readonly description: string | undefined;
  readonly display: ReturnType<typeof evidenceDisplay>;
  /** The address of the case's question on reality.eth, whose link stands in the place of `display`. */
  readonly questionPage: string | undefined;
  /** The address of the application the case comes from; https only. */
  readonly application: string | undefined;
  readonly document: { readonly uri: string; readonly fileType: string | undefined } | undefined;
}

/** The part of a case file about its Reality.eth question, for the notices. Core sets it, never the file's creator. */
export interface QuestionView {
  readonly status: string | undefined;
  readonly reason: string | undefined;
  /** Where the answer options came from. */
  readonly source: string | undefined;
  readonly divergent: boolean;
  readonly invalidText: boolean;
  /** The question as it is recorded on the chain. */
  readonly title: string | undefined;
}

type Fields = Readonly<Record<string, unknown>>;

export const fieldsOf = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};

/** A field that is text and not blank. */
export function textOf(fields: Fields, name: string): string | undefined {
  const value = fields[name];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The case file as far as the page may show it: not one that could not be loaded, nor one that is flagged. */
export const shownFile = (file: CaseFileView): CaseFileLoad | undefined =>
  file.status === "loaded" && (file.outcome === "not-loaded" || file.outcome === "flagged") ? undefined : file.load;

export function caseView(
  config: CourtConfig,
  { chainId, disputeId, dispute }: CaseSnapshot,
  { caseFile }: CaseFileLoad,
): CaseView {
  const file = fieldsOf(caseFile);
  const uri = textOf(file, "fileURI");
  const application = textOf(file, "arbitrableInterfaceURI")?.trim();
  return {
    title: textOf(file, "title"),
    description: textOf(file, "description"),
    display:
      textOf(file, "evidenceDisplayInterfaceURI") === undefined
        ? undefined
        : evidenceDisplay(config, { chainId, disputeId, arbitrated: dispute.arbitrated }, file),
    questionPage: questionPage(chainId, dispute.arbitrated, file),
    application: application !== undefined && isSafeNavigationUrl(application) ? new URL(application).href : undefined,
    document: uri === undefined ? undefined : { uri, fileType: textOf(file, "fileTypeExtension") },
  };
}

export function questionView({ caseFile }: CaseFileLoad): QuestionView {
  const question = fieldsOf(fieldsOf(caseFile).realityQuestion);
  return {
    status: textOf(question, "status"),
    reason: textOf(question, "reason"),
    source: textOf(question, "source"),
    divergent: question.divergent === true,
    invalidText: question.invalidText === true,
    title: textOf(question, "title"),
  };
}

/** What the jurors are asked. */
export const caseQuestion = ({ caseFile }: CaseFileLoad): string | undefined => textOf(fieldsOf(caseFile), "question");

/** A longer question is text in its card, not the card's title. */
export const LONGEST_TITLE = 160;

/** What the "?" beside Refuse to Arbitrate says. */
export const REFUSE_MEANS =
  "Refuse to Arbitrate is the court's result when the last round's votes tie, when no vote is counted in it, or when it gets the most votes. What it leads to is decided by the contract that created this case.";
