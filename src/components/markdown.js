import React, { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import ReactMarkdown from "react-markdown";
import { Modal } from "antd";
import styled from "styled-components/macro";
import { checkDataImage, loadCheckedImage, toGatewayUrl } from "../utils/image-guard";
import { isSafeNavigationUrl } from "../utils/urlValidation";

const revokeBlob = (src) => {
  if (src?.startsWith("blob:")) URL.revokeObjectURL(src);
};

//One check per url, shared by every image showing it. The last user to release it aborts the check and revokes its blob.
const sharedChecks = new Map();

const acquireCheck = (url) => {
  let check = sharedChecks.get(url);
  if (!check) {
    const controller = new AbortController();
    check = { result: loadCheckedImage(url, { signal: controller.signal }), controller, users: 0 };
    sharedChecks.set(url, check);
  }
  check.users++;
  return check.result;
};

const releaseCheck = (url) => {
  const check = sharedChecks.get(url);
  if (!check || --check.users > 0) return;
  sharedChecks.delete(url);
  check.controller.abort();
  check.result.then(revokeBlob, () => {});
};

//Shows `url` after loadCheckedImage passes it, and `fallback` once it fails. Loading starts when the image is near the viewport.
const CheckedImage = ({ url, alt, title, fallback }) => {
  const [near, setNear] = useState(false);
  const [result, setResult] = useState({ url: null, src: null, failed: false });
  const marker = useRef(null);

  useEffect(() => {
    if (near) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return undefined;
    }
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), {
      rootMargin: "200px",
    });
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return undefined;
    let active = true;
    acquireCheck(url)
      .then((src) => {
        if (active) setResult({ url, src, failed: !src });
      })
      .catch(() => {
        if (active) setResult({ url, src: null, failed: true });
      });
    return () => {
      active = false;
      releaseCheck(url);
      setResult({ url: null, src: null, failed: false });
    };
  }, [url, near]);

  //A result stored for another url may hold a blob that the cleanup already revoked.
  const current = result.url === url ? result : {};
  if (current.src)
    return (
      <StyledImage
        src={current.src}
        alt={alt}
        title={title}
        onError={() => setResult({ url, src: null, failed: true })}
      />
    );
  return current.failed ? fallback : <span ref={marker} />;
};

CheckedImage.propTypes = {
  url: PropTypes.string.isRequired,
  alt: PropTypes.string,
  title: PropTypes.string,
  fallback: PropTypes.node.isRequired,
};

const DataImage = ({ url, alt, title }) => {
  const [failed, setFailed] = useState(false);
  if (failed) return <StyledNotice>Image could not be shown.</StyledNotice>;
  return <StyledImage src={url} alt={alt} title={title} onError={() => setFailed(true)} />;
};

DataImage.propTypes = {
  url: PropTypes.string.isRequired,
  alt: PropTypes.string,
  title: PropTypes.string,
};

const confirmOpen = (url, title, content) =>
  Modal.confirm({
    title,
    content,
    okText: "Open",
    onOk: () => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
  });

const GatewayFallback = ({ url }) => {
  const onClick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    confirmOpen(url, "Open the file in a new tab?", "This file did not pass the image check, so it is not shown here.");
  };
  return (
    <StyledNotice>
      Image could not be shown.{" "}
      <a href={url} target="_blank" rel="noopener noreferrer" onClick={onClick}>
        Open the file
      </a>
    </StyledNotice>
  );
};

GatewayFallback.propTypes = {
  url: PropTypes.string.isRequired,
};

const ExternalImage = ({ url }) => {
  const host = new URL(url).host;
  const onClick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    confirmOpen(
      url,
      "Open an image from an outside server?",
      `This image is hosted on ${host}, outside Kleros. Opening it sends a request to that server.`
    );
  };
  return (
    <StyledPlaceholder type="button" onClick={onClick}>
      Image from {host}
    </StyledPlaceholder>
  );
};

ExternalImage.propTypes = {
  url: PropTypes.string.isRequired,
};

//Renders `image` and `imageReference` nodes. Only https and base64 data: images are shown, and only after a size check.
export const MarkdownImage = ({ src, alt, title }) => {
  const dataUrl = checkDataImage(src);
  if (dataUrl) return <DataImage key={dataUrl} url={dataUrl} alt={alt} title={title} />;
  const gatewayUrl = toGatewayUrl(src);
  if (gatewayUrl)
    return <CheckedImage url={gatewayUrl} alt={alt} title={title} fallback={<GatewayFallback url={gatewayUrl} />} />;
  if (isSafeNavigationUrl(src)) {
    const url = src.trim();
    return <CheckedImage url={url} alt={alt} title={title} fallback={<ExternalImage url={url} />} />;
  }
  return <StyledNotice>Image not shown</StyledNotice>;
};

MarkdownImage.propTypes = {
  src: PropTypes.string,
  alt: PropTypes.string,
  title: PropTypes.string,
};

const renderers = { image: MarkdownImage, imageReference: MarkdownImage };

const Markdown = (props) =>
  typeof props.source === "string" ? (
    <ReactMarkdown {...props} renderers={{ ...props.renderers, ...renderers }} />
  ) : null;

Markdown.propTypes = {
  source: PropTypes.string,
  renderers: PropTypes.object,
};

export default Markdown;

const StyledImage = styled.img`
  max-width: 100%;
  max-height: 600px;
  object-fit: contain;
`;

const StyledNotice = styled.span`
  color: rgba(0, 0, 0, 0.45);
  font-style: italic;
`;

const StyledPlaceholder = styled.button`
  background: none;
  border: 1px dashed currentColor;
  border-radius: 3px;
  color: inherit;
  cursor: pointer;
  font: inherit;
  padding: 2px 8px;
`;
