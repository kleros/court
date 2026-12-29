/** Every attribute's value of an element and of what is in it: the error reporter's click trail keeps some of them. */
export const attributesOf = (element: Element): string[] =>
  [element, ...element.querySelectorAll("*")].flatMap((each) => [...each.attributes].map(({ value }) => value));

/**
 * What an element and what is in it are named with beside their text, each once: the click trail keeps these. An id
 * that React made says nothing and is left out.
 */
export const namesOf = (element: Element): string[] =>
  [
    ...new Set(
      [element, ...element.querySelectorAll("*")].flatMap((each) =>
        ["aria-label", "title", "name", "alt", "id"].map((name) => each.getAttribute(name) ?? ""),
      ),
    ),
  ].filter((value) => !/^((react-aria-)?:r\w+:)?$/.test(value));
