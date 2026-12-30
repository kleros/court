import type { ReactNode, Ref } from "react";
import type { CaseFileLoad } from "../../core/index.ts";
import type { CaseFileView } from "../../data/index.ts";
import { CardFrame, cn, StrokeIcon } from "../../ui/index.ts";
import { caseQuestion, LONGEST_TITLE } from "./caseView.ts";
import { TitleSkeleton } from "./skeletons.tsx";

/** Over the question, whose words are the creator's, so that they do not read as the court's. */
const QUESTION = "Question";

export interface QuestionCardProps {
  readonly file: CaseFileView;
  /** `file`, when it may be shown. */
  readonly shown: CaseFileLoad | undefined;
  /** The title of a case without a question, or with one too long to be a title. */
  readonly title: string;
  /** The viewer can send something from the card now. */
  readonly live?: boolean;
  /** The heading, which can be given the focus, so it stands while the file loads too. */
  readonly headingRef?: Ref<HTMLHeadingElement>;
  readonly children: ReactNode;
}

/** The card about what the jurors are asked: the question is its title, or its first text when it is long. */
export function QuestionCard({ file, shown, title, live = false, headingRef, children }: QuestionCardProps) {
  const question = shown === undefined ? undefined : caseQuestion(shown);
  const isLoading = file.status === "loading" && shown === undefined;
  const isTitle = question !== undefined && question.length <= LONGEST_TITLE;
  const label = (
    <span
      className={cn(
        live && isTitle ? "text-klerosUIComponentsLightPurple" : "text-klerosUIComponentsSecondaryText",
        "block text-sm font-normal",
      )}
    >
      {QUESTION}
    </span>
  );
  return (
    <CardFrame
      live={live}
      icon={<StrokeIcon name="ballot" />}
      head={
        <div className="min-w-0 flex-1 px-4 py-3 sm:self-center sm:pl-0">
          {isLoading && <TitleSkeleton />}
          {(!isLoading || headingRef !== undefined) && (
            <h2
              ref={headingRef}
              tabIndex={headingRef === undefined ? undefined : -1}
              className={cn(
                "text-lg font-semibold text-pretty wrap-anywhere",
                live && "text-klerosUIComponentsLightPurple",
                isLoading && "sr-only",
              )}
            >
              {isTitle && label}
              {isTitle ? question : title}
            </h2>
          )}
        </div>
      }
    >
      {question !== undefined && !isTitle && (
        <p className="text-base wrap-anywhere">
          {label}
          {question}
        </p>
      )}
      {children}
    </CardFrame>
  );
}
