import type { ComponentPropsWithRef } from "react";

/** Render external review media with its WebVTT track when supplied. */
export const ReviewVideo = ({
  captions,
  ...video
}: ComponentPropsWithRef<"video"> & { captions?: string }) => (
  <video {...video}>
    <track kind="captions" src={captions} label="Captions" />
  </video>
);
