import { createElement } from "react";
import type { ReactNode } from "react";

// The math slot returns KaTeX's HTML-only output. It has to work on the
// server too, where there is no DOMParser. Accept the layout spans and SVG
// primitives emitted with trust disabled. All text goes through React's
// normal escaping, including the original TeX on unsupported markup.
const tags = new Set(["span", "svg", "path", "line", "rect", "g"]);
const attributes = new Set([
  "title",
  "aria-hidden",
  "xmlns",
  "width",
  "height",
  "viewBox",
  "preserveAspectRatio",
  "d",
  "x",
  "x1",
  "x2",
  "y",
  "y1",
  "y2",
  "fill",
  "stroke",
  "strokeWidth",
  "transform",
]);
const entities = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#x27;", "'"],
  ["&#39;", "'"],
  ["&nbsp;", "\u00A0"],
]);
const decode = (value: string) =>
  value.replaceAll(
    /&(?:amp|lt|gt|quot|#x27|#39|nbsp);/gu,
    (entity) => entities.get(entity) ?? entity
  );
const camelCase = (name: string) =>
  name.replaceAll(/-[a-z]/gu, (part) => part.slice(1).toUpperCase());
const layoutStyle = (source: string) => {
  const style: Record<string, string> = {};
  for (const declaration of source.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 1) {
      continue;
    }
    const name = declaration.slice(0, colon).trim();
    const value = declaration.slice(colon + 1).trim();
    if (
      /^[a-z-]+$/u.test(name) &&
      !/(?:url|image-set|expression)\s*\(/iu.test(value)
    ) {
      style[camelCase(name)] = value;
    }
  }
  return style;
};
const readAttributes = (source: string, key: number) => {
  const props: Record<string, unknown> = { key };
  for (const match of source.matchAll(
    /\s(?<name>[\w-]+)\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)')/gu
  )) {
    const name = match.groups?.name;
    if (name === undefined) {
      continue;
    }
    const value = decode(match.groups?.double ?? match.groups?.single ?? "");
    if (name === "class") {
      props.className = value;
    } else if (name === "style") {
      props.style = layoutStyle(value);
    } else if (name === "stroke-width") {
      props.strokeWidth = value;
    } else if (attributes.has(name)) {
      props[name] = value;
    }
  }
  return props;
};

interface Frame {
  tag: string;
  props: Record<string, unknown>;
  children: ReactNode[];
}

export const mathMarkup = (
  html: string | null,
  tex: string
): string | ReactNode[] => {
  if (html === null) {
    return tex;
  }
  const root: Frame = { tag: "", props: {}, children: [] };
  const stack = [root];
  for (const token of html.matchAll(
    /<(?<close>\/?)(?<tag>[a-z]+)(?<attrs>(?:[^<>"']|"[^"]*"|'[^']*')*)>|(?<text>[^<]+)|</gu
  )) {
    const parent = stack.at(-1);
    if (!parent) {
      return tex;
    }
    const { text, tag, attrs = "", close } = token.groups ?? {};
    if (text !== undefined) {
      parent.children.push(decode(text));
      continue;
    }
    if (tag === undefined || !tags.has(tag)) {
      return tex;
    }
    if (close === "/") {
      if (parent.tag !== tag) {
        return tex;
      }
      stack.pop();
      stack
        .at(-1)
        ?.children.push(createElement(tag, parent.props, ...parent.children));
      continue;
    }
    const props = readAttributes(attrs, token.index);
    if (attrs.endsWith("/")) {
      parent.children.push(createElement(tag, props));
    } else {
      stack.push({ tag, props, children: [] });
    }
  }
  return stack.length === 1 ? root.children : tex;
};
