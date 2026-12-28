import { cn } from "@kleros/ui-components-library/kit";
import type { ComponentType } from "react";
import { isContentAddressed, isSafeNavigationUrl, toHttpUrl } from "../core/index.ts";
import { courtConfig } from "../env.ts";
import type { TextLinks } from "./TextLink.tsx";

/** The icon of a file's type; `link` stands for every type without its own. */
type FileIcon = "pdf" | "document" | "image" | "video" | "link";

const ICON_OF: ReadonlyMap<string, FileIcon> = new Map([
  ["pdf", "pdf"],
  ...["txt", "md", "csv", "json", "rtf", "doc", "docx", "odt"].map((type) => [type, "document"] as const),
  ...["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].map((type) => [type, "image"] as const),
  ...["mp4", "webm", "mov", "ogv", "avi", "mkv"].map((type) => [type, "video"] as const),
]);

/** The icon by the type the case names ("pdf" or ".pdf"), or by the address' extension when it names none. */
function iconOf(uri: string, fileType: string | undefined): FileIcon {
  const extension = (fileType || uri.replace(/[?#].*$/s, "")).split(".").at(-1) ?? "";
  return ICON_OF.get(extension.toLowerCase()) ?? "link";
}

/** The longest part of a refused address that is shown. */
const SHOWN_LENGTH = 120;

interface AttachmentProps {
  /** The file's address as the creator wrote it; not blank. */
  readonly uri: string;
  /** The file's type as the creator named it. It picks the icon only: how the file opens is LeavingLink's to decide. */
  readonly fileType?: string;
  readonly label: string;
  /** Only the icon shows; the label names it to a screen reader. */
  readonly labelHidden?: boolean;
  /** The page's link policy, as SafeMarkdown takes it. */
  readonly LeavingLink: TextLinks["LeavingLink"];
  /** Draws an icon by its name; src/safe-content draws no app part of its own. */
  readonly Icon: ComponentType<{ readonly name: FileIcon; readonly className: string }>;
}

/**
 * A file of a case, never drawn in the page: one link over its label and its icon. An address that is not a file on the
 * file server by its content id is not a link: the label and the icon are greyed, and a sentence names the address.
 */
export function Attachment({ uri, fileType, label, labelHidden = false, LeavingLink, Icon }: AttachmentProps) {
  const address = toHttpUrl(courtConfig, uri);
  const accepted = address !== undefined && isContentAddressed(uri) && isSafeNavigationUrl(address);
  const content = (
    <>
      <span className={cn(labelHidden && "sr-only")}>{label}</span>
      <span
        className={cn(
          "border-klerosUIComponentsStroke rounded-base flex size-10 flex-none items-center justify-center border",
          !accepted && "bg-klerosUIComponentsLightGrey",
        )}
      >
        <Icon name={iconOf(uri, fileType)} className="size-5" />
      </span>
    </>
  );
  if (accepted)
    return (
      <LeavingLink
        href={new URL(address).href}
        className="text-klerosUIComponentsPrimaryBlue focus-visible:outline-klerosUIComponentsPrimaryBlue inline-flex items-center gap-3 text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {content}
      </LeavingLink>
    );
  return (
    <div className="flex flex-col gap-x-4 gap-y-2 sm:flex-row sm:items-center">
      <span className="text-klerosUIComponentsSecondaryText inline-flex flex-none items-center gap-3 text-sm font-semibold opacity-60">
        {content}
      </span>
      <span className="text-base wrap-anywhere">
        This file link was not accepted: “
        <bdi>{uri.length > SHOWN_LENGTH ? `${uri.slice(0, SHOWN_LENGTH)}…` : uri}</bdi>”
      </span>
    </div>
  );
}
