import { describe, expect, test } from "bun:test";

import type { GuideDiffRef } from "./guide";
import {
  GUIDE_SNAPSHOT_SCRIPT_ID,
  createGuideHtml,
  detectGuideLanguages,
  escapeJsonForHtmlScript,
  guideExportFilename,
  guideLanguageForPath,
  listGuidePatchFiles,
  normalizeGuideViewerBaseUrl,
  parseGuideSnapshot,
  parseGuideSnapshotJson,
  readEmbeddedGuideSnapshot,
  renderGuideFallbackHtml,
} from "./guide-format";
import type { GuideSnapshotV1 } from "./guide-format";
import {
  FIXTURE_PATCH_TS_JSON,
  FIXTURE_V1_FOCUSED,
  FIXTURE_V1_LOCAL,
  FIXTURE_V1_PR,
  GUIDE_SNAPSHOT_FIXTURES,
} from "./guide-format-fixtures";
import { required } from "./project.ts";

const VIEWER = {
  baseUrl: "https://guides.show/v1/",
  js: "viewer.8f3a2c.js",
  css: "viewer.8f3a2c.css",
  jsIntegrity: "sha384-AAAA",
  cssIntegrity: "sha384-BBBB",
  langs: {
    typescript: "langs/typescript.ab12.js",
    json: "langs/json.cd34.js",
    python: "langs/python.ef56.js",
  },
};

/**
 * Read the embedded snapshot back the way the viewer boots: through
 * `readEmbeddedGuideSnapshot` over a document that resolves elements by id, so a
 * writer/reader script-id divergence fails every export test below.
 */
const snapshotFromHtml = (html: string): GuideSnapshotV1 => {
  const doc = {
    getElementById(id: string) {
      const match = new RegExp(
        `<script id="${id}" type="application/json">([\\s\\S]*?)</script>`,
        "u"
      ).exec(html);
      return match ? { textContent: match[1] ?? null } : null;
    },
  };
  const parsed = readEmbeddedGuideSnapshot(doc);
  if (!parsed) {
    throw new Error("snapshot script missing");
  }
  if (!parsed.ok) {
    throw new Error(`${parsed.error.path}: ${parsed.error.message}`);
  }
  return parsed.value;
};

describe("compatibility: every shipped fixture parses with the current parser", () => {
  // This is the promise behind pinned exports (D8/D10). If this fails, an old
  // export would no longer open in the newest viewer — bump the version, don't
  // edit the fixture.
  for (const { name, snapshot } of GUIDE_SNAPSHOT_FIXTURES) {
    test(name, () => {
      const parsed = parseGuideSnapshot(structuredClone(snapshot));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.guide.reviewed).toHaveLength(
          parsed.value.guide.sections.length
        );
        expect(parsed.value.source.kind).toBe(snapshot.source.kind);
      }
    });
  }
});

describe("parseGuideSnapshot rejects what it must", () => {
  const cases: [string, (s: GuideSnapshotV1) => void, string][] = [
    [
      "unknown top-level field",
      (s) => {
        Object.defineProperty(s, "annotations", {
          enumerable: true,
          value: [],
        });
      },
      "$",
    ],
    [
      "unknown guide field",
      (s) => {
        Object.defineProperty(s.guide, "saved", {
          enumerable: true,
          value: true,
        });
      },
      "$.guide",
    ],
    [
      "unknown section field",
      (s) => {
        Object.defineProperty(required(s.guide.sections[0]), "order", {
          enumerable: true,
          value: 1,
        });
      },
      "$.guide.sections[0]",
    ],
    [
      "wrong version",
      (s) => {
        Object.defineProperty(s, "version", { enumerable: true, value: 2 });
      },
      "$.version",
    ],
    [
      "wrong kind",
      (s) => {
        Object.defineProperty(s, "kind", { enumerable: true, value: "nope" });
      },
      "$.kind",
    ],
    [
      "non-boolean reviewed",
      (s) => {
        Object.defineProperty(s.guide, "reviewed", {
          enumerable: true,
          value: ["yes"],
        });
      },
      "$.guide.reviewed[0]",
    ],
    [
      "empty sections",
      (s) => {
        Object.defineProperty(s.guide, "sections", {
          enumerable: true,
          value: [],
        });
      },
      "$.guide.sections",
    ],
    [
      "bad source kind",
      (s) => {
        Object.defineProperty(s.source, "kind", {
          enumerable: true,
          value: "branch",
        });
      },
      "$.source.kind",
    ],
    [
      "pr without url",
      (s) => {
        Object.defineProperty(s.source, "pr", {
          enumerable: true,
          value: { number: 1 },
        });
      },
      "$.source.pr.url",
    ],
    [
      "bad platform",
      (s) => {
        Object.defineProperty(s.source, "pr", {
          value: { url: "https://x", platform: "bitbucket" },
        });
      },
      "$.source.pr.platform",
    ],
    // Rendered into an href on hosted pages: only web URLs.
    [
      "pr url with a script scheme",
      (s) => {
        Object.defineProperty(s.source, "pr", {
          value: { url: ["javascript", "alert(1)"].join(":") },
        });
      },
      "$.source.pr.url",
    ],
    [
      "missing rawPatch",
      (s) => {
        Reflect.deleteProperty(s.review, "rawPatch");
      },
      "$.review.rawPatch",
    ],
    [
      "bad exportedAt",
      (s) => {
        Object.defineProperty(s, "exportedAt", {
          enumerable: true,
          value: "yesterday",
        });
      },
      "$.exportedAt",
    ],
  ];
  for (const [name, mutate, path] of cases) {
    test(name, () => {
      const s = structuredClone(FIXTURE_V1_PR);
      mutate(s);
      const parsed = parseGuideSnapshot(s);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error.path).toBe(path);
      }
    });
  }

  test("reviewed is normalized to sections.length (pad + truncate)", () => {
    const s: GuideSnapshotV1 = structuredClone(FIXTURE_V1_LOCAL);
    Object.assign(s.guide, { reviewed: [true, false, true, true] });
    const parsed = parseGuideSnapshot(s);
    expect(parsed.ok && parsed.value.guide.reviewed).toEqual([true, false]);
    Object.assign(s.guide, { reviewed: [] });
    const parsed2 = parseGuideSnapshot(s);
    expect(parsed2.ok && parsed2.value.guide.reviewed).toEqual([false, false]);
  });

  test("invalid JSON text is a parse error, not a throw", () => {
    const parsed = parseGuideSnapshotJson("{nope");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.path).toBe("$");
    }
  });
});
const edit = (path: string) =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,4 +1,4 @@\n-old();\n+work();\n\n keep();\n\n`;

describe("createGuideHtml", () => {
  test("a patch line containing </script> cannot terminate the snapshot element", () => {
    const html = createGuideHtml(FIXTURE_V1_LOCAL, { viewer: VIEWER });
    // The raw string must not appear anywhere in the document…
    expect(html).not.toContain("'</script><!--'");
    // …and the embedded JSON must round-trip byte-for-byte.
    expect(snapshotFromHtml(html).review.rawPatch).toBe(FIXTURE_PATCH_TS_JSON);
  });

  test("escapeJsonForHtmlScript escapes &, <, >, U+2028, U+2029 as JSON unicode escapes", () => {
    const escaped = escapeJsonForHtmlScript(
      JSON.stringify("a<b>&c\u2028d\u2029")
    );
    expect(escaped).not.toMatch(/[<>&\u2028\u2029]/u);
    expect(JSON.parse(escaped)).toBe("a<b>&c\u2028d\u2029");
  });

  test("pins the exact viewer build with integrity and preloads only detected languages", () => {
    const html = createGuideHtml(FIXTURE_V1_LOCAL, { viewer: VIEWER });
    expect(html).toContain(
      'src="https://guides.show/v1/viewer.8f3a2c.js" integrity="sha384-AAAA"'
    );
    expect(html).toContain(
      'href="https://guides.show/v1/viewer.8f3a2c.css" integrity="sha384-BBBB"'
    );
    expect(html).toContain("langs/typescript.ab12.js");
    expect(html).toContain("langs/json.cd34.js");
    expect(html).not.toContain("langs/python.ef56.js");
  });

  test("CSP allows only the viewer origin, inline styles, and blob workers", () => {
    const html = createGuideHtml(FIXTURE_V1_LOCAL, { viewer: VIEWER });
    const [, csp] = required(
      /Content-Security-Policy" content="(?<policy>[^"]+)"/u.exec(html)
    );
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(
      "script-src https://guides.show 'wasm-unsafe-eval' blob:"
    );
    expect(csp).toContain("connect-src https://guides.show");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("http:");
  });

  test("the no-JS fallback body carries the guide text and the PR link", () => {
    const html = createGuideHtml(FIXTURE_V1_PR, { viewer: VIEWER });
    const body = html.slice(
      html.indexOf('<div id="root">'),
      html.indexOf(`<script id="${GUIDE_SNAPSHOT_SCRIPT_ID}"`)
    );
    expect(body).toContain("PR: auth token refresh");
    expect(body).toContain("Guard the refresh entry point");
    expect(body).toContain("<code>src/auth.ts</code>");
    expect(body).toContain('href="https://github.com/acme/demo/pull/42"');
  });

  test("a whole-file block shows the same numbered lines as its range, without the mail that follows", () => {
    // Blank context lines as `diff.suppressBlankEmpty` leaves them.

    const move =
      "diff --git a/c.ts b/d.ts\nsimilarity index 100%\nrename from c.ts\nrename to d.ts\n";
    const mail = `-- \n2.43.0\n\nFrom ${"a".repeat(40)} Mon Sep 17 00:00:00 2001\nSubject: next\n\n---\n 1 file changed, 1 insertion(+)\n\n`;
    const code = (ref: GuideDiffRef) => {
      const base = FIXTURE_V1_FOCUSED;
      const s: GuideSnapshotV1 = {
        ...base,
        review: {
          ...base.review,
          rawPatch: edit("a.ts") + mail + move + mail + edit("b.ts"),
        },
        guide: {
          ...base.guide,
          sections: [{ ...required(base.guide.sections[0]), diffs: [ref] }],
        },
      };
      return required(
        /<pre class="pgr-code">(?<body>.*?)<\/pre>/su.exec(
          renderGuideFallbackHtml(s)
        )
      )[1];
    };
    const whole = code({ id: "b1", file: "a.ts", summary: "" });
    expect(
      [
        ...required(whole).matchAll(
          /<span class="pgr-number">(?<oldLine>\d*)<\/span><span class="pgr-number">(?<newLine>\d*)<\/span><code>(?<code>.*?)<\/code>/gu
        ),
      ].map((row) => row.slice(1))
    ).toEqual([
      ["1", "", "-old();"],
      ["", "1", "+work();"],
      ["2", "2", " "],
      ["3", "3", " keep();"],
      ["4", "4", " "],
    ]);
    expect(whole).toBe(
      code({
        id: "b1",
        file: "a.ts",
        summary: "",
        oldRange: { start: 1, end: 4 },
        newRange: { start: 1, end: 4 },
      })
    );
    // A file with no lines to number shows its header alone.
    expect(
      required(code({ id: "b1", file: "d.ts", summary: "" })).trimEnd()
    ).toBe(move.trimEnd());
  });

  test("HTML-significant characters in guide text are escaped in the fallback body", () => {
    const s: GuideSnapshotV1 = {
      ...FIXTURE_V1_LOCAL,
      guide: {
        ...FIXTURE_V1_LOCAL.guide,
        title: '<img src=x onerror=alert(1)> "quoted"',
      },
    };
    const html = createGuideHtml(s, { viewer: VIEWER });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  test("document overhead beyond the snapshot stays small (D1)", () => {
    const html = createGuideHtml(FIXTURE_V1_LOCAL, { viewer: VIEWER });
    const snapshotBytes = new TextEncoder().encode(
      escapeJsonForHtmlScript(JSON.stringify(FIXTURE_V1_LOCAL))
    ).byteLength;
    const overhead = new TextEncoder().encode(html).byteLength - snapshotBytes;
    expect(overhead).toBeLessThan(6000);
  });

  test("refuses a non-https viewer base (except http localhost)", () => {
    expect(() =>
      createGuideHtml(FIXTURE_V1_LOCAL, {
        viewer: { ...VIEWER, baseUrl: ["javascript", "alert(1)"].join(":") },
      })
    ).toThrow();
    expect(() =>
      createGuideHtml(FIXTURE_V1_LOCAL, {
        viewer: { ...VIEWER, baseUrl: "http://evil.example/v1/" },
      })
    ).toThrow();
    expect(() =>
      createGuideHtml(FIXTURE_V1_LOCAL, {
        viewer: { ...VIEWER, baseUrl: "http://localhost:5173/" },
      })
    ).not.toThrow();
  });
});

describe("normalizeGuideViewerBaseUrl", () => {
  test("strips credentials, query and hash; forces trailing slash", () => {
    const url = normalizeGuideViewerBaseUrl(
      "https://user:pw@guides.show/v1?x=1#y"
    );
    expect(url?.href).toBe("https://guides.show/v1/");
  });
  test("rejects non-https and garbage", () => {
    expect(normalizeGuideViewerBaseUrl("ftp://guides.show/")).toBeNull();
    expect(normalizeGuideViewerBaseUrl("not a url")).toBeNull();
  });
});

describe("language detection", () => {
  test("maps common extensions and special basenames", () => {
    expect(guideLanguageForPath("src/a.ts")).toBe("typescript");
    expect(guideLanguageForPath("src/a.tsx")).toBe("tsx");
    expect(guideLanguageForPath("Dockerfile")).toBe("docker");
    expect(guideLanguageForPath("build/Makefile")).toBe("make");
    expect(guideLanguageForPath("README")).toBeUndefined();
    expect(guideLanguageForPath("weird.unknownext")).toBeUndefined();
  });
  test("detectGuideLanguages is sorted and deduplicated across the whole patch", () => {
    expect(detectGuideLanguages(FIXTURE_PATCH_TS_JSON)).toEqual([
      "json",
      "typescript",
    ]);
  });
  test("listGuidePatchFiles resolves the post-image path per chunk", () => {
    expect(
      listGuidePatchFiles(FIXTURE_PATCH_TS_JSON).map((f) => f.path)
    ).toEqual(["src/auth.ts", "package.json"]);
  });
});

describe("guideExportFilename", () => {
  test("slugs punctuation and diacritics, bounds length, always has a stem", () => {
    expect(guideExportFilename("Auth: token refresh (v2)!")).toBe(
      "guided-review-auth-token-refresh-v2.html"
    );
    expect(guideExportFilename("Éclair déjà vu")).toBe(
      "guided-review-eclair-deja-vu.html"
    );
    expect(guideExportFilename("🎉🎉")).toBe("guided-review-export.html");
    expect(guideExportFilename("x".repeat(200)).length).toBeLessThanOrEqual(
      "guided-review-".length + 80 + ".html".length
    );
  });
});
