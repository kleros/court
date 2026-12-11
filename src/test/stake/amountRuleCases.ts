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

export const AMOUNT_RULE_CASES: readonly AmountRuleCase[] = [
  { id: "A01-18dec-1wei", input: "0.000000000000000001", how: "type", verdict: "send", changeWei: 1n, message: "none" },
  {
    id: "A02-18dec-whole",
    input: "1.123456789012345678",
    how: "type",
    verdict: "send",
    changeWei: 1123456789012345678n,
    message: "none",
  },
  {
    id: "A03-19dec",
    input: "0.0000000000000000001",
    how: "type",
    verdict: "block",
    message: "PNK amounts have at most 18 decimals.",
  },
  {
    id: "A04-19th-zero",
    input: "0.1234567890123456780",
    how: "type",
    verdict: "block",
    message: "PNK amounts have at most 18 decimals.",
  },
  { id: "A05-minus", input: "-", how: "type", verdict: "block", message: "none" },
  { id: "A06-cleared", input: "", how: "clear", verdict: "block", message: "none" },
  { id: "A07-minus-after-valid", input: "-", how: "type", before: "500", verdict: "block", message: "none" },
  { id: "A08-cleared-after-valid", input: "", how: "clear", before: "500", verdict: "block", message: "none" },
  {
    id: "B01-comma-typed",
    input: "1,5",
    how: "type",
    verdict: "block",
    message: 'Don\'t use ",". Type 1.5 for one and a half, 1500 for one thousand five hundred.',
  },
  {
    id: "B02-comma-1500,5",
    input: "1500,5",
    how: "type",
    verdict: "block",
    message: 'Don\'t use ",". Type 1.5 for one and a half, 1500 for one thousand five hundred.',
  },
  {
    id: "B03-comma-grouped",
    input: "1,500",
    how: "type",
    verdict: "block",
    message: 'Don\'t use ",". Type 1.5 for one and a half, 1500 for one thousand five hundred.',
  },
  {
    id: "B04-comma-grouped-dec",
    input: "1,500.5",
    how: "type",
    verdict: "block",
    message: 'Don\'t use ",". Type 1.5 for one and a half, 1500 for one thousand five hundred.',
  },
  {
    id: "B05-comma-paste",
    input: "1,5",
    how: "paste",
    verdict: "block",
    message: 'Don\'t use ",". Type 1.5 for one and a half, 1500 for one thousand five hundred.',
  },
  {
    id: "B06-two-dots",
    input: "1.500.000",
    how: "type",
    verdict: "block",
    message: 'Use "." only once, for decimals, as in 1500.5.',
  },
  {
    id: "B07-ddd-1",
    input: "1.500",
    how: "type",
    verdict: "block",
    message: "1.500 can mean 1.5 or 1500 PNK. Type 1.5 or 1500.",
  },
  {
    id: "B08-ddd-12",
    input: "12.500",
    how: "type",
    verdict: "block",
    message: "12.500 can mean 12.5 or 12500 PNK. Type 12.5 or 12500.",
  },
  {
    id: "B09-ddd-250",
    input: "250.125",
    how: "type",
    verdict: "block",
    message: "250.125 can mean 250.125 or 250125 PNK. Type 250.1250 or 250125.",
  },
  {
    id: "C01-space-inner",
    input: "1 500",
    how: "type",
    verdict: "block",
    message: "Type the amount without spaces, as in 1500.5.",
  },
  {
    id: "C02-space-around",
    input: " 1 ",
    how: "type",
    verdict: "block",
    message: "Type the amount without spaces, as in 1500.5.",
  },
  {
    id: "C03-dot-lead",
    input: ".5",
    how: "type",
    verdict: "block",
    message: 'Type a digit on both sides of ".", as in 0.5.',
  },
  {
    id: "C04-dot-trail",
    input: "1.",
    how: "type",
    verdict: "block",
    message: 'Type a digit on both sides of ".", as in 0.5.',
  },
  {
    id: "C05-3dec-zero-whole",
    input: "0.500",
    how: "type",
    verdict: "send",
    changeWei: 500000000000000000n,
    message: "none",
  },
  {
    id: "C06-3dec-large-whole",
    input: "1000.500",
    how: "type",
    verdict: "send",
    changeWei: 1000500000000000000000n,
    message: "none",
  },
  {
    id: "C07-trailing-zero-escape",
    input: "250.1250",
    how: "type",
    verdict: "send",
    changeWei: 250125000000000000000n,
    message: "none",
  },
  {
    id: "C08-letter-e",
    input: "1e3",
    how: "type",
    verdict: "block",
    message: 'Type only the digits 0 to 9, one "." for decimals, and "-" in front to unstake, as in 1500.5.',
  },
  {
    id: "C09-leading-zeros",
    input: "00012",
    how: "type",
    verdict: "block",
    message: "00012 can mean 0.0012 or 12 PNK. Type 0.0012 or 12.",
  },
  {
    id: "C10-two-decimals",
    input: "1.50",
    how: "type",
    verdict: "send",
    changeWei: 1500000000000000000n,
    message: "none",
  },
  {
    id: "C11-negative-decimal",
    input: "-1.5",
    how: "type",
    verdict: "send",
    changeWei: -1500000000000000000n,
    message: "none",
  },
  {
    id: "C12-fullwidth",
    input: "１５",
    how: "type",
    verdict: "block",
    message: 'Type only the digits 0 to 9, one "." for decimals, and "-" in front to unstake, as in 1500.5.',
  },
  {
    id: "C13-paste-plain",
    input: "1500.5",
    how: "paste",
    verdict: "send",
    changeWei: 1500500000000000000000n,
    message: "none",
  },
  {
    id: "C14-ddd-negative",
    input: "-1.500",
    how: "type",
    verdict: "block",
    message: "-1.500 can mean -1.5 or -1500 PNK. Type -1.5 or -1500.",
  },
  {
    id: "D01-leading-zero-05",
    input: "05",
    how: "type",
    verdict: "block",
    message: "05 can mean 0.5 or 5 PNK. Type 0.5 or 5.",
  },
  {
    id: "D02-leading-zero-01.5",
    input: "01.5",
    how: "type",
    verdict: "block",
    message: 'Start with 0 only before ".", as in 0.5.',
  },
  {
    id: "D03-leading-zero-00.5",
    input: "00.5",
    how: "type",
    verdict: "block",
    message: 'Start with 0 only before ".", as in 0.5.',
  },
  {
    id: "D04-19dec-whole-1",
    input: "1.0000000000000000000",
    how: "type",
    verdict: "block",
    message: "PNK amounts have at most 18 decimals.",
  },
  {
    id: "D05-too-large-2^128wei",
    input: "340282366920938463463.374607431768211456",
    how: "type",
    verdict: "block",
    message: "That amount is too large.",
  },
  { id: "P01-zero", input: "0", how: "type", verdict: "send", changeWei: 0n, message: "none" },
  { id: "P02-minus-zero", input: "-0", how: "type", verdict: "send", changeWei: 0n, message: "none" },
  { id: "P03-double-zero", input: "00", how: "type", verdict: "send", changeWei: 0n, message: "none" },
];

/** The largest change the rule accepts (2^128 - 1 wei); it sends only on a stake of 0, so it has a world of its own. */
export const MAX_CASE: AmountRuleCase = {
  id: "P04-max-2^128-1wei",
  input: "340282366920938463463.374607431768211455",
  how: "type",
  verdict: "send",
  changeWei: 340282366920938463463374607431768211455n,
  message: "none",
};
