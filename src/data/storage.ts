/**
 * The browser's localStorage, or undefined when the browser denies it. Passed to core as it is, unwrapped and
 * unprefixed, so core reads and writes the keys returning users already hold. No probe write: core absorbs storage that
 * throws on use; only an accessor that throws is something core cannot see.
 */
export function browserStorage(): Storage | undefined {
  try {
    return window.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}
