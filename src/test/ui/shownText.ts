/** What an element shows, its parts joined by "|"; the words of its buttons and of its announcements are left out. */
export function shownText(element: HTMLElement): string {
  const shown = element.cloneNode(true) as HTMLElement;
  for (const other of shown.querySelectorAll("button, [role=alert]")) other.remove();
  const walker = document.createTreeWalker(shown, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) parts.push((walker.currentNode.textContent ?? "").replaceAll("\u00A0", " ").trim());
  return parts.filter((part) => part !== "").join("|");
}
