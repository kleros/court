/**
 * The library's stylesheet hides a loading Button's text with `.invisible` (visibility: hidden), which takes the text's
 * words out of the button's name. jsdom applies no rule inside that stylesheet's layers: the test adds this one rule.
 */
export function hideLoadingText() {
  const style = document.createElement("style");
  style.textContent = ".invisible { visibility: hidden; }";
  document.head.append(style);
  return style;
}

/** The buttons whose own text, shown or hidden, is `text`: found by it, not by their names. */
export const withText = (buttons: HTMLElement[], text: string) =>
  buttons.filter((button) => button.querySelector(".button-text")?.textContent === text);

/**
 * The button shows busy: its text has the library's `invisible` class. Needs no hideLoadingText(). Reads the text only;
 * isReady checks the whole button.
 */
export const isBusy = (button: HTMLElement) =>
  button.querySelector(".button-text")?.classList.contains("invisible") === true;

/** No element in the button has `invisible`, the class the library puts on a loading button's text and icon. */
export const isReady = (button: HTMLElement) => button.querySelector(".invisible") === null;

/** The button's own text is hidden, as the library hides it while the button loads. */
export const textHidden = (button: HTMLElement) =>
  getComputedStyle(button.querySelector(".button-text") as Element).visibility === "hidden";
