import type { ComponentPropsWithRef } from "react";

/** Delegate clicks from the card body, including the keyboard action, while
 * leaving embedded links and controls free to stop propagation. */
export const SelectableCard = ({
  children,
  actionLabel,
  className = "",
  ...props
}: ComponentPropsWithRef<"div"> & { actionLabel: string }) => (
  <div
    role="presentation"
    className={`${className} has-[:focus-visible]:outline-primary/60 has-[:focus-visible]:outline`}
    {...props}
  >
    <button type="button" className="sr-only" aria-label={actionLabel} />
    {children}
  </div>
);
