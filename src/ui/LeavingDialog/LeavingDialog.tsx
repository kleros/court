import { Button, Modal } from "@kleros/ui-components-library";
import { addressParts, type LeavingWarning, type LeavingWarningProps } from "../../safe-content/index.ts";
import { SectionBar } from "../SectionBar/index.ts";
import { StrokeIcon } from "../StrokeIcon/index.ts";

export type LeavingDialogProps = LeavingWarningProps;

const TITLE = "You are leaving Kleros Court";

/** Why the link warns, as the dialog says it. */
const REASON: Record<LeavingWarning, string> = {
  site: "This link opens a site that Kleros does not run. Check the address before you continue.",
  mail: "This link opens your email app to write to this address.",
  phone: "This link opens your phone app to call this number.",
  "file-page":
    "This file opens as a web page. Anyone can upload files to this address, so it may not come from Kleros.",
  "file-unchecked":
    "We could not check what kind of file this is. Anyone can upload files to this address, so it may not come from Kleros.",
};

/**
 * The warning before a link in creator text leaves the court: core Modal with the Facet head, why it warns, the whole
 * address in its own block (wrapping anywhere, never cut, where it goes in semibold), then Cancel, which holds the
 * focus when it opens, and Continue. Cancel, Escape and a press outside close it with nothing opened. The address is
 * the URL parser's text, in which every non-ASCII character, direction marks included, is percent-encoded, so what it
 * shows is what opens.
 */
export function LeavingDialog({ href, warning, isOpen, onCancel, onContinue }: Readonly<LeavingDialogProps>) {
  const { before, where, after } = addressParts(href);
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      isDismissable
      fluid
      ariaLabel={TITLE}
      className="w-120"
    >
      <SectionBar icon={<StrokeIcon name="alert" />} title={TITLE} />
      <p className="px-4 py-3 text-base text-pretty sm:px-8 sm:py-4">{REASON[warning]}</p>
      <p className="bg-klerosUIComponentsLightBackground border-klerosUIComponentsStroke border-y px-4 py-3 text-base break-all sm:px-8 sm:py-4">
        {before}
        <b className="font-semibold">{where}</b>
        {after}
      </p>
      {/* On a phone the two buttons share the row equally. */}
      <div className="flex justify-end gap-2 p-4 sm:px-8 sm:pt-6 sm:pb-6">
        <Button variant="secondary" text="Cancel" autoFocus onPress={onCancel} className="max-sm:flex-1" />
        <Button text="Continue" onPress={onContinue} className="max-sm:flex-1" />
      </div>
    </Modal>
  );
}
