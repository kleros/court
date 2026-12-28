import { cn } from "@kleros/ui-components-library/kit";
import { useEffect, useReducer, useState, type ComponentType, type KeyboardEvent, type MouseEvent } from "react";
import { checkFileType, fileTypeAnswer, type FileTypeAnswer } from "./fileTypeCheck.ts";
import { leavingRoute, type KlerosOrigins, type LeavingWarning } from "./linkPolicy.ts";
import type { LeavingLinkProps } from "./TextLink.tsx";

/** What the page's warning view gets: it shows the address and the reason, and reports which button was pressed. */
export interface LeavingWarningProps {
  /** The address that opens on Continue, exactly as shown. */
  readonly href: string;
  /** Why the link warns. */
  readonly warning: LeavingWarning;
  /** Whether the warning shows. */
  readonly isOpen: boolean;
  /** Cancel, Escape or a press outside: nothing opens. */
  readonly onCancel: () => void;
  /** Continue: the address opens. */
  readonly onContinue: () => void;
}

/** The icon is the page's to draw, among the children. */
export interface CreatorLinkProps extends Omit<LeavingLinkProps, "icon"> {
  /** The Kleros sites and file servers (routing's lists). */
  readonly origins: KlerosOrigins;
  /** The warning's view (the page's dialog); src/safe-content draws no app part of its own. */
  readonly Warning: ComponentType<LeavingWarningProps>;
}

/**
 * Opens `href` on Continue, in the press that asked for it, never after an await, which a browser may block: a web
 * address in a new tab with no opener and no referrer; a mailto or tel address handed to the browser, which gives it to
 * the mail or phone app and keeps the page.
 */
function openAddress(href: string): void {
  if (/^(?:mailto|tel):/.test(href)) {
    window.open(href, "_self");
    return;
  }
  // A link's own press: for a window.open under noreferrer WebKit sends a Referer header, an empty one.
  Object.assign(document.createElement("a"), { href, target: "_blank", rel: "noopener noreferrer" }).click();
}

/**
 * The file server's kept answer for `href` (checkFileType), asked for when the link is drawn; undefined while it is
 * out, and for no address. The link is drawn again when the answer arrives.
 */
function useFileType(href: string | undefined): FileTypeAnswer | undefined {
  const [, answered] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (href === undefined) return undefined;
    let drawn = true;
    void checkFileType(href).then(() => {
      if (drawn) answered();
    });
    return () => {
      drawn = false;
    };
  }, [href]);
  return href === undefined ? undefined : fileTypeAnswer(href);
}

/**
 * A link in creator text that leaves the court (SafeMarkdown's LeavingLink). linkPolicy's leavingRoute decides whether
 * an address opens directly, shows the warning, or depends on its file server's answer; the address opens directly
 * when fileTypeCheck classes that answer as `file` (not a page). A link that opens directly is a browser link
 * to a new tab with no opener and no referrer. Any other link, a file whose answer has not arrived included, has no
 * browser address (no `href`), so a middle press, Ctrl or Cmd with a press, and "open in new tab" open nothing; a press
 * or Enter shows the warning, whose Continue opens the address.
 * Both are one element whose attributes change, so a link that holds the focus keeps it when the answer arrives, and
 * the warning gives it back on Cancel. A warning belongs to the address it was opened for: it closes, with nothing
 * opened, when the link's address changes.
 */
export function CreatorLink({ href, children, className, title, origins, Warning }: Readonly<CreatorLinkProps>) {
  const route = leavingRoute(href, origins);
  const answer = useFileType(route.kind === "check" ? href : undefined);
  const [shown, setShown] = useState<{ readonly href: string; readonly warning: LeavingWarning } | undefined>();
  if (shown !== undefined && shown.href !== href) setShown(undefined);
  const warning: LeavingWarning =
    route.kind === "warn" ? route.warning : answer === "page" ? "file-page" : "file-unchecked";
  const opensDirectly = route.kind === "open" || answer === "file";
  const press = () => {
    setShown({ href, warning });
  };
  const link = opensDirectly
    ? { href, target: "_blank", rel: "noopener noreferrer", className }
    : {
        role: "link",
        tabIndex: 0,
        className: cn("cursor-pointer", className),
        onClick: (event: MouseEvent) => {
          // Inside a link that opens directly, the press would also open that one.
          event.preventDefault();
          press();
        },
        onAuxClick: (event: MouseEvent) => {
          // The same for a middle press.
          event.preventDefault();
        },
        onKeyDown: (event: KeyboardEvent) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          press();
        },
      };
  return (
    <>
      <a {...link} title={title}>
        {children}
      </a>
      {shown?.href === href && (
        <Warning
          href={shown.href}
          warning={shown.warning}
          isOpen
          onCancel={() => {
            setShown(undefined);
          }}
          onContinue={() => {
            setShown(undefined);
            openAddress(shown.href);
          }}
        />
      )}
    </>
  );
}
