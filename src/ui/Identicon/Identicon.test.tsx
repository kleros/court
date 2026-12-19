import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Identicon, identiconPattern } from "./Identicon.tsx";

const A = "0x988b3a538b618c7a603e1c11ab82cd16dbe28069";
const B = "0x0000000000000000000000000000000000000001";

describe("the account picture", () => {
  it("is five rows of five cells, each row mirrored around its middle", () => {
    const { cells } = identiconPattern(A);
    expect(cells).toHaveLength(5);
    for (const row of cells) {
      expect(row).toHaveLength(5);
      expect(row[0]).toBe(row[4]);
      expect(row[1]).toBe(row[3]);
    }
  });

  it("draws this address as written out here: odd bytes 0-14 fill the left cells, bytes 15-19 sum to 700 for the colour", () => {
    // Bytes 98 8b 3a | 53 8b 61 | 8c 7a 60 | 3e 1c 11 | ab 82 cd; 700 % 4 = 0, the first fill.
    const o = true;
    const _ = false;
    expect(identiconPattern(A)).toEqual({
      cells: [
        [_, o, _, o, _],
        [o, o, o, o, o],
        [_, _, _, _, _],
        [_, _, o, _, _],
        [o, _, o, _, o],
      ],
      fill: "fill-klerosUIComponentsSecondaryPurple",
    });
  });

  it("renders those cells, in that fill, on a token background, hidden from assistive tech", () => {
    const { container } = render(<Identicon address={A} />);
    const svg = container.querySelector("svg") as SVGElement;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("class")).toContain("rounded-full");
    const cells = [...container.querySelectorAll('rect[width="1"]')].map(
      (cell) => `${cell.getAttribute("x") ?? ""},${cell.getAttribute("y") ?? ""}`,
    );
    expect(cells.sort()).toEqual(["1,0", "3,0", "0,1", "1,1", "2,1", "3,1", "4,1", "2,3", "0,4", "2,4", "4,4"].sort());
    for (const cell of container.querySelectorAll('rect[width="1"]'))
      expect(cell.getAttribute("class")).toBe("fill-klerosUIComponentsSecondaryPurple");
    expect(container.querySelector('rect[width="5"]')?.getAttribute("class")).toBe(
      "fill-klerosUIComponentsMediumPurple",
    );
  });

  it("is the same for one address in any letter case, and differs between addresses", () => {
    expect(identiconPattern(A)).toEqual(identiconPattern(A.toUpperCase().replace("0X", "0x")));
    expect(identiconPattern(A)).not.toEqual(identiconPattern(B));
  });

  it.each(["", "not an address", "0x12", "0x1"])("draws %j without throwing", (value) => {
    expect(() => render(<Identicon address={value} />)).not.toThrow();
  });
});
