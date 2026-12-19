// Core's own names that look like browser globals: a parameter called location, a local called window; and fetch.
export function search(location: { readonly search: string }): string {
  return location.search;
}

export function last(windows: readonly number[]): number | undefined {
  const window = windows.at(-1);
  return window;
}

export const load = (url: string) => fetch(url);
