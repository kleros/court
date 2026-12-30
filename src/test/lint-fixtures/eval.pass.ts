// A timer given a function.
export const later = (run: () => void) => setTimeout(run, 0);
