// Test support only: the amount rule's cases, each with its id, input, how it reaches the field, the text it replaces,
// the verdict, the exact change in wei and the message ("none" = no message). Messages are the chain-1 form, which
// names PNK.

export interface AmountRuleCase {
  readonly id: string;
  readonly input: string;
  /** Typed, pasted, or the field cleared. */
  readonly how: "type" | "paste" | "clear";
  /** A text in the field before the input replaces it. */
  readonly before?: string;
  readonly verdict: "send" | "block";
  /** The exact signed change, for a case that sends. */
  readonly changeWei?: bigint;
  readonly message: string;
}

const COMMA = 'Don\'t use ",". Type 1.5 for one and a half, 1500 for one thousand five hundred.';
const SPACE = "Type the amount without spaces, as in 1500.5.";
const PARTIAL = 'Type a digit on both sides of ".", as in 0.5.';
const OTHER = 'Type only the digits 0 to 9, one "." for decimals, and "-" in front to unstake, as in 1500.5.';
const START_ZERO = 'Start with 0 only before ".", as in 0.5.';
const DECIMALS = "PNK amounts have at most 18 decimals.";

/** How a case's input reaches the field: typed unless `how` says otherwise, over `before` when set. */
interface Entry {
  readonly how?: AmountRuleCase["how"];
  readonly before?: string;
}

const reaches = ({ how = "type", before }: Entry) => ({ how, ...(before === undefined ? {} : { before }) });

const sends = (id: string, input: string, changeWei: bigint, entry: Entry = {}): AmountRuleCase => ({
  id,
  input,
  ...reaches(entry),
  verdict: "send",
  changeWei,
  message: "none",
});

const blocks = (id: string, input: string, message: string, entry: Entry = {}): AmountRuleCase => ({
  id,
  input,
  ...reaches(entry),
  verdict: "block",
  message,
});

export const AMOUNT_RULE_CASES: readonly AmountRuleCase[] = [
  sends("A01-18dec-1wei", "0.000000000000000001", 1n),
  sends("A02-18dec-whole", "1.123456789012345678", 1123456789012345678n),
  blocks("A03-19dec", "0.0000000000000000001", DECIMALS),
  blocks("A04-19th-zero", "0.1234567890123456780", DECIMALS),
  blocks("A05-minus", "-", "none"),
  blocks("A06-cleared", "", "none", { how: "clear" }),
  blocks("A07-minus-after-valid", "-", "none", { before: "500" }),
  blocks("A08-cleared-after-valid", "", "none", { how: "clear", before: "500" }),
  blocks("B01-comma-typed", "1,5", COMMA),
  blocks("B02-comma-1500,5", "1500,5", COMMA),
  blocks("B03-comma-grouped", "1,500", COMMA),
  blocks("B04-comma-grouped-dec", "1,500.5", COMMA),
  blocks("B05-comma-paste", "1,5", COMMA, { how: "paste" }),
  blocks("B06-two-dots", "1.500.000", 'Use "." only once, for decimals, as in 1500.5.'),
  blocks("B07-ddd-1", "1.500", "1.500 can mean 1.5 or 1500 PNK. Type 1.5 or 1500."),
  blocks("B08-ddd-12", "12.500", "12.500 can mean 12.5 or 12500 PNK. Type 12.5 or 12500."),
  blocks("B09-ddd-250", "250.125", "250.125 can mean 250.125 or 250125 PNK. Type 250.1250 or 250125."),
  blocks("C01-space-inner", "1 500", SPACE),
  blocks("C02-space-around", " 1 ", SPACE),
  blocks("C03-dot-lead", ".5", PARTIAL),
  blocks("C04-dot-trail", "1.", PARTIAL),
  sends("C05-3dec-zero-whole", "0.500", 500000000000000000n),
  sends("C06-3dec-large-whole", "1000.500", 1000500000000000000000n),
  sends("C07-trailing-zero-escape", "250.1250", 250125000000000000000n),
  blocks("C08-letter-e", "1e3", OTHER),
  blocks("C09-leading-zeros", "00012", "00012 can mean 0.0012 or 12 PNK. Type 0.0012 or 12."),
  sends("C10-two-decimals", "1.50", 1500000000000000000n),
  sends("C11-negative-decimal", "-1.5", -1500000000000000000n),
  blocks("C12-fullwidth", "１５", OTHER),
  sends("C13-paste-plain", "1500.5", 1500500000000000000000n, { how: "paste" }),
  blocks("C14-ddd-negative", "-1.500", "-1.500 can mean -1.5 or -1500 PNK. Type -1.5 or -1500."),
  blocks("D01-leading-zero-05", "05", "05 can mean 0.5 or 5 PNK. Type 0.5 or 5."),
  blocks("D02-leading-zero-01.5", "01.5", START_ZERO),
  blocks("D03-leading-zero-00.5", "00.5", START_ZERO),
  blocks("D04-19dec-whole-1", "1.0000000000000000000", DECIMALS),
  blocks("D05-too-large-2^128wei", "340282366920938463463.374607431768211456", "That amount is too large."),
  sends("P01-zero", "0", 0n),
  sends("P02-minus-zero", "-0", 0n),
  sends("P03-double-zero", "00", 0n),
];

/** The largest change the rule accepts (2^128 - 1 wei); it sends only on a stake of 0, so it has a world of its own. */
export const MAX_CASE: AmountRuleCase = sends(
  "P04-max-2^128-1wei",
  "340282366920938463463.374607431768211455",
  340282366920938463463374607431768211455n,
);
