import { CAPS_LABEL } from "../ui/index.ts";

export function SiteFooter() {
  return (
    <footer className="mt-auto flex min-h-16 items-center">
      <div className="mx-auto flex w-full max-w-6xl justify-center px-4">
        <p className={CAPS_LABEL}>Kleros Court</p>
      </div>
    </footer>
  );
}
