import { E18 } from "../../core/testing/staking-fixture.ts";

/** `whole` tokens plus `wei`, in wei. */
export const pnk = (whole: bigint, wei = 0n) => whole * E18 + wei;

/**
 * `words` as the page renders them: a no-break space between each amount and its unit. The rule for test strings that
 * hold an amount and its unit: a getByText or findByText string keeps plain spaces, because its default normalizer folds
 * the node's no-break space into one; a raw comparison (textContent, a message, an accessible name or description) goes
 * through this, or writes the \u00A0 escape, because nothing folds it there.
 */
export const rendered = (words: string) => words.replace(/(\d) ((?:st)?PNK)\b/g, "$1\u00A0$2");
