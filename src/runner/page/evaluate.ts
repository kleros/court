/**
 * The one place that evaluates text, only ever inside the runner page.
 *
 * An indirect eval, so the text runs in the global scope as a page's own script does. One evaluation for the text and the
 * call, because a script may declare its entry point with `const`, which no other evaluation sees. The new line ends a
 * last `//` comment.
 */
export const evaluate = (text: string): unknown => (0, eval)(`${text}\n;getMetaEvidence();`);
