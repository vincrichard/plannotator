// Allow side-effect CSS imports (overlayscrollbars, fontsource, etc.)
declare module "*.css";

// Image asset imports (sprites, screenshots). Consumers compiling this shipped
// source need these ambient declarations too — each asset-importing component
// has a colocated declaration for consumers without these ambient declarations.
declare module "*.png" {
  const src: string;
  export default src;
}
declare module "*.webp" {
  const src: string;
  export default src;
}
// Video asset imports (announcement demo recordings). Inlined as data URIs by
// the single-file build (assetsInlineLimit), so the import resolves to a string.
declare module "*.webm" {
  const src: string;
  export default src;
}
