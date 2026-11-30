// Code run from text in a shipped file: eval, a Function built from text, and a timer given text.
export const run = (code: string): unknown => eval(code); // NOSONAR: the lint rule under test must reject this
export const build = (body: string) => new Function(body); // NOSONAR: the lint rule under test must reject this
export const later = () => setTimeout("refresh()", 0);
