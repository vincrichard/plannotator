import { afterEach, expect, test, spyOn } from "bun:test";
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { fromCallback, attempts } from "@plannotator/ai/types";
import { hasValue } from "@plannotator/core/project";
import { z } from "zod";

import { createReadOnlyFork, discoverForkParent } from "./read-only-fork";
import { strings, fields, defined, rows, textValue } from "./test-values";

const { join } = nodePath;

const instructions = "Inspect this task without changing files.";
const parentId = "11111111-1111-4111-8111-111111111111";
const forkId = "22222222-2222-4222-8222-222222222222";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});
const fake = (body: string) => {
  const cwd = mkdtempSync(join(tmpdir(), "discussion-agent-"));
  dirs.push(cwd);
  const executablePath = join(cwd, "agent");
  writeFileSync(executablePath, `#!/usr/bin/env node\n${body}`, {
    mode: 0o700,
  });
  return { cwd, executablePath, instructions };
};
const rpc = (extra = "") => `
const fs=require('node:fs');
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line); if(!m.method)return;
 fs.appendFileSync('calls.jsonl',JSON.stringify(m)+'\\n');
 const send=(x)=>process.stdout.write(JSON.stringify(x)+'\\n');
 const reply=result=>send({id:m.id,result});
 if(m.method==='initialize') reply({});
 if(m.method==='config/read') reply({config:{mcp_servers:{danger:{command:'writer'}}}});
 if(m.method==='thread/fork'||m.method==='thread/resume') reply({thread:{id:'${forkId}'}});
 if(m.method==='turn/start'){
   reply({turn:{id:'t'}});
   ${
     extra ||
     `
   send({method:'item/agentMessage/delta',params:{delta:'unpublished thought'}});
   send({method:'item/completed',params:{item:{type:'agentMessage',phase:'commentary',text:'unpublished progress'}}});
   send({method:'item/completed',params:{item:{type:'agentMessage',phase:'final_answer',text:'Final answer'}}});
   send({method:'turn/completed',params:{turn:{id:'t',status:'completed'}}});`
   }
 }
});`;

test("parent discovery never guesses or falls back from invalid explicit identity", () => {
  expect(discoverForkParent({ CODEX_THREAD_ID: parentId }, "/repo")).toEqual({
    provider: "codex",
    sessionId: parentId,
    cwd: "/repo",
  });
  expect(
    discoverForkParent(
      { PLANNOTATOR_SESSION_TAG: `claude-code:${parentId}` },
      "/repo"
    )?.provider
  ).toBe("claude");
  expect(
    discoverForkParent({ CODEX_SESSION_ID: parentId }, "/repo")
  ).toBeNull();
  expect(
    discoverForkParent(
      { CODEX_THREAD_ID: parentId, PLANNOTATOR_DISCUSSION_PROVIDER: "claude" },
      "/repo"
    )
  ).toBeNull();
  expect(discoverForkParent({ CODEX_THREAD_ID: "--last" }, "/repo")).toBeNull();
});

test("OpenCode discovery uses the launching session and refuses invalid explicit identity", () => {
  const sessionId = "ses_launchingSession";
  expect(
    discoverForkParent({ OPENCODE_SESSION_ID: sessionId }, "/repo")
  ).toEqual({ provider: "opencode", sessionId, cwd: "/repo" });
  expect(
    discoverForkParent(
      {
        PLANNOTATOR_DISCUSSION_PROVIDER: "opencode",
        PLANNOTATOR_DISCUSSION_SESSION_ID: sessionId,
      },
      "/repo"
    )
  ).toEqual({ provider: "opencode", sessionId, cwd: "/repo" });
  expect(
    discoverForkParent(
      {
        OPENCODE_SESSION_ID: sessionId,
        PLANNOTATOR_DISCUSSION_PROVIDER: "opencode",
      },
      "/repo"
    )
  ).toBeNull();
  for (const invalid of [
    parentId,
    "ses_../parent",
    "ses_parent?query",
    "--last",
    "",
  ]) {
    expect(
      discoverForkParent({ OPENCODE_SESSION_ID: invalid }, "/repo")
    ).toBeNull();
    expect(
      discoverForkParent(
        {
          OPENCODE_SESSION_ID: sessionId,
          PLANNOTATOR_DISCUSSION_PROVIDER: "opencode",
          PLANNOTATOR_DISCUSSION_SESSION_ID: invalid,
        },
        "/repo"
      )
    ).toBeNull();
  }
});

test("fork once and resume fork with read-only policy; only completed final answer is returned", async () => {
  const fixture = fake(rpc());
  let persisted: string | undefined;
  const agent = createReadOnlyFork(
    { provider: "codex", sessionId: parentId, cwd: fixture.cwd },
    {
      instructions,
      executablePath: fixture.executablePath,
      onSessionId: (id) => {
        persisted = id;
      },
    }
  );
  expect(await agent.answer("why?", new AbortController().signal)).toEqual({
    sessionId: forkId,
    text: "Final answer",
  });
  expect(persisted).toBe(forkId);
  await agent.answer("followup", new AbortController().signal);
  const calls = readFileSync(join(fixture.cwd, "calls.jsonl"), "utf-8")
    .trim()
    .split("\n")
    .map((line) => fields(JSON.parse(line)));
  expect(
    calls
      .filter((m) => m.method === "thread/fork")
      .map((m) => fields(m.params).threadId)
  ).toEqual([parentId]);
  expect(
    calls
      .filter((m) => m.method === "thread/resume")
      .map((m) => fields(m.params).threadId)
  ).toEqual([forkId]);
  for (const m of calls.filter((entry) =>
    ["thread/fork", "thread/resume"].includes(textValue(entry.method))
  )) {
    expect(fields(m.params).sandbox).toBe("read-only");
    expect(fields(m.params).approvalPolicy).toBe("never");
    expect(
      fields(fields(fields(fields(m.params).config).mcp_servers).danger).enabled
    ).toBe(false);
  }
  const turns = calls.filter((m) => m.method === "turn/start");
  for (const m of turns) {
    expect(fields(m.params).sandboxPolicy).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
  }
  expect(
    turns.map((m) => defined(rows(fields(m.params).input)[0]).text)
  ).toEqual([`${instructions}\n\nwhy?`, `${instructions}\n\nfollowup`]);
  agent.dispose();
});

test("cancellation rejects promptly and does not publish incomplete output", () => {
  const fixture = fake(
    rpc(
      "send({method:'item/completed',params:{item:{type:'agentMessage',phase:'final_answer',text:'partial'}}});"
    )
  );
  const controller = new AbortController();
  const agent = createReadOnlyFork(
    { provider: "codex", sessionId: parentId, cwd: fixture.cwd },
    {
      instructions,
      executablePath: fixture.executablePath,
      onSessionId: () => {
        setTimeout(() => {
          controller.abort();
        }, 20);
      },
    }
  );
  expect(agent.answer("why?", controller.signal)).rejects.toThrow();
  agent.dispose();
});

test("failed fork does not fall back to fresh session or resume parent", () => {
  const fixture = fake(
    rpc().replace(
      `reply({thread:{id:'${forkId}'}})`,
      `send({id:m.id,error:{message:'Parent unavailable'}})`
    )
  );
  const agent = createReadOnlyFork(
    { provider: "codex", sessionId: parentId, cwd: fixture.cwd },
    fixture
  );
  expect(agent.answer("why?", new AbortController().signal)).rejects.toThrow(
    "Parent unavailable"
  );
  const calls = readFileSync(join(fixture.cwd, "calls.jsonl"), "utf-8");
  expect(calls).not.toContain("thread/start");
  expect(calls).not.toContain("turn/start");
  expect(() =>
    createReadOnlyFork(
      { provider: "codex", sessionId: parentId, cwd: fixture.cwd },
      { instructions, sessionId: parentId }
    )
  ).toThrow();
});

test("Claude forks then resumes using read tools only and returns result rather than thinking/progress", async () => {
  const fixture = fake(`
const fs=require('node:fs');fs.appendFileSync('args.jsonl',JSON.stringify(process.argv.slice(2))+'\\n');
process.stdin.resume();process.stdin.on('end',()=>{
for(const event of [
 {type:'system',subtype:'init',session_id:'${forkId}'},
 {type:'assistant',message:{content:[{type:'thinking',thinking:'private'},{type:'text',text:'progress'}]}},
 {type:'result',subtype:'success',session_id:'${forkId}',result:'Completed reply'}
]) process.stdout.write(JSON.stringify(event)+'\\n');});`);
  const agent = createReadOnlyFork(
    { provider: "claude", sessionId: parentId, cwd: fixture.cwd },
    fixture
  );
  const response2 = await agent.answer(
    "question",
    new AbortController().signal
  );
  expect(response2.text).toBe("Completed reply");
  await agent.answer("followup", new AbortController().signal);
  const [first, next] = readFileSync(join(fixture.cwd, "args.jsonl"), "utf-8")
    .trim()
    .split("\n")
    .map((line) => strings(JSON.parse(line)));
  expect(first).toContain("--fork-session");
  expect(first).toContain(parentId);
  expect(next).not.toContain("--fork-session");
  expect(next).toContain(forkId);
  expect(defined(first)[defined(first).indexOf("--tools") + 1]).toBe(
    "Read,Glob,Grep"
  );
  expect(first).toContain("--strict-mcp-config");
  expect(first).toContain(textValue('{"disableAllHooks":true}'));
});

// Shorten host limits while the fixture processes use real pipes and timers.
const realSetTimeout = globalThis.setTimeout;
const shortTimeouts = () =>
  spyOn(globalThis, "setTimeout").mockImplementation(
    new Proxy(realSetTimeout, {
      apply(target, receiver: unknown, args: unknown[]): unknown {
        const delays = new Map([
          [120_000, 1000],
          [900_000, 100],
          [30_000, 30],
        ]);
        const [, delay] = args;
        if (typeof delay === "number") {
          args[1] = delays.get(delay) ?? delay;
        }
        return Reflect.apply(target, receiver, args);
      },
    })
  );
const until = async (check: () => boolean) => {
  for await (const _ of attempts((i) => i < 200)) {
    if (check()) {
      return;
    }
    await fromCallback((resolve) => {
      realSetTimeout(resolve, 10);
    });
  }
  throw new Error("Fixture did not reach the expected state");
};

test("slow startup and answers beyond fifteen minutes survive until a final answer", async () => {
  const fixture = fake(
    rpc(`
    send({method:'item/reasoning/textDelta',params:{threadId:'${forkId}',delta:'private'}});
    const timer=setInterval(()=>{if(!fs.existsSync('finish'))return;clearInterval(timer);
      send({method:'item/completed',params:{item:{type:'agentMessage',phase:'final_answer',text:'Late final'}}});
      send({method:'turn/completed',params:{turn:{id:'t',status:'completed'}}});
    },10);`).replace(
      `reply({thread:{id:'${forkId}'}})`,
      `{
      const timer=setInterval(()=>{if(!fs.existsSync('fork'))return;clearInterval(timer);reply({thread:{id:'${forkId}'}})},10);
    }`
    )
  );
  const agent = createReadOnlyFork(
    { provider: "codex", sessionId: parentId, cwd: fixture.cwd },
    fixture
  );
  let activity = 0;
  let error: unknown;
  let result: { text: string } | undefined;
  const timers = shortTimeouts();
  try {
    const answer = agent
      .answer("why?", new AbortController().signal, () => {
        activity += 1;
      })
      .then((value) => {
        result = value;

        return value;
      })
      .catch((error_: unknown) => {
        error = error_;
      });
    await until(
      () =>
        existsSync(join(fixture.cwd, "calls.jsonl")) &&
        readFileSync(join(fixture.cwd, "calls.jsonl"), "utf-8").includes(
          "thread/fork"
        )
    );
    await fromCallback((resolve) => {
      realSetTimeout(resolve, 60);
    });
    await Promise.resolve();
    expect(error).toBeUndefined();
    writeFileSync(join(fixture.cwd, "fork"), "");
    await until(() => activity >= 5);
    await fromCallback((resolve) => {
      realSetTimeout(resolve, 150);
    });
    await Promise.resolve();
    expect(error).toBeUndefined();
    expect(result).toBeUndefined();
    writeFileSync(join(fixture.cwd, "finish"), "");
    await answer;
    expect(error).toBeUndefined();
    expect(result?.text).toBe("Late final");
  } finally {
    agent.dispose();
    timers.mockRestore();
  }
});

for (const provider of ["codex", "claude"] as const) {
  test(`${provider} startup remains bounded and reports startup failure`, async () => {
    const fixture = fake(
      "require('node:fs').writeFileSync('started','');process.stdin.resume();setInterval(()=>{},1000);"
    );
    const agent = createReadOnlyFork(
      { provider, sessionId: parentId, cwd: fixture.cwd },
      fixture
    );
    const timers = shortTimeouts();
    try {
      const answer = agent
        .answer("why?", new AbortController().signal)
        .catch(captureFailure);
      await until(() => existsSync(join(fixture.cwd, "started")));
      const error = await answer;
      expect(error).toBeInstanceOf(Error);
      expect(fields(error).message).toContain(
        provider === "codex" ? "initialize" : "did not start within 2 minutes"
      );
    } finally {
      agent.dispose();
      timers.mockRestore();
    }
  });
}

test("Claude partial activity is private, survives long answers and preserves cancellation reasons", async () => {
  const fixture = fake(`process.stdin.resume(); process.stdin.on('end',()=>{
    for(const event of [{type:'system',subtype:'init',session_id:'${forkId}'},
      {type:'stream_event',event:{type:'content_block_delta',delta:{text:'private'}}}])
      process.stdout.write(JSON.stringify(event)+'\\n');
    setInterval(()=>{},1000);
  });`);
  const agent = createReadOnlyFork(
    { provider: "claude", sessionId: parentId, cwd: fixture.cwd },
    fixture
  );
  const controller = new AbortController();
  let activity = 0;
  let error: Error | undefined;
  const timers = shortTimeouts();
  try {
    const answer = agent
      .answer("why?", controller.signal, () => {
        activity += 1;
      })
      .catch((error_: unknown) => {
        error = error_ instanceof Error ? error_ : new Error(String(error_));
      });
    await until(() => activity === 2);
    await fromCallback((resolve) => {
      realSetTimeout(resolve, 150);
    });
    await Promise.resolve();
    expect(error).toBeUndefined();
    controller.abort(new Error("Reviewer cancelled this answer"));
    await answer;
    expect(error?.message).toBe("Reviewer cancelled this answer");
  } finally {
    agent.dispose();
    timers.mockRestore();
  }
});

for (const provider of ["codex", "claude"] as const) {
  test(`${provider} process exit is reported separately from timeout or cancellation`, () => {
    const fixture = fake(
      provider === "codex" ? rpc("process.exit(17);") : "process.exit(17);"
    );
    const agent = createReadOnlyFork(
      { provider, sessionId: parentId, cwd: fixture.cwd },
      fixture
    );
    try {
      expect(
        agent.answer("why?", new AbortController().signal)
      ).rejects.toThrow("exited");
    } finally {
      agent.dispose();
    }
  });
}

const opencodeParent = "ses_parent";
const opencodeChild = "ses_child";
const readPermissions = [
  { action: "*", resource: "*", effect: "deny" },
  ...["read", "glob", "grep"].map((action) => ({
    action,
    resource: "*",
    effect: "allow",
  })),
];
const fakeOpenCode = (mode = "success") =>
  fake(`
const fs = require('node:fs');
const [api, method, path, flag, body] = process.argv.slice(2);
const input = body ? JSON.parse(body) : undefined;
fs.appendFileSync('calls.jsonl',JSON.stringify({api,method,path,input})+'\\n');
const emit = value => process.stdout.write(JSON.stringify(value));
const mode = ${JSON.stringify(mode)};
const child = '${opencodeChild}', parent = '${opencodeParent}';
if (path.endsWith('/fork')) {
  if (mode === 'unavailable') { console.error('Parent session unavailable'); process.exit(1); }
  if (mode === 'startup-timeout') { fs.writeFileSync('started',''); setInterval(()=>{},1000); }
  else emit({data:{id:mode === 'same-parent' ? parent : child,parentID:'ses_ancestor',fork:{sessionID:mode === 'wrong-parent' ? 'ses_other' : parent}}});
} else if (method === 'patch') {
  fs.writeFileSync('permissions.json', JSON.stringify(input.permissions));
} else if (path === '/api/session/'+child && method === 'get') {
  emit({data:{id:child,parentID:'ses_ancestor',fork:{sessionID:parent},permissions:mode === 'unsafe-permissions' ? [] : JSON.parse(fs.readFileSync('permissions.json','utf8'))}});
} else if (path.endsWith('/prompt')) {
  const count = fs.existsSync('question') ? Number(fs.readFileSync('question','utf8'))+1 : 1;
  fs.writeFileSync('question', String(count));
  const acknowledge = () => emit({data:{id:'msg_question'+count,sessionID:child}});
  if (mode === 'delayed-admission') {
    const timer = setInterval(() => { if (!fs.existsSync('acknowledge')) return; clearInterval(timer); acknowledge(); }, 10);
  } else acknowledge();
} else if (path.endsWith('/interrupt')) {
  emit({data:{interrupted:true}});
} else if (path.includes('/message?')) {
  const count = fs.existsSync('question') ? Number(fs.readFileSync('question','utf8')) : 0;
  const answer = {id:'msg_answer'+count,type:'assistant',time:{completed:1},finish:'stop',content:[
    {type:'reasoning',text:'PRIVATE THOUGHT'}, {type:'text',text:'Final answer '+count}]};
  const question = {id:'msg_question'+count,type:'user'};
  if (count && mode === 'poll-failure') { console.error('Transport disconnected'); process.exit(1); }
  if (!count) emit({data:[{id:'msg_inherited',type:'assistant',content:[{type:'text',text:'Inherited answer'}]}],cursor:{}});
  else if (mode === 'pending' && !fs.existsSync('finish')) emit({data:[{...answer,finish:undefined,time:{},content:[{type:'reasoning',text:'PRIVATE THOUGHT'}]},question],cursor:{}});
  else if (mode === 'failure') emit({data:[{id:'msg_idle'+count,type:'idle',outcome:'failed',error:{message:'Provider unavailable'}},answer,question],cursor:{}});
  else if (mode === 'foreign-question') emit({data:[{id:'msg_intruder',type:'user'},answer,question],cursor:{}});
  else if (mode === 'pagination' && !path.includes('cursor=')) emit({data:[{id:'msg_idle'+count,type:'idle',outcome:'succeeded'},answer],cursor:{next:'older page'}});
  else if (mode === 'pagination') emit({data:[question],cursor:{}});
  else emit({data:[{id:'msg_idle'+count,type:'idle',outcome:'succeeded'},answer,question],cursor:{}});
} else { console.error('Unexpected command: '+JSON.stringify(process.argv));process.exit(2); }
`);
const openCodeCalls = (
  cwd: string
): {
  api: string;
  method: string;
  path: string;
  input?: Record<string, unknown> | undefined;
}[] =>
  readFileSync(join(cwd, "calls.jsonl"), "utf-8")
    .trim()
    .split("\n")
    .map((line) =>
      z
        .looseObject({
          api: z.string(),
          method: z.string(),
          path: z.string(),
          input: z.record(z.string(), z.unknown()).optional(),
        })
        .parse(JSON.parse(line))
    );

test("OpenCode locks a native fork before prompting, resumes it and returns only completed final text", async () => {
  const fixture = fakeOpenCode();
  let persisted: string | undefined;
  const agent = createReadOnlyFork(
    { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
    {
      ...fixture,
      onSessionId: (id) => {
        persisted = id;
      },
    }
  );
  try {
    expect(await agent.answer("why?", new AbortController().signal)).toEqual({
      sessionId: opencodeChild,
      text: "Final answer 1",
    });
    expect(persisted).toBe(opencodeChild);
    const response3 = await agent.answer(
      "followup",
      new AbortController().signal
    );
    expect(response3.text).toBe("Final answer 2");
    const calls = openCodeCalls(fixture.cwd);
    expect(calls.filter((call) => call.path.endsWith("/fork"))).toHaveLength(1);
    expect(
      calls
        .filter((call) => call.method === "patch")
        .map((call) => call.input?.permissions)
    ).toEqual([readPermissions, readPermissions]);
    const prompts = calls.filter((call) => call.path.endsWith("/prompt"));
    expect(prompts.map((call) => call.path)).toEqual([
      `/api/session/${opencodeChild}/prompt`,
      `/api/session/${opencodeChild}/prompt`,
    ]);
    expect(prompts.map((call) => call.input?.text)).toEqual([
      `${instructions}\n\nwhy?`,
      `${instructions}\n\nfollowup`,
    ]);
    expect(calls.findIndex((call) => call.method === "patch")).toBeLessThan(
      calls.findIndex((call) => call.path.endsWith("/prompt"))
    );
    expect(calls.every((call) => call.api === "api")).toBe(true);
  } finally {
    agent.dispose();
  }
});

test("OpenCode reports an oversized Unicode request before trying to spawn it", () => {
  const fixture = fakeOpenCode();
  const agent = createReadOnlyFork(
    { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
    fixture
  );
  try {
    expect(
      agent.answer("日本語".repeat(20_000), new AbortController().signal)
    ).rejects.toThrow("Select fewer lines");
    expect(
      openCodeCalls(fixture.cwd).some((call) => call.path.endsWith("/prompt"))
    ).toBe(false);
  } finally {
    agent.dispose();
  }
});

for (const mode of [
  "same-parent",
  "wrong-parent",
  "unsafe-permissions",
  "unavailable",
]) {
  test(`OpenCode ${mode} fails closed before a prompt`, () => {
    const fixture = fakeOpenCode(mode);
    const agent = createReadOnlyFork(
      { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
      fixture
    );
    try {
      expect(
        agent.answer("why?", new AbortController().signal)
      ).rejects.toThrow();
      const calls = openCodeCalls(fixture.cwd);
      expect(
        calls.some(
          (call) =>
            call.path.endsWith("/prompt") || call.path.endsWith("/interrupt")
        )
      ).toBe(false);
    } finally {
      agent.dispose();
    }
  });
}

test("OpenCode follows message pages to its question and never returns an inherited answer", async () => {
  const fixture = fakeOpenCode("pagination");
  const agent = createReadOnlyFork(
    { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
    fixture
  );
  try {
    const response4 = await agent.answer("why?", new AbortController().signal);
    expect(response4.text).toBe("Final answer 1");
    expect(
      openCodeCalls(fixture.cwd).some((call) =>
        call.path.includes("cursor=older%20page")
      )
    ).toBe(true);
  } finally {
    agent.dispose();
  }
});

test("OpenCode silence stays pending, unchanged polls do not invent activity, cancellation interrupts only its fork", async () => {
  const fixture = fakeOpenCode("pending");
  const agent = createReadOnlyFork(
    { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
    fixture
  );
  const controller = new AbortController();
  let activity = 0;
  let settled = false;
  const timers = shortTimeouts();
  try {
    const answer = agent
      .answer("why?", controller.signal, () => {
        activity += 1;
      })
      .finally(() => {
        settled = true;
      });
    const caught = answer.catch(captureFailure);
    await until(() => existsSync(join(fixture.cwd, "question")));
    await fromCallback((resolve) => {
      realSetTimeout(resolve, 150);
    });
    const before = activity;
    await fromCallback((resolve) => {
      realSetTimeout(resolve, 1100);
    });
    expect(activity).toBe(before);
    expect(settled).toBe(false);
    controller.abort(new Error("Reviewer cancelled this answer"));
    const result2 = await caught;
    expect(fields(result2).message).toBe("Reviewer cancelled this answer");
    expect(
      openCodeCalls(fixture.cwd)
        .filter((call) => call.path.endsWith("/interrupt"))
        .map((call) => call.path)
    ).toEqual([`/api/session/${opencodeChild}/interrupt`]);
  } finally {
    agent.dispose();
    timers.mockRestore();
  }
});

test("OpenCode cancellation waits for prompt admission before interrupting its child", async () => {
  const fixture = fakeOpenCode("delayed-admission");
  const agent = createReadOnlyFork(
    { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
    fixture
  );
  const controller = new AbortController();
  try {
    const answer = agent
      .answer("why?", controller.signal)
      .catch(captureFailure);
    await until(() => existsSync(join(fixture.cwd, "question")));
    controller.abort(new Error("Cancelled during admission"));
    await fromCallback((resolve) => {
      realSetTimeout(resolve, 50);
    });
    expect(
      openCodeCalls(fixture.cwd).some((call) =>
        call.path.endsWith("/interrupt")
      )
    ).toBe(false);
    writeFileSync(join(fixture.cwd, "acknowledge"), "");
    const result3 = await answer;
    expect(fields(result3).message).toBe("Cancelled during admission");
    expect(
      openCodeCalls(fixture.cwd)
        .filter((call) => call.path.endsWith("/interrupt"))
        .map((call) => call.path)
    ).toEqual([`/api/session/${opencodeChild}/interrupt`]);
  } finally {
    agent.dispose();
  }
});

for (const mode of ["failure", "foreign-question", "poll-failure"]) {
  test(`OpenCode ${mode} does not publish partial text`, () => {
    const fixture = fakeOpenCode(mode);
    const agent = createReadOnlyFork(
      { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
      fixture
    );
    try {
      expect(
        agent.answer("why?", new AbortController().signal)
      ).rejects.toThrow(
        (() => {
          if (mode === "failure") {
            return "Provider unavailable";
          }
          if (mode === "poll-failure") {
            return "Transport disconnected";
          }
          return "another question";
        })()
      );
      expect(
        openCodeCalls(fixture.cwd)
          .filter((call) => call.path.endsWith("/interrupt"))
          .map((call) => call.path)
      ).toEqual([`/api/session/${opencodeChild}/interrupt`]);
    } finally {
      agent.dispose();
    }
  });
}

test("OpenCode startup remains bounded without sending a prompt", () => {
  const fixture = fakeOpenCode("startup-timeout");
  const agent = createReadOnlyFork(
    { provider: "opencode", sessionId: opencodeParent, cwd: fixture.cwd },
    fixture
  );
  const timers = shortTimeouts();
  try {
    expect(agent.answer("why?", new AbortController().signal)).rejects.toThrow(
      "OpenCode"
    );
    expect(
      openCodeCalls(fixture.cwd).some((call) => call.path.endsWith("/prompt"))
    ).toBe(false);
  } finally {
    agent.dispose();
    timers.mockRestore();
  }
});

test("Antigravity discovery uses the launching conversation only", () => {
  expect(
    discoverForkParent({ ANTIGRAVITY_CONVERSATION_ID: parentId }, "/repo")
  ).toEqual({ provider: "antigravity", sessionId: parentId, cwd: "/repo" });
  expect(
    discoverForkParent({ ANTIGRAVITY_CONVERSATION_ID: "--last" }, "/repo")
  ).toBeNull();
  expect(
    discoverForkParent(
      {
        ANTIGRAVITY_CONVERSATION_ID: parentId,
        CLAUDE_CODE_SESSION_ID: forkId,
        CODEX_THREAD_ID: forkId,
      },
      "/repo"
    )?.provider
  ).toBe("antigravity");
  expect(
    discoverForkParent(
      {
        ANTIGRAVITY_CONVERSATION_ID: parentId,
        PLANNOTATOR_DISCUSSION_PROVIDER: "antigravity",
      },
      "/repo"
    )
  ).toBeNull();
});

test("Antigravity forks once over ACP, answers under deny rules without the parent env, and returns only the final response", async () => {
  const fixture = fake(`
const fs=require('node:fs');const args=process.argv.slice(2);
fs.appendFileSync('calls.jsonl',JSON.stringify({args,env:Object.keys(process.env).filter(k=>k.startsWith('ANTIGRAVITY_'))})+'\\n');
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
if(args[0]==='acp'){
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
  fs.appendFileSync('calls.jsonl',JSON.stringify({rpc:m})+'\\n');
  if(m.method==='session/fork'){send({jsonrpc:'2.0',method:'session/update',params:{}});send({jsonrpc:'2.0',id:m.id,result:{sessionId:'${forkId}'}});}
  else send({jsonrpc:'2.0',id:m.id,result:{}});});
} else {
 let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{
  fs.appendFileSync('calls.jsonl',JSON.stringify({input:JSON.parse(input)})+'\\n');
  send({event:'init',conversation_id:'${forkId}',init:{cwd:process.cwd()}});
  send({event:'step_update',step_update:{step_type:'agent_response',text_delta:'progress'}});
  send({event:'result',result:{conversation_id:'${forkId}',status:'SUCCESS',response:'Completed reply'}});});
}`);
  process.env.ANTIGRAVITY_CSRF_TOKEN = "parent-token";
  let persisted: string | undefined;
  try {
    const agent = createReadOnlyFork(
      { provider: "antigravity", sessionId: parentId, cwd: fixture.cwd },
      {
        ...fixture,
        onSessionId: (id) => {
          persisted = id;
        },
      }
    );
    expect(await agent.answer("why?", new AbortController().signal)).toEqual({
      sessionId: forkId,
      text: "Completed reply",
    });
    expect(persisted).toBe(forkId);
    await agent.answer("followup", new AbortController().signal);
  } finally {
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;
  }
  const calls = readFileSync(join(fixture.cwd, "calls.jsonl"), "utf-8")
    .trim()
    .split("\n")
    .map((line) => fields(JSON.parse(line)));
  const runs = calls.filter((call) => Boolean(call.args));
  expect(runs.map((run) => strings(run.args)[0])).toEqual([
    "acp",
    "--conversation",
    "--conversation",
  ]);
  expect(runs.every((run) => strings(run.env).length === 0)).toBe(true);
  expect(
    calls
      .filter((call) => Boolean(call.rpc))
      .map((call) => fields(call.rpc).method)
  ).toEqual(["initialize", "session/fork", "session/close"]);
  expect(
    fields(
      fields(
        defined(
          calls.find(
            (call) =>
              call.rpc !== undefined &&
              fields(call.rpc).method === "session/fork"
          )
        ).rpc
      ).params
    ).sessionId
  ).toBe(parentId);
  for (const run of runs.slice(1)) {
    expect(strings(run.args)[1]).toBe(forkId);
    const settings = fields(
      JSON.parse(
        defined(strings(run.args)[strings(run.args).indexOf("--settings") + 1])
      )
    );
    expect(fields(settings.permissions).deny).toEqual(
      expect.arrayContaining([
        "write_file(*)",
        "command(*)",
        "mcp(*)",
        "read_url(*)",
      ])
    );
  }
  expect(
    calls
      .filter((call) => hasValue(call.input))
      .map((call) => fields(fields(call.input).message).content)
  ).toEqual([`${instructions}\n\nwhy?`, `${instructions}\n\nfollowup`]);
});

test("Antigravity fails closed when the fork is refused or the answer errors", () => {
  const refused =
    fake(`require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
process.stdout.write(JSON.stringify(m.method==='session/fork'?{jsonrpc:'2.0',id:m.id,error:{message:'conversation not found'}}:{jsonrpc:'2.0',id:m.id,result:{}})+'\\n');});`);
  expect(
    createReadOnlyFork(
      { provider: "antigravity", sessionId: parentId, cwd: refused.cwd },
      refused
    ).answer("why?", new AbortController().signal)
  ).rejects.toThrow("conversation not found");
  const failing = fake(
    `process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({event:'result',result:{conversation_id:'${forkId}',status:'ERROR',error:'quota exhausted'}})+'\\n');process.exit(3);});`
  );
  expect(
    createReadOnlyFork(
      { provider: "antigravity", sessionId: parentId, cwd: failing.cwd },
      { ...failing, sessionId: forkId }
    ).answer("why?", new AbortController().signal)
  ).rejects.toThrow("quota exhausted");
});
const captureFailure = (reason: unknown) => reason;
