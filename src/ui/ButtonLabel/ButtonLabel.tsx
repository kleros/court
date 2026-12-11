export interface ButtonLabelProps {
  /** The press control's words, also passed as the Button's `text` (its accessible name). */
  label: string;
}

/**
 * A library Button's label as its children, so the whole label shows, wrapping inside the button, never cut: the
 * stock label never wraps (whitespace-pre). As children it also keeps the Button's name while it is loading.
 */
export function ButtonLabel({ label }: Readonly<ButtonLabelProps>) {
  return <span className="block leading-snug whitespace-normal wrap-anywhere">{label}</span>;
}
