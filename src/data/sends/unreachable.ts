/**
 * The default of a switch that names every case: a value with no case fails the build here, so a call at run time
 * means a value outside its type.
 */
export function unreachable(value: never): never {
  throw new Error(`Unhandled case ${String(value)}`);
}
