import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import crystal from "./crystal.svg";
import { TokenLogo, type TokenLogoProps } from "./index.ts";
import stBadge from "./stBadge.svg";

/** The pictures the logo is made of, back to front. */
const pictures = (token: TokenLogoProps["token"]) =>
  [...render(<TokenLogo token={token} />).container.querySelectorAll("img")].map((img) => img.getAttribute("src"));

describe("TokenLogo", () => {
  it("is the crystal for PNK and the same crystal under the st badge for stPNK", () => {
    expect(pictures("PNK")).toEqual([crystal]);
    expect(pictures("stPNK")).toEqual([crystal, stBadge]);
  });

  it("is 32 px, with the badge laid over the whole crystal", () => {
    const { container } = render(<TokenLogo token="stPNK" />);
    const badge = container.querySelector(`img[src="${stBadge}"]`);
    expect([...(badge?.classList ?? [])]).toEqual(expect.arrayContaining(["absolute", "inset-0", "size-full"]));
    expect([...(badge?.parentElement?.classList ?? [])]).toEqual(expect.arrayContaining(["relative", "size-8"]));
  });

  it("is decorative: the token's name stands beside it", () => {
    const { queryByRole, container } = render(<TokenLogo token="stPNK" />);
    expect(queryByRole("img")).toBeNull();
    expect(container.textContent).toBe("");
  });
});
