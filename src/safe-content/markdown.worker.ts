// The Markdown worker: parsing runs here, off the page's main thread, so a slow text never holds the page.
// Started by formatQueue.ts as a module worker from this same-origin file, under the app's `script-src 'self'`.
import type { FormatRequest } from "./formatProtocol.ts";
import { formatMarkdown } from "./markdownParse.ts";

self.onmessage = (event: MessageEvent<FormatRequest>) => {
  const { id, text } = event.data;
  const answer = formatMarkdown(id, text);
  try {
    self.postMessage(answer);
  } catch {
    // A tree the browser cannot copy to the page: the text shows unformatted.
    self.postMessage({ id, failed: true });
  }
};
