import { expect, test } from "bun:test";
import { matchSourceLine, quoteSourceLine } from "./source-line";

const start = `const x = ${" ".repeat(190)}`;

test("a quote finds its own line, however long, and no other line that starts the same", () => {
  for (const line of ["call();", `${start}marker();`, "x".repeat(200), "x".repeat(201)]) {
    expect(matchSourceLine(line, quoteSourceLine(line))).toBe("line");
  }
  const quote = quoteSourceLine(`${start}marker();`);
  expect(quote.snippet.length).toBe(201);
  expect(matchSourceLine(`${start}other();`, quote)).toBeNull();
  // Without the hash (an older server) the start is all there is to go by, and the caller is told so.
  expect(matchSourceLine(`${start}other();`, { snippet: quote.snippet })).toBe("prefix");
});

test("trailing space and a byte order mark do not tell lines apart", () => {
  expect(quoteSourceLine("\uFEFFcall();  \r")).toEqual({ snippet: "call();" });
  expect(matchSourceLine("\uFEFFcall();", { snippet: "call();" })).toBe("line");
  expect(matchSourceLine(`\uFEFF${start}marker();`, quoteSourceLine(`${start}marker();`))).toBe("line");
  expect(matchSourceLine(undefined, { snippet: "call();" })).toBeNull();
});
