import React from "react";
import ReactDOM from "react-dom";
import { act, Simulate } from "react-dom/test-utils";
import Attachment from "./attachment";

const CID = "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o";

let container;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  ReactDOM.unmountComponentAtNode(container);
  container.remove();
});

const render = (props) =>
  act(() => {
    ReactDOM.render(<Attachment {...props} />, container);
  });

describe("Attachment", () => {
  it("links a content-addressed file to the gateway", () => {
    render({ URI: `/ipfs/${CID}/a.pdf` });
    expect(container.querySelector("a").getAttribute("href")).toBe(`https://cdn.kleros.link/ipfs/${CID}/a.pdf`);
  });

  it.each([[42], [{ uri: "x" }], [["x"]], [true], ["   "]])(
    "renders a stored URI of %p as empty without throwing",
    (URI) => {
      render({ URI });
      expect(container.innerHTML).toBe("");
    }
  );

  it("shows only the first 120 characters of a refused URI and puts it in no attribute", () => {
    jest.useFakeTimers();
    try {
      const URI = `https://evil.example/${"a".repeat(5000)}`;
      render({ URI });
      act(() => {
        Simulate.mouseEnter(container.querySelector("span"));
        jest.runAllTimers();
      });
      expect(document.body.textContent).toContain(`"${URI.slice(0, 120)}…"`);
      expect(document.body.textContent).not.toContain(URI.slice(0, 121));
      const attributes = [...document.body.querySelectorAll("*")].flatMap((el) =>
        [...el.attributes].map((a) => a.value)
      );
      expect(attributes.some((value) => value.includes(URI.slice(0, 121)))).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows a short refused URI in full", () => {
    jest.useFakeTimers();
    try {
      render({ URI: "https://evil.example/a.pdf" });
      act(() => {
        Simulate.mouseEnter(container.querySelector("span"));
        jest.runAllTimers();
      });
      expect(document.body.textContent).toContain('"https://evil.example/a.pdf"');
    } finally {
      jest.useRealTimers();
    }
  });
});
