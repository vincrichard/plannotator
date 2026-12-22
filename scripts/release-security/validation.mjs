/** @type {(message: string) => never} */
export const fail = (message) => {
  throw new Error(message);
};

/** @param {unknown} value - Value to validate.
 * @returns {value is Record<string, unknown>} - Whether the value has this shape. */
export const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value - Value to validate.
 * @param {string} label - Field name used in validation errors. */
export const requireObject = (value, label) => {
  if (!isObject(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
};

/** @param {unknown} value - Value to validate.
 * @returns {value is unknown[]} - Whether the value has this shape. */
export const isArray = (value) => Array.isArray(value);

/** @param {unknown} value - Value to validate.
 * @param {string} key - Property to read. */
export const field = (value, key) => (isObject(value) ? value[key] : undefined);

/** @param {string} left - First name.
 * @param {string} right - Second name. */
export const compare = (left, right) => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

/** @param {string[]} argv - Command line arguments. */
export const parseArgs = (argv) => {
  /** @type {Map<string,string>} */
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key?.startsWith("--") !== true || value === undefined || value === "") {
      fail(`Expected --name value arguments, received: ${argv.join(" ")}`);
    }
    values.set(key.slice(2), value);
  }
  return values;
};
