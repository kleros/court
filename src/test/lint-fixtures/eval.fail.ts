// Code run from text in a shipped file: eval, a Function built from text, and a timer given text.
export const run = (code: string): unknown => eval(code);
export const build = (body: string) => new Function(body);
export const later = () => setTimeout("refresh()", 0);
