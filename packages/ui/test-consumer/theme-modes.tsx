import {
  ThemeProvider,
  useTheme,
} from "@plannotator/ui/components/theme-provider";
import type { Mode as LegacyMode } from "@plannotator/ui/components/theme-provider";
import { THEME_MODES } from "@plannotator/ui/theme-modes";
import type { Mode } from "@plannotator/ui/theme-modes";
import type { ReactNode } from "react";

const legacyMode: LegacyMode = "system";
const publicMode: Mode = legacyMode;

/** Compile-only consumer proving both published Mode paths remain compatible. */
export const PublishedThemeConsumer = ({
  children,
}: {
  children: ReactNode;
}) => <ThemeProvider defaultTheme={publicMode}>{children}</ThemeProvider>;

/** Compile-only consumer proving the public catalog and provider agree. */
export const PublishedThemeModeLabels = (): string => {
  const { mode } = useTheme();
  return THEME_MODES.map(
    ({ id, label }) => `${id === mode ? "*" : ""}${label}`
  ).join(",");
};
