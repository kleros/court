import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether the media query matches: read during render, so the first paint already has the answer, and followed on each
 * change. The UI library has no media-query hook.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => {
        list.removeEventListener("change", onChange);
      };
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
