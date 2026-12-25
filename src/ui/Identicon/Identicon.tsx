import { cn } from "@kleros/ui-components-library/kit";

/**
 * The cell colours, one per picture, all theme tokens so the picture follows light and dark mode. Each keeps at least
 * 3:1 against the MediumPurple background in both themes, so the cells read in either; the purples darker than that
 * background in dark mode do not.
 */
const IDENTICON_FILLS = [
  "fill-klerosUIComponentsSecondaryPurple",
  "fill-klerosUIComponentsPrimaryBlue",
  "fill-klerosUIComponentsSecondaryBlue",
  "fill-klerosUIComponentsSuccess",
] as const;

const GRID = 5;
/** Columns drawn from the bytes; the last two mirror the first two. */
const HALF = 3;
const HEX = /^0x[0-9a-f]+$/;

/** The address's bytes: its hex digits when it is hex (an odd count gets a leading zero), else its UTF-8 bytes. */
function seedBytes(address: string): readonly number[] {
  const value = address.toLowerCase();
  if (!HEX.test(value)) return [...new TextEncoder().encode(value)];
  const digits = value.length % 2 === 0 ? value.slice(2) : `0${value.slice(2)}`;
  return Array.from({ length: digits.length / 2 }, (_, index) =>
    Number.parseInt(digits.slice(index * 2, index * 2 + 2), 16),
  );
}

export interface IdenticonPattern {
  /** Five rows of five cells, each row mirrored around its middle cell; true = filled. */
  readonly cells: readonly (readonly boolean[])[];
  readonly fill: (typeof IDENTICON_FILLS)[number];
}

/**
 * The picture of an address: cell (row, column) of the left three columns is filled when byte `row * 3 + column` is
 * odd, and the colour is picked by the sum of the bytes after the first 15. Any string gives a picture; one address in
 * any letter case gives one picture.
 */
export function identiconPattern(address: string): IdenticonPattern {
  const bytes = seedBytes(address);
  const byteAt = (position: number) => (bytes.length === 0 ? 0 : (bytes[position % bytes.length] ?? 0));
  const cells = Array.from({ length: GRID }, (_, row) => {
    const half = Array.from({ length: HALF }, (_, column) => byteAt(row * HALF + column) % 2 === 1);
    return [...half, ...half.slice(0, HALF - 1).reverse()];
  });
  let seed = 0;
  for (let position = GRID * HALF; position < Math.max(bytes.length, GRID * HALF + 1); position += 1)
    seed += byteAt(position);
  return { cells, fill: IDENTICON_FILLS[seed % IDENTICON_FILLS.length] ?? IDENTICON_FILLS[0] };
}

export interface IdenticonProps {
  /** The account's address. */
  address: string;
  /** Extra classes, merged last. */
  className?: string;
}

/** The account's picture, 20 px and round, decorative: the address shown beside it names the account. */
export function Identicon({ address, className }: Readonly<IdenticonProps>) {
  const { cells, fill } = identiconPattern(address);
  return (
    <svg
      viewBox="0 0 5 5"
      aria-hidden="true"
      focusable="false"
      shapeRendering="crispEdges"
      className={cn("size-5 shrink-0 rounded-full", className)}
    >
      <rect width="5" height="5" className="fill-klerosUIComponentsMediumPurple" />
      {cells.flatMap((row, y) =>
        row.flatMap((filled, x) =>
          filled ? [<rect key={`${String(x)}-${String(y)}`} x={x} y={y} width="1" height="1" className={fill} />] : [],
        ),
      )}
    </svg>
  );
}
