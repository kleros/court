// HTML written into the page as text, each way the DOM and React offer.
export const props = { dangerouslySetInnerHTML: { __html: "<b>x</b>" } };
export function write(element: Element, html: string) {
  element.innerHTML = html;
  element.outerHTML = html;
  element.insertAdjacentHTML("beforeend", html);
  document.write(html);
}
