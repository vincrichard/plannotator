import React from "react";

import { renderProseBody } from "./prose-body";

interface CalloutProps {
  blockId: string | undefined;
  kind: string;
  body: string;
  containerClassName: string;
  blockType: "alert" | "directive";
  kindAttribute: string;
  onOpenLinkedDoc?: ((path: string) => void) | undefined;
  onOpenCodeFile?: ((path: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  onImageClick?: ((src: string, alt: string) => void) | undefined;
  githubRepo?: string | undefined;
  repoHost?: string | undefined;
  onNavigateAnchor?: ((hash: string) => void) | undefined;
}

export const Callout: React.FC<CalloutProps> = ({
  blockId,
  kind,
  body,
  containerClassName,
  blockType,
  kindAttribute,
  onOpenLinkedDoc,
  onOpenCodeFile,
  imageBaseDir,
  onImageClick,
  githubRepo,
  repoHost,
  onNavigateAnchor,
}) => {
  const kindAttr =
    blockType === "alert"
      ? { "data-alert-kind": kindAttribute }
      : { "data-directive-kind": kindAttribute };
  return (
    <div
      className={containerClassName}
      data-block-id={blockId}
      data-block-type={blockType}
      {...kindAttr}
    >
      <div
        className={`${blockType}-title mb-1 text-xs font-semibold tracking-wide uppercase`}
      >
        {kind}
      </div>
      {renderProseBody({
        body,
        // Callout inherits text color from the container (directive tint per
        // kind). Only pass size/leading classes, not a text-foreground value.
        paragraphClassName: "text-[15px] leading-relaxed",
        listClassName: "text-[15px] leading-relaxed",
        imageBaseDir,
        onImageClick,
        onOpenLinkedDoc,
        onOpenCodeFile,
        onNavigateAnchor,
        githubRepo,
        repoHost,
      })}
    </div>
  );
};
