import React from "react";
import { TextDecoder } from "util";
import ReactDOM from "react-dom";
import { act } from "react-dom/test-utils";
import { Modal } from "antd";
import Markdown from "./markdown";
import { loadCheckedImage } from "../utils/image-guard";

jest.mock("../utils/image-guard", () => ({
  ...jest.requireActual("../utils/image-guard"),
  loadCheckedImage: jest.fn(),
}));

//jsdom under Jest 23 has no TextDecoder or IntersectionObserver.
global.TextDecoder = global.TextDecoder || TextDecoder;

const CID = "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o";
const GATEWAY_URL = `https://cdn.kleros.link/ipfs/${CID}/a.png`;
const OUTSIDE_URL = "https://evil.example/a.png";

let container;

const render = async (source) => {
  await act(async () => {
    ReactDOM.render(<Markdown source={source} />, container);
  });
};

const imageSources = () => [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  loadCheckedImage.mockReset();
  URL.revokeObjectURL = jest.fn();
});

afterEach(() => {
  ReactDOM.unmountComponentAtNode(container);
  container.remove();
  delete URL.revokeObjectURL;
  jest.restoreAllMocks();
});

describe("Markdown images on the IPFS gateway", () => {
  it("shows the gateway URL only after the check passes", async () => {
    let pass;
    loadCheckedImage.mockReturnValue(new Promise((resolve) => (pass = resolve)));
    await render(`![logo](/ipfs/${CID}/a.png)`);
    expect(loadCheckedImage).toHaveBeenCalledWith(GATEWAY_URL, expect.anything());
    expect(imageSources()).toEqual([]);
    await act(async () => pass(GATEWAY_URL));
    expect(imageSources()).toEqual([GATEWAY_URL]);
  });

  it("shows a notice and a link when the check fails", async () => {
    loadCheckedImage.mockResolvedValue(null);
    await render(`![logo](ipfs://${CID}/a.png)`);
    expect(imageSources()).toEqual([]);
    expect(container.textContent).toContain("Image could not be shown");
    expect(container.querySelector("a").getAttribute("href")).toBe(GATEWAY_URL);
    expect(container.querySelector("a").getAttribute("rel")).toContain("noopener");
  });

  it("checks reference-style images the same way", async () => {
    loadCheckedImage.mockResolvedValue(GATEWAY_URL);
    await render(`![logo][ref]\n\n[ref]: /ipfs/${CID}/a.png`);
    expect(loadCheckedImage).toHaveBeenCalledWith(GATEWAY_URL, expect.anything());
    expect(imageSources()).toEqual([GATEWAY_URL]);
  });

  it("does not revoke a gateway URL", async () => {
    loadCheckedImage.mockResolvedValue(GATEWAY_URL);
    await render(`![logo](/ipfs/${CID}/a.png)`);
    act(() => {
      ReactDOM.unmountComponentAtNode(container);
    });
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });
});

describe("Markdown images on other https servers", () => {
  it("shows the checked blob URL when the check passes, and revokes it on unmount", async () => {
    loadCheckedImage.mockResolvedValue("blob:checked");
    await render(`![x](${OUTSIDE_URL})`);
    expect(loadCheckedImage).toHaveBeenCalledWith(OUTSIDE_URL, expect.anything());
    expect(imageSources()).toEqual(["blob:checked"]);
    act(() => {
      ReactDOM.unmountComponentAtNode(container);
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:checked");
  });

  it("shows a placeholder and no image when the check fails", async () => {
    loadCheckedImage.mockResolvedValue(null);
    await render(`![x](${OUTSIDE_URL})`);
    expect(imageSources()).toEqual([]);
    expect(container.textContent).toContain("Image from evil.example");
  });

  it("does the same for reference-style images", async () => {
    loadCheckedImage.mockResolvedValue(null);
    await render(`![x][ref]\n\n[ref]: ${OUTSIDE_URL}`);
    expect(loadCheckedImage).toHaveBeenCalledWith(OUTSIDE_URL, expect.anything());
    expect(imageSources()).toEqual([]);
    expect(container.textContent).toContain("Image from evil.example");
  });

  it("asks for confirmation before opening the image in a new tab", async () => {
    loadCheckedImage.mockResolvedValue(null);
    const confirm = jest.spyOn(Modal, "confirm").mockImplementation(() => {});
    const open = jest.spyOn(window, "open").mockImplementation(() => null);
    await render(`![x](${OUTSIDE_URL})`);
    act(() => {
      container.querySelector("button").click();
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    confirm.mock.calls[0][0].onOk();
    expect(open).toHaveBeenCalledWith(OUTSIDE_URL, "_blank", "noopener,noreferrer");
  });

  it("revokes a blob URL that arrives after unmount", async () => {
    let pass;
    loadCheckedImage.mockReturnValue(new Promise((resolve) => (pass = resolve)));
    await render(`![x](${OUTSIDE_URL})`);
    act(() => {
      ReactDOM.unmountComponentAtNode(container);
    });
    await act(async () => pass("blob:late"));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:late");
  });
});

describe("Lazy start", () => {
  let observers;

  beforeEach(() => {
    observers = [];
    window.IntersectionObserver = jest.fn(function (callback, options) {
      this.options = options;
      this.observe = jest.fn();
      this.disconnect = jest.fn();
      this.enter = () => act(() => callback([{ isIntersecting: true }]));
      observers.push(this);
    });
  });

  afterEach(() => {
    delete window.IntersectionObserver;
  });

  it("starts the check only once the image is within 200px of the viewport", async () => {
    loadCheckedImage.mockResolvedValue(GATEWAY_URL);
    await render(`![logo](/ipfs/${CID}/a.png)`);
    expect(loadCheckedImage).not.toHaveBeenCalled();
    expect(observers).toHaveLength(1);
    expect(observers[0].options).toEqual({ rootMargin: "200px" });
    await act(async () => observers[0].enter());
    expect(loadCheckedImage).toHaveBeenCalledWith(GATEWAY_URL, expect.anything());
    expect(observers[0].disconnect).toHaveBeenCalled();
    expect(imageSources()).toEqual([GATEWAY_URL]);
  });

  it("aborts the check when the image leaves the page", async () => {
    loadCheckedImage.mockReturnValue(new Promise(() => {}));
    await render(`![logo](/ipfs/${CID}/a.png)`);
    await act(async () => observers[0].enter());
    const { signal } = loadCheckedImage.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    act(() => {
      ReactDOM.unmountComponentAtNode(container);
    });
    expect(signal.aborted).toBe(true);
  });
});

describe("Markdown data: images", () => {
  it("shows a base64 image that passes the size check", async () => {
    const png = Buffer.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      0x49,
      0x48,
      0x44,
      0x52,
      0,
      0,
      0,
      64,
      0,
      0,
      0,
      64,
    ]).toString("base64");
    await render(`![x](data:image/png;base64,${png})`);
    expect(imageSources()).toEqual([`data:image/png;base64,${png}`]);
    expect(loadCheckedImage).not.toHaveBeenCalled();
  });

  it("does not show a base64 image that declares an oversized canvas", async () => {
    const png = Buffer.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      0x49,
      0x48,
      0x44,
      0x52,
      0,
      0,
      0xea,
      0x60,
      0,
      0,
      0xea,
      0x60,
    ]).toString("base64");
    await render(`![x](data:image/png;base64,${png})`);
    expect(imageSources()).toEqual([]);
    expect(container.textContent).toContain("Image not shown");
  });
});

describe("Markdown images that are not https", () => {
  it("shows no image, no click-through and fetches nothing", async () => {
    await render("![x](javascript:alert(1)) ![y](http://evil.example/a.png) ![z](data:image/png;base64,AAAA)");
    expect(imageSources()).toEqual([]);
    expect(container.querySelector("button")).toBeNull();
    expect(loadCheckedImage).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Image not shown");
  });
});
