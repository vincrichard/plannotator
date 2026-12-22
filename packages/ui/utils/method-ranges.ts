import { goLanguage } from "@codemirror/lang-go";
import {
  javascriptLanguage,
  jsxLanguage,
  typescriptLanguage,
  tsxLanguage,
} from "@codemirror/lang-javascript";
import { pythonLanguage } from "@codemirror/lang-python";
import { Text } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

import { hasText } from "./values";

export interface MethodRange {
  name: string;
  start: number;
  end: number;
}

const functions = new Set([
  "FunctionDefinition",
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunction",
  "MethodDeclaration",
  "FunctionDecl",
  "MethodDecl",
]);

/** Snapshot coordinates, including decorators; unsupported or malformed methods are omitted. */
export const methodRanges = (path: string, content: string): MethodRange[] => {
  const extension = path.split(".").pop()?.toLowerCase();
  const getLanguage = () => {
    if (extension === "py" || extension === "pyi") {
      return pythonLanguage;
    }
    if (extension === "go") {
      return goLanguage;
    }
    if (extension === "tsx") {
      return tsxLanguage;
    }
    if (extension === "jsx") {
      return jsxLanguage;
    }
    if (["ts", "mts", "cts"].includes(extension ?? "")) {
      return typescriptLanguage;
    }
    if (["js", "mjs", "cjs"].includes(extension ?? "")) {
      return javascriptLanguage;
    }
    return null;
  };
  const language = getLanguage();
  // shortcut: support Python, JS/TS and Go; add parsers for other languages when needed.
  if (!language) {
    return [];
  }
  const tree = language.parser.parse(content);
  const document = Text.of(content.split("\n"));
  const named = (node: SyntaxNode): string | undefined => {
    if (node.name === "FunctionDecl" || node.name === "MethodDecl") {
      const goDeclarationName = (): string | undefined => {
        // Go also permits declarations with an external body; there is nothing to expand there.
        if (!node.getChild("Block")) {
          return undefined;
        }
        const name = node.getChild("DefName") ?? node.getChild("FieldName");
        if (!name) {
          return undefined;
        }
        const label = content.slice(name.from, name.to);
        if (node.name === "MethodDecl") {
          const receiver = node.getChild("Parameters")?.cursor();
          if (receiver) {
            do {
              if (receiver.name === "TypeName") {
                return `${content.slice(receiver.from, receiver.to)}.${label}`;
              }
            } while (receiver.next());
          }
        }
        return label;
      };
      return goDeclarationName();
    }
    let name =
      node.name === "ArrowFunction"
        ? null
        : (node.getChild("VariableName") ??
          node.getChild("VariableDefinition") ??
          node.getChild("PropertyDefinition") ??
          node.getChild("PrivatePropertyDefinition"));
    if (!name && ["ArrowFunction", "FunctionExpression"].includes(node.name)) {
      const { parent } = node;
      if (parent?.name === "VariableDeclaration") {
        // A declaration can bind several variables; use the one immediately before this function.
        for (
          let child = parent.firstChild;
          child && child.from < node.from;
          child = child.nextSibling
        ) {
          if (child.name === "VariableDefinition") {
            name = child;
          }
        }
      } else if (parent?.name === "Property") {
        name = parent.getChild("PropertyDefinition");
      }
    }
    return name ? content.slice(name.from, name.to) : undefined;
  };
  const methods: (MethodRange & { from: number; to: number })[] = [];
  const errors: number[] = [];
  tree.iterate({
    enter(cursor) {
      if (cursor.type.isError) {
        errors.push(cursor.from);
      }
      const { node } = cursor;
      if (
        !functions.has(node.name) &&
        !(
          node.name === "Property" &&
          node.getChild("ParamList") &&
          node.getChild("Block")
        )
      ) {
        return;
      }
      const name = named(node);
      if (!hasText(name)) {
        return;
      }
      const owners: string[] = [];
      for (let { parent } = node; parent; { parent } = parent) {
        if (
          functions.has(parent.name) ||
          ["ClassDefinition", "ClassDeclaration"].includes(parent.name)
        ) {
          const owner = named(parent);
          if (hasText(owner)) {
            owners.unshift(owner);
          }
        }
      }
      const getFrom = () => {
        if (node.parent?.name === "DecoratedStatement") {
          return node.parent.from;
        }
        if (
          ["ArrowFunction", "FunctionExpression"].includes(node.name) &&
          node.parent?.name === "VariableDeclaration"
        ) {
          return node.parent.from;
        }
        return node.from;
      };
      const from = getFrom();
      const to = node.from + content.slice(node.from, node.to).trimEnd().length;
      methods.push({
        name: [...owners, name].join("."),
        start: document.lineAt(from).number,
        end: document.lineAt(Math.max(from, to - 1)).number,
        from,
        to: node.to,
      });
    },
  });
  return methods
    .filter(
      (method) =>
        !errors.some((offset) => offset >= method.from && offset <= method.to)
    )
    .map(({ name, start, end }) => ({ name, start, end }));
};
