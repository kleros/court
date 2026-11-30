import { Button } from "@kleros/ui-components-library";
import { CourtLogo } from "../CourtLogo/index.ts";
import { FrameLayout } from "../FrameLayout/index.ts";
import { LiveNotice } from "../LiveNotice/index.ts";
import { ScreenPage } from "../ScreenPage/index.ts";

export interface CrashScreenProps {
  /** Loads the page again: the user's way out after a crash. */
  onReload: () => void;
}

/**
 * What the app shows when it crashed: the ground, the logo, a fixed sentence and Reload. It needs nothing the crash may
 * have taken (no router, theme store or wallet), and it never shows the error's text.
 */
export function CrashScreen({ onReload }: Readonly<CrashScreenProps>) {
  return (
    <FrameLayout
      header={
        <div className="mx-auto flex h-18 w-full max-w-6xl items-center px-4">
          <span role="img" aria-label="Kleros Court">
            <CourtLogo />
          </span>
        </div>
      }
    >
      <ScreenPage>
        <LiveNotice
          variant="error"
          title="Something went wrong"
          msg="Kleros Court stopped working on this page. Reload it to try again."
        />
        <div>
          <Button text="Reload" onPress={onReload} />
        </div>
      </ScreenPage>
    </FrameLayout>
  );
}
