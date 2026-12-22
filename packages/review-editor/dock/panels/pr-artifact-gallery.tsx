import { OverlayScrollArea } from "@plannotator/ui/components/overlay-scroll-area";
import { RenderedMarkdown } from "@plannotator/ui/components/rendered-markdown";
import React, { useEffect, useRef, useState } from "react";

import { useOnChange } from "../../hooks/use-on-change";
import type { PRArtifact } from "../../utils/pr-artifacts";
import { noop } from "../../utils/values";
import {
  artifactContentProxyUrl,
  injectArtifactBaseUrl,
  rewriteArtifactMarkdownReferences,
  useRemoteArtifactDocument,
} from "./artifact-document";
import type { ArtifactProviderLocation } from "./artifact-document";
import { PRArtifactIcon } from "./pr-artifact-icon";

const DocumentPreview = ({
  artifact,
  provider,
}: {
  readonly artifact: PRArtifact;
  readonly provider: ArtifactProviderLocation;
}): React.JSX.Element => {
  const previewRef = useRef<HTMLDivElement>(null);
  const markdownRef = useRef<HTMLDivElement>(null);
  const [isNearViewport, setIsNearViewport] = useState(false);
  useOnChange(undefined, () => {
    const target = previewRef.current;
    if (target === null) {
      return noop;
    }
    if (typeof IntersectionObserver === "undefined") {
      setIsNearViewport(true);
      return noop;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" }
    );
    observer.observe(target);
    return () => {
      observer.disconnect();
    };
  });

  const state = useRemoteArtifactDocument(artifact.url, isNearViewport);
  useEffect(() => {
    if (
      state.status === "ready" &&
      artifact.kind === "markdown" &&
      markdownRef.current !== null
    ) {
      rewriteArtifactMarkdownReferences(
        markdownRef.current,
        artifact.url,
        provider
      );
    }
  }, [artifact.kind, artifact.url, provider, state]);

  if (state.status !== "ready") {
    return (
      <div
        ref={previewRef}
        className="bg-muted/35 flex h-full items-center justify-center"
      >
        <PRArtifactIcon kind={artifact.kind} className="h-14 w-14 opacity-55" />
      </div>
    );
  }
  if (artifact.kind === "html") {
    return (
      <div
        ref={previewRef}
        className="absolute inset-0 overflow-hidden bg-white"
      >
        <iframe
          title={`${artifact.name} preview`}
          srcDoc={injectArtifactBaseUrl(state.content, artifact.url, provider)}
          sandbox=""
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 h-[250%] w-[250%] origin-top-left scale-[0.4] border-0 bg-white"
        />
      </div>
    );
  }
  return (
    <div
      ref={previewRef}
      className="bg-background text-foreground absolute inset-0 overflow-hidden"
    >
      <div
        ref={markdownRef}
        className="pointer-events-none h-[200%] w-[200%] origin-top-left scale-50 overflow-hidden p-7"
      >
        <RenderedMarkdown
          markdown={state.content}
          className="md-compact max-w-none"
        />
      </div>
    </div>
  );
};

const ArtifactPreview = ({
  artifact,
  provider,
}: {
  readonly artifact: PRArtifact;
  readonly provider: ArtifactProviderLocation;
}): React.JSX.Element => {
  const [mediaFailed, setMediaFailed] = useState(false);
  if (mediaFailed) {
    return (
      <div className="bg-muted/35 flex h-full items-center justify-center">
        <PRArtifactIcon kind={artifact.kind} className="h-14 w-14 opacity-55" />
      </div>
    );
  }
  switch (artifact.kind) {
    case "image":
    case "gif": {
      return (
        <img
          src={artifactContentProxyUrl(artifact.url)}
          alt=""
          aria-hidden="true"
          draggable={false}
          loading="lazy"
          decoding="async"
          className="bg-muted/20 h-full w-full object-contain"
          onError={() => {
            setMediaFailed(true);
          }}
        />
      );
    }
    case "video": {
      return (
        <video
          src={artifactContentProxyUrl(artifact.url)}
          muted
          playsInline
          preload="metadata"
          tabIndex={-1}
          aria-hidden="true"
          className="h-full w-full bg-black object-contain"
          onError={() => {
            setMediaFailed(true);
          }}
          onLoadedMetadata={(event) => {
            if (
              event.currentTarget.duration > 0.04 &&
              event.currentTarget.currentTime === 0
            ) {
              event.currentTarget.currentTime = 0.04;
            }
          }}
        />
      );
    }
    case "html":
    case "markdown": {
      return <DocumentPreview artifact={artifact} provider={provider} />;
    }
    default: {
      throw new Error("Unexpected artifact kind");
    }
  }
};

/**
 * Visual-first canvas for a PR artifact catalog. Tiles retain only the artifact
 * name and media mark; provenance and review controls stay in the detail view.
 */
export const PRArtifactGallery = ({
  artifacts,
  provider,
  onSelectArtifact,
}: {
  readonly artifacts: readonly PRArtifact[];
  readonly provider: ArtifactProviderLocation;
  readonly onSelectArtifact: (artifactId: string) => void;
}): React.JSX.Element => {
  if (artifacts.length === 0) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
        No visible artifacts
      </div>
    );
  }
  return (
    <OverlayScrollArea className="h-full">
      <div
        className="mx-auto grid max-w-[76rem] gap-3 p-4 sm:p-5"
        style={{
          gridTemplateColumns:
            "repeat(auto-fill, minmax(min(13.5rem, 100%), 1fr))",
        }}
      >
        {artifacts.map((artifact) => (
          <button
            key={artifact.id}
            type="button"
            aria-label={`Open ${artifact.name}`}
            className="group bg-card ring-border/55 hover:ring-foreground/20 focus-visible:ring-ring relative aspect-square overflow-hidden rounded-[6px] text-left shadow-sm ring-1 transition-[transform,box-shadow] duration-150 ease-out ring-inset hover:shadow-md focus-visible:ring-2 focus-visible:outline-none active:scale-[0.985] motion-reduce:transition-none"
            onClick={() => {
              onSelectArtifact(artifact.id);
            }}
          >
            <ArtifactPreview artifact={artifact} provider={provider} />
            <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/80 via-black/50 to-transparent px-3 pt-10 pb-2.5 text-white">
              <PRArtifactIcon
                kind={artifact.kind}
                className="h-5 w-5 shrink-0 drop-shadow-sm"
              />
              <span className="min-w-0 flex-1 truncate text-[11px] leading-tight font-medium drop-shadow-sm">
                {artifact.name}
              </span>
            </span>
          </button>
        ))}
      </div>
    </OverlayScrollArea>
  );
};
