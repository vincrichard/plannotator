import { isRecord } from "@plannotator/core/project";

import { hasText } from "../utils/values";
/**
 * Minimal JSON Schema checker for the shapes the tool catalogs declare:
 * `object` (properties / required / additionalProperties), `string`
 * (minLength / maxLength / enum), `integer` / `number` (minimum / maximum),
 * `boolean`, `array` (items / minItems / maxItems). Anything else passes.
 *
 * Pure and dependency-free so it can move to `@plannotator/core` untouched.
 * Returns the first problem as one sentence for the model, or `null`.
 */

export type JsonSchema = Record<string, unknown>;

export const validateAgainstSchema = (
  schema: JsonSchema | undefined,
  value: unknown,
  path = "input"
): string | null => {
  if (!schema) {
    return null;
  }
  const { type } = schema;
  const enumValues = schema.enum;
  if (Array.isArray(enumValues) && !enumValues.some((v) => v === value)) {
    return `${path} must be one of ${enumValues.map((v) => JSON.stringify(v)).join(", ")}`;
  }
  switch (type) {
    case "object": {
      return validateObject(schema, value, path);
    }
    case "string": {
      return validateString(schema, value, path);
    }
    case "integer":
    case "number": {
      return validateNumber(schema, value, path);
    }
    case "boolean": {
      return typeof value === "boolean" ? null : `${path} must be a boolean`;
    }
    case "array": {
      return validateArray(schema, value, path);
    }
    default: {
      return null;
    }
  }
};
const validateObject = (
  schema: JsonSchema,
  value: unknown,
  path: string
): string | null => {
  if (!isRecord(value) || Array.isArray(value)) {
    return `${path} must be an object`;
  }
  const record = value;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key: unknown) => typeof key === "string")
    : [];
  for (const key of required) {
    if (record[key] === undefined) {
      return `${path}.${key} is required`;
    }
  }
  for (const [key, child] of Object.entries(record)) {
    const childSchema = properties[key];
    if (!isRecord(childSchema)) {
      if (schema.additionalProperties === false) {
        return `${path}.${key} is not a known field`;
      }
      continue;
    }
    if (child === undefined) {
      continue;
    }
    const problem = validateAgainstSchema(childSchema, child, `${path}.${key}`);
    if (hasText(problem)) {
      return problem;
    }
  }
  return null;
};
const validateString = (
  schema: JsonSchema,
  value: unknown,
  path: string
): string | null => {
  if (typeof value !== "string") {
    return `${path} must be a string`;
  }
  if (typeof schema.minLength === "number" && value.length < schema.minLength) {
    return `${path} must be at least ${schema.minLength} characters`;
  }
  if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
    return `${path} must be at most ${schema.maxLength} characters`;
  }
  return null;
};
const validateNumber = (
  schema: JsonSchema,
  value: unknown,
  path: string
): string | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return `${path} must be a number`;
  }
  if (schema.type === "integer" && !Number.isInteger(value)) {
    return `${path} must be an integer`;
  }
  if (typeof schema.minimum === "number" && value < schema.minimum) {
    return `${path} must be >= ${schema.minimum}`;
  }
  if (typeof schema.maximum === "number" && value > schema.maximum) {
    return `${path} must be <= ${schema.maximum}`;
  }
  return null;
};
const validateArray = (
  schema: JsonSchema,
  value: unknown,
  path: string
): string | null => {
  if (!Array.isArray(value)) {
    return `${path} must be an array`;
  }
  if (typeof schema.minItems === "number" && value.length < schema.minItems) {
    return `${path} must have at least ${schema.minItems} item${schema.minItems === 1 ? "" : "s"}`;
  }
  if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
    return `${path} must have at most ${schema.maxItems} items`;
  }
  const { items } = schema;
  if (isRecord(items)) {
    for (let i = 0; i < value.length; i += 1) {
      const problem = validateAgainstSchema(items, value[i], `${path}[${i}]`);
      if (hasText(problem)) {
        return problem;
      }
    }
  }
  return null;
};
