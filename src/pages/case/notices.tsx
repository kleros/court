import type { ReactElement } from "react";
import type { CaseFileLoad, LookAlikeResult, UnverifiableReason } from "../../core/index.ts";
import type { CaseFileOutcome, CaseFileView, CaseSnapshot } from "../../data/index.ts";
import { PlainText } from "../../safe-content/index.ts";
import { Button, CARD_LINK, InfoCard, InfoLine, LiveNotice, Skeleton, type LiveNoticeProps } from "../../ui/index.ts";
import { CaseLink } from "./caseLinks.tsx";
import { questionView, type QuestionView } from "./caseView.ts";

type Notice = Pick<LiveNoticeProps, "variant" | "title" | "msg">;

const TRY_AGAIN =
  "This does not mean the case is invalid. Try again. If it keeps failing, use another browser or network, or turn off content blockers.";
const FLAGGED =
  "The data for this case is not formatted correctly or has been tampered since the time of its submission. Refresh the page to check again.";

export const OPTIONS_NOT_LOADED = "We could not load this case's answer options.";
const TAMPERED = "Invalid or tampered case data.";
const UNDETERMINED = "The answer options of this question could not be determined";

/** The notice of a case file that is not shown, or that is shown without its answers. */
const FILE_NOTICES: Partial<Record<CaseFileOutcome, Notice>> = {
  "not-loaded": {
    variant: "warning",
    title: "We could not load this case's description and answer options.",
    msg: TRY_AGAIN,
  },
  "options-not-loaded": {
    variant: "warning",
    title: OPTIONS_NOT_LOADED,
    msg: TRY_AGAIN,
  },
  flagged: { variant: "error", title: TAMPERED, msg: FLAGGED },
};

/** Why the court cannot offer the answers a case file has. */
const ANSWER_NOTICES: Partial<Record<CaseFileOutcome, string>> = {
  "no-options": "This case has no answer options.",
  "unsupported-type": "The court does not support this ruling type.",
  "too-many-options": "This case has more answers than the court can offer.",
  "invalid-precision": "The number format of this case cannot be read.",
};

/** What stands where the answers of a case file would, when it gives none; undefined when it does. */
export function withoutAnswers(outcome: CaseFileOutcome): string | undefined {
  switch (outcome) {
    case "not-loaded":
    case "options-not-loaded":
      return OPTIONS_NOT_LOADED;
    case "flagged":
      return TAMPERED;
    case "question-invalid":
    case "question-unresolvable":
      return `${UNDETERMINED}.`;
    default:
      return ANSWER_NOTICES[outcome];
  }
}

const UNVERIFIED: Notice = {
  variant: "warning",
  title: "The answer options of this question could not be verified",
  msg: "The court interface could not independently verify the answer options of this Reality.eth question. Read the question and the arbitrable application's data carefully before voting.",
};
const DIVERGENT: Notice = {
  variant: "warning",
  title: "Other interfaces may show different answer options for this question",
  msg: "The question recorded on-chain is displayed with different answer options by interfaces that render it with the reality.eth library, including the evidence display below. The options shown here were derived by the court from the on-chain question and its template: vote according to them.",
};

const QUESTION_UNUSABLE = "The recorded data of this question cannot be used.";
/** Why a question has no answers, by core's reason; any other reason is a malformed question. */
const UNRESOLVABLE: Readonly<Record<string, string>> = {
  "too-many-outcomes": "This question has more answers than the court can offer.",
  "unsupported-type": "The court does not support this type of question.",
  "derivation-error": QUESTION_UNUSABLE,
};
/** What the answers of a malformed question were read from, by core's source. */
const MALFORMED: Readonly<Record<string, string>> = {
  template:
    "The answer options shown here were derived from the question template only. Read the question carefully before voting.",
  "best-effort":
    "The question's data does not match its template. The answer options shown here were read from that data as far as it goes. Compare them with the question recorded on-chain.",
};

function undetermined(outcome: CaseFileOutcome, { reason = "" }: QuestionView): string {
  if (outcome === "question-invalid") return QUESTION_UNUSABLE;
  return UNRESOLVABLE[reason] ?? "The question recorded on-chain is malformed.";
}

/** The notices about a Reality.eth question, in the order they are shown. */
function questionNotices(outcome: CaseFileOutcome, question: QuestionView): readonly Notice[] {
  const { status, source = "", divergent, invalidText } = question;
  const withUnreadable = (msg: string | undefined) =>
    [msg, invalidText ? "Some characters of the recorded question cannot be displayed." : undefined]
      .filter((sentence) => sentence !== undefined)
      .join(" ");
  const notices: Notice[] = [];
  if (outcome === "question-invalid" || outcome === "question-unresolvable")
    notices.push({
      variant: "error",
      title: UNDETERMINED,
      msg: withUnreadable(undetermined(outcome, question)),
    });
  if (status === "unverified") notices.push(UNVERIFIED);
  if (divergent) notices.push(DIVERGENT);
  if (status === "malformed")
    notices.push({
      variant: "info",
      title: "The question parameters are malformed",
      msg: withUnreadable(MALFORMED[source]),
    });
  return notices;
}

/** The checks on the chain that a later try may finish. */
export const PASSING_REASONS: readonly (UnverifiableReason | undefined)[] = [
  "range-error",
  "throttled",
  "failed",
  "cap-reached",
];

const OMEN_RULES = "https://omen.eth.limo/rules.pdf";
/** The market comments of the two Ethereum Mainnet cases about Omen markets, by case number. */
const OMEN_COMMENTS: Readonly<Partial<Record<string, string>>> = {
  302: "https://omen.eth.limo/#/0xffbc624070cb014420a6f7547fd05dfe635e2db2",
  532: "https://omen.eth.limo/#/0x95b2271039b020aba31b933039e042b60b063800",
};

/** A notice of one sentence. */
function Sentence({ children }: { readonly children: string }) {
  return (
    <div role="status">
      <InfoCard variant="warning">{children}</InfoCard>
    </div>
  );
}

/** The case card's notices of a loaded file, in order; `shown` is the file, when it may be shown. */
export function caseNotices(
  { chainId, disputeId }: CaseSnapshot,
  file: CaseFileView,
  shown: CaseFileLoad | undefined,
  lookAlikes: LookAlikeResult,
): readonly ReactElement[] {
  if (file.status === "loading")
    return shown === undefined
      ? []
      : [
          <div key="file" role="status" aria-label="Loading the answer options" className="flex flex-col gap-2">
            <Skeleton className="h-6 w-80 max-w-full" />
            <Skeleton className="h-4 w-full" />
          </div>,
        ];

  const { outcome, onRetry } = file;
  const notices: ReactElement[] = [];
  const fileNotice = FILE_NOTICES[outcome];
  if (fileNotice !== undefined)
    notices.push(
      <div key="file" className="flex flex-col items-start gap-3">
        <LiveNotice {...fileNotice} />
        {onRetry !== undefined && <Button variant="secondary" small text="Retry" onPress={onRetry} />}
      </div>,
    );
  if (shown === undefined) return notices;

  const answerNotice = ANSWER_NOTICES[outcome];
  if (answerNotice !== undefined) notices.push(<Sentence key="answers">{answerNotice}</Sentence>);
  const question = questionView(shown);
  const aboutQuestion = questionNotices(outcome, question);
  if (aboutQuestion.length > 0)
    notices.push(
      <div key="question" className="flex flex-col gap-3">
        {aboutQuestion.map((notice) => (
          <LiveNotice key={notice.title} {...notice} />
        ))}
        {question.title !== undefined && (
          <PlainText
            text={`Question recorded on-chain: ${question.title}`}
            className="border-klerosUIComponentsStroke rounded-base border px-4 py-3 text-sm"
          />
        )}
      </div>,
    );
  // `every` says that they could not be compared, not that some look alike.
  if (!lookAlikes.every && lookAlikes.rulings.length + lookAlikes.positions.length > 0)
    notices.push(
      <Sentence key="look-alikes">
        Some answers of this case look alike. Read each one in full and check its number.
      </Sentence>,
    );
  if (shown.status === "unverifiable")
    notices.push(
      <div key="chain" role="status">
        <InfoLine muted>
          This case file could not be checked on the chain.
          {PASSING_REASONS.includes(shown.reason) && " Refresh the page to check again."}
        </InfoLine>
      </div>,
    );
  const comments = chainId === 1 ? OMEN_COMMENTS[disputeId.toString()] : undefined;
  if (comments !== undefined)
    notices.push(
      <InfoLine key="omen">
        This realitio dispute has been created by Omen, we advise you to read the{" "}
        <CaseLink href={OMEN_RULES} className={CARD_LINK}>
          Omen Rules
        </CaseLink>{" "}
        and consult the evidence provided in the{" "}
        <CaseLink href={comments} className={CARD_LINK}>
          Market Comments.
        </CaseLink>
      </InfoLine>,
    );
  return notices;
}
