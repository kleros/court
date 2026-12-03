import React, { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import ReactMarkdown from "react-markdown";
import { Modal } from "antd";
import styled from "styled-components/macro";
import { checkDataImage, loadCheckedImage, toGatewayUrl } from "../utils/image-guard";
import { isSafeNavigationUrl } from "../utils/urlValidation";

const revokeBlob = (src) => {
  if (src && src.startsWith("blob:")) URL.revokeObjectURL(src);
};

//Shows `url` after loadCheckedImage passes it, and `fallback` once it fails. Loading starts when the image is near the viewport.
const CheckedImage = ({ url, alt, title, fallback }) => {
  const [near, setNear] = useState(false);
  const [result, setResult] = useState({ src: null, failed: false });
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
    const controller = new AbortController();
    let shown = null;
    setResult({ src: null, failed: false });
    loadCheckedImage(url, { signal: controller.signal }).then((src) => {
      if (controller.signal.aborted) return revokeBlob(src);
      shown = src;
      setResult({ src, failed: !src });
    });
    return () => {
      controller.abort();
      revokeBlob(shown);
    };
  }, [url, near]);

  if (result.src) return <StyledImage src={result.src} alt={alt} title={title} />;
  return result.failed ? fallback : <span ref={marker} />;
};

CheckedImage.propTypes = {
  url: PropTypes.string.isRequired,
  alt: PropTypes.string,
  title: PropTypes.string,
  fallback: PropTypes.node.isRequired,
};

const GatewayFallback = ({ url }) => (
  <StyledNotice>
    Image could not be shown.{" "}
    <a href={url} target="_blank" rel="noopener noreferrer">
      Open the file
    </a>
  </StyledNotice>
);

GatewayFallback.propTypes = {
  url: PropTypes.string.isRequired,
};

const confirmOpen = (url, host) =>
  Modal.confirm({
    title: "Open an image from an outside server?",
    content: `This image is hosted on ${host}, outside Kleros. Opening it sends a request to that server.`,
    okText: "Open image",
    onOk: () => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
  });

const ExternalImage = ({ url }) => {
  const host = new URL(url).host;
  const onClick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    confirmOpen(url, host);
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
  if (dataUrl) return <StyledImage src={dataUrl} alt={alt} title={title} />;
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

const Markdown = (props) => <ReactMarkdown {...props} renderers={{ ...props.renderers, ...renderers }} />;

Markdown.propTypes = {
  renderers: PropTypes.object,
};

export default Markdown;

const StyledImage = styled.img`
  max-width: 100%;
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
