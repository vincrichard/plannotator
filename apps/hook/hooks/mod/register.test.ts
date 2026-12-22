import { describe, expect, test } from "bun:test";

import { COMMANDS } from "./launch";
import { register } from "./register";
import { isRecord } from "./values";

/** Every `on(...)` the module makes, as written: the event, then the matcher when there is one. */
const registrations = (): { event: string; matcher: unknown }[] => {
  const out: { event: string; matcher: unknown }[] = [];
  register((event: string, ...args: unknown[]) => {
    out.push({ event, matcher: args.length > 1 ? args[0] : undefined });
  });
  return out;
};

// #1740: Claude Code shows a command's answer under the name of every plugin
// hooking `command.run`, so an unmatched hook here labeled other plugins'
// commands `<plugin>+plannotator: …`. A matcher that misses one of ours brings
// back the blocking skill for that command instead (the hook never runs).
describe("command.run registration", () => {
  test("is matched on exactly the commands the mod answers", () => {
    const hooks = registrations().filter(
      (hook) => hook.event === "command.run"
    );

    expect(hooks).toHaveLength(1);
    const matcher = hooks[0]?.matcher;
    const matched = isRecord(matcher) ? matcher.command : undefined;
    const names = Object.keys(COMMANDS).toSorted();
    expect(
      Array.isArray(matched) ? matched.map(String).toSorted() : null
    ).toEqual(names);
    expect(names).toEqual([
      "plannotator-annotate",
      "plannotator-last",
      "plannotator-review",
    ]);
  });
});
