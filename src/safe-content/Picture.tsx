import { cn } from "@kleros/ui-components-library/kit";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { OUTLINED_LINK } from "./classes.ts";
import { PICTURE_LIMITS } from "./pictureBytes.ts";
import { watchPicture, type PictureSource } from "./pictureCheck.ts";
import { TextLink } from "./TextLink.tsx";

/** How far outside the viewport a picture's check starts. */
const NEAR = "200px";

interface PictureWords {
  readonly alt?: string;
  readonly title?: string;
}

function Notice({ children }: { readonly children: ReactNode }) {
  return <span className="text-klerosUIComponentsSecondaryText italic">{children}</span>;
}

const stop = (event: SyntheticEvent) => {
  event.stopPropagation();
};

const PICTURE_LINK_CLASS = cn(OUTLINED_LINK, "my-1 align-middle not-italic");

/**
 * A link to a picture that is not shown, by the rules of every link in the text. The text may put the picture inside
 * a link of its own: a press here, or in this link's warning, is not a press on that one. Of the keys only Enter
 * presses a link, and the warning needs the others.
 */
function PictureLink({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  return (
    <span
      role="presentation"
      onClick={stop}
      onAuxClick={stop}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Enter") stop(event);
      }}
    >
      <TextLink href={href} icon="image" className={PICTURE_LINK_CLASS}>
        {children}
      </TextLink>
    </span>
  );
}

interface DrawnPictureProps extends PictureWords {
  readonly url: string;
  readonly onError: () => void;
}

/** A picture whose bytes passed the check: whole, at most as wide as the text and as high as the check's limit. */
function DrawnPicture({ url, alt, title, onError }: DrawnPictureProps) {
  return (
    <img
      // Before `src`: a browser may ask for the file as soon as its address is set.
      referrerPolicy="no-referrer"
      src={url}
      alt={alt ?? ""}
      title={title}
      onError={onError}
      className="inline-block h-auto max-w-full object-contain align-middle"
      style={{ maxHeight: PICTURE_LIMITS.side }}
    />
  );
}

function InlinePicture({ url, ...words }: PictureWords & { readonly url: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Notice>Image could not be shown.</Notice>;
  return (
    <DrawnPicture
      url={url}
      {...words}
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

/** A picture on the file server: nothing until it is near the viewport and checked, then the picture or its notice. */
function FilePicture({ url, ...words }: PictureWords & { readonly url: string }) {
  const place = useRef<HTMLSpanElement>(null);
  const [allowed, setAllowed] = useState<boolean | undefined>();
  useEffect(() => {
    if (place.current === null) return undefined;
    let leave: (() => void) | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
        observer.disconnect();
        leave = watchPicture(url, setAllowed);
      },
      { rootMargin: NEAR },
    );
    observer.observe(place.current);
    return () => {
      observer.disconnect();
      leave?.();
    };
  }, [url]);
  if (allowed === undefined) return <span ref={place} />;
  if (allowed)
    return (
      <DrawnPicture
        url={url}
        {...words}
        onError={() => {
          setAllowed(false);
        }}
      />
    );
  return (
    <Notice>
      Image could not be shown. <PictureLink href={url}>Open the file</PictureLink>
    </Notice>
  );
}

/**
 * A picture of creator text as its link alone, by the rules of every link in the text; the picture itself is never
 * asked for. One written in the text, or without a source, has no address to open: it is a notice.
 */
export function LinkedPicture({ source }: { readonly source: PictureSource | undefined }) {
  if (source === undefined || source.kind === "inline") return <Notice>Image not shown</Notice>;
  const { kind, url } = source;
  return (
    <PictureLink href={url}>{kind === "website" ? `Image from ${new URL(url).host}` : "Open the file"}</PictureLink>
  );
}

/**
 * A picture of creator text. Its bytes reach the browser's decoder only after they pass the check (pictureBytes): one
 * written in the text at once, one on the file server when it comes near the viewport. One on another website is never
 * asked for, and one without a source never shown (LinkedPicture).
 */
export function Picture({ source, ...words }: PictureWords & { readonly source: PictureSource | undefined }) {
  if (source === undefined || source.kind === "website") return <LinkedPicture source={source} />;
  const { kind, url } = source;
  const Shown = kind === "inline" ? InlinePicture : FilePicture;
  return <Shown key={url} url={url} {...words} />;
}
