import { useRender } from "@base-ui/react/use-render";
import type { ComponentProps } from "react";

// Composite listboxes keep the active descendant in the owning text field.
// The rich rows need their own markup for icons, labels and descriptions.
export const PickerList = ({ ref, ...props }: ComponentProps<"div">) =>
  useRender({
    defaultTagName: "div",
    ref,
    props: { tabIndex: -1, ...props, role: "listbox" },
  });

interface OptionProps extends ComponentProps<"button"> {
  selected: boolean;
}
export const PickerOption = ({ selected, ref, ...props }: OptionProps) =>
  useRender({
    defaultTagName: "button",
    ref,
    props: {
      ...props,
      type: "button",
      role: "option",
      "aria-selected": selected,
      tabIndex: -1,
    },
  });
