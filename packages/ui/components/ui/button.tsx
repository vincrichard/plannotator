import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "../../lib/utils";
import { nonEmpty } from "../../utils/values";

/**
 * Button — the canonical action primitive (shared by the frontend shell and the
 * embedded plan/review apps). cva variants + sizes, optional `iconLeft`/`iconRight`
 * slots, and Base UI's `render` prop for polymorphism (e.g. `render={<a href=... />}`).
 *
 * `success` (solid, token-driven green) covers the plan app's Approve action; the
 * Feedback action uses `outline`. (No `accent` variant — `text-accent` on `bg-accent`
 * has no contrast in neutral-accent themes.)
 */
const buttonVariants = cva(
  "focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive inline-flex items-center justify-center gap-2 rounded-md text-[13px] font-medium whitespace-nowrap transition-[color,background-color,box-shadow] outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/90 shadow-xs",
        destructive:
          "bg-destructive [@media(hover:hover)_and_(pointer:fine)]:hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 text-white shadow-xs",
        success:
          "bg-success text-success-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-success/90 shadow-xs",
        outline:
          "border-input bg-background [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground border shadow-xs",
        secondary:
          "bg-secondary text-secondary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/80 shadow-xs",
        ghost:
          "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground",
        link: "text-primary underline-offset-4 [@media(hover:hover)_and_(pointer:fine)]:hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2",
        xxs: "h-6 gap-1.5 rounded-md px-2.5",
        xs: "h-7 gap-1.5 rounded-md px-2.5",
        sm: "h-8 gap-1.5 rounded-md px-3",
        lg: "h-10 rounded-md px-6",
        icon: "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

type ButtonIcon = React.ReactNode;

const Button = ({
  children,
  className,
  variant,
  size,
  iconLeft,
  iconRight,
  ...props
}: ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & {
    iconLeft?: ButtonIcon;
    iconRight?: ButtonIcon;
  }) => (
  <ButtonPrimitive
    {...props}
    data-slot="button"
    data-pn-touch-target="true"
    data-pn-touch-target-icon={size === "icon" ? "true" : undefined}
    className={cn(buttonVariants({ variant, size, className }))}
  >
    {nonEmpty(iconLeft) === undefined ? null : (
      <span
        data-slot="button-icon"
        data-side="left"
        aria-hidden="true"
        className="shrink-0"
      >
        {iconLeft}
      </span>
    )}
    {children}
    {nonEmpty(iconRight) === undefined ? null : (
      <span
        data-slot="button-icon"
        data-side="right"
        aria-hidden="true"
        className="shrink-0"
      >
        {iconRight}
      </span>
    )}
  </ButtonPrimitive>
);

export { Button, buttonVariants };
