#!/usr/bin/env bash
# Vendor shared modules into generated/ for Pi extension.
# Single source of truth — used by both `npm run build` and CI test workflow.
set -euo pipefail
cd "$(dirname "$0")"

rm -rf generated
mkdir -p generated generated/ai/providers

# Modules that MOVED to @plannotator/core — vendor the real impl from core.
for f in feedback-templates project diff-type review-prompt guide-prompt favicon forge-refs code-file annotatable annotation-threads diagram-anchor html-anchor markdown-structure question-block text-cut server-session external-annotation agent-jobs agent-terminal source-save open-in-apps diff-paths diff-files source-line patch-hunks patch-sections guide guide-blocks guide-format guide-viewer-manifest compress crypto agent-session; do
  src="../../packages/core/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/core/%s.ts\n' "$f" | cat - "$src" > "generated/$f.ts"
done

# Node-bound shared modules that now import types from @plannotator/core/*-types —
# vendor from shared, rewrite the bare core specifier to the flat relative path.
for f in config storage workspace-status; do
  src="../../packages/shared/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/shared/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from ['\"]@plannotator/core/\\([^'\"]*\\)-types['\"]|from './\\1-types.ts'|g" \
    > "generated/$f.ts"
done

# Extracted type files those node-bound modules now depend on — vendor from core.
for f in config-types storage-types workspace-status-types; do
  src="../../packages/core/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/core/%s.ts\n' "$f" | cat - "$src" > "generated/$f.ts"
done

# Ambient module declarations referenced by vendored shared files (e.g. html-to-markdown.ts).
cp ../../packages/shared/declarations.d.ts generated/declarations.d.ts

# Everything else in the original flat list stays sourced from packages/shared.
for f in annotate-bundle plannotator-tool prompts review-core review-turn review-image review-markdown-image review-progress generated-files feedback-archive cli-pagination jj-core gitbutler-core vcs-core review-args review-open-state draft review-draft annotate-draft annotate-history pr-types pr-context-live pr-artifact-document pr-provider pr-stack pr-github pr-gitlab pr-bitbucket checklist integrations-common repo reference-common markdown-extensions resolve-file doc-resolve file-browser-watch-core annotate-reference-roots-node worktree worktree-pool html-to-markdown html-diff html-assets html-assets-node app-html url-to-markdown tour annotate-args annotate-target at-reference review-workspace-node review-workspace pfm-reminder improvement-hooks code-nav patch-backing data-dir semantic-diff-types semantic-diff call-flow-types call-flow-languages call-flow-pack-locks call-flow-install-lock call-flow call-flow-install single-flight source-save-node review-profiles guide-store guide-instructions-store commit-avatars commit-history port-range annotate-client-lease annotate-decision archive-mode tailscale live-proxy-core live-probe live-proxy-node loopback-host host-control request-origin request-host update-check; do
  src="../../packages/shared/$f.ts"
  # Shared modules that import browser-safe siblings from @plannotator/core
  # (e.g. guide-store → core/guide-format): generated/ is flat and vendors the
  # same core module names, so the bare specifier maps to a flat relative path.
  printf '// @generated — DO NOT EDIT. Source: packages/shared/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from ['\"]@plannotator/core/\\([^'\"]*\\)['\"]|from './\\1.ts'|g" \
    > "generated/$f.ts"
done

# The Plannotator Inbox connection (plannotator_inbox and the reply wake):
# the pure contract and the node-runtime link the OpenCode plugin uses too.
# agent-link imports only ./connection and node: modules, so the folder keeps
# its own relative import.
mkdir -p generated/inbox
for f in connection agent-link; do
  src="../../packages/shared/inbox/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/shared/inbox/%s.ts\n' "$f" | cat - "$src" > "generated/inbox/$f.ts"
done

# call-flow.ts imports the repository-owned npm manifest and lock that are
# written into the managed runtime. Keep those verified install inputs beside
# the vendored module so raw-TS Pi distributions use the identical bytes.
mkdir -p generated/call-flow-runtime
cp ../../packages/shared/call-flow-runtime/package.json generated/call-flow-runtime/package.json
cp ../../packages/shared/call-flow-runtime/package-lock.json generated/call-flow-runtime/package-lock.json
rm -rf generated/call-flow-runtime/packs
cp -R ../../packages/shared/call-flow-runtime/packs generated/call-flow-runtime/packs

# Shared fork contract has the same source basename as its server implementation.
printf '// @generated — DO NOT EDIT. Source: packages/shared/read-only-fork.ts\n' \
  | cat - "../../packages/shared/read-only-fork.ts" > "generated/read-only-fork-types.ts"

# Vendor review agent modules from packages/server/ — rewrite imports for generated/ layout
for f in agent-review-message codex-review claude-review review-findings marker-review path-utils review-skill-loader read-only-fork read-only-fork-process read-only-fork-codex read-only-fork-claude read-only-fork-opencode read-only-fork-antigravity; do
  src="../../packages/server/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/server/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from \\(['\"]\\)./vcs\\1|from \\1./review-core.ts\\1|" \
    | sed "s|from \\(['\"]\\)./pr\\1|from \\1./pr-provider.ts\\1|" \
    | sed "s|from \\(['\"]\\)./path-utils\\1|from \\1./path-utils.ts\\1|" \
    | sed "s|from \\(['\"]\\)./review-skill-loader\\1|from \\1./review-skill-loader.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/review-workspace\\1|from \\1./review-workspace.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/review-profiles\\1|from \\1./review-profiles.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/external-annotation\\1|from \\1./external-annotation.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/data-dir\\1|from \\1./data-dir.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/review-prompt\\1|from \\1./review-prompt.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/read-only-fork\\1|from \\1./read-only-fork-types.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./ai/providers/|from \\1./ai/providers/|" \
    | sed "s|from ['\"]@plannotator/core/\\([^'\"]*\\)['\"]|from './\\1.ts'|g" \
    > "generated/$f.ts"
done

# tour-review lives in packages/server/tour/ — parent-relative imports and the
# shared tour types package each map to the flat generated/ layout.
for f in tour-review; do
  src="../../packages/server/tour/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/server/tour/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from \\(['\"]\\)\\.\\./vcs\\1|from \\1./review-core.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./pr\\1|from \\1./pr-provider.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./agent-review-message\\1|from \\1./agent-review-message.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./claude-review\\1|from \\1./claude-review.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./config\\1|from \\1./config.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/tour\\1|from \\1./tour.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/data-dir\\1|from \\1./data-dir.ts\\1|" \
    > "generated/$f.ts"
done

# guide-review lives in packages/server/guide/ — same parent-relative and
# shared-package import rewrites as tour-review above, plus its own
# marker-review import (guide's marker-engine support reuses marker-review.ts's
# nonce/extraction primitives, same as review.ts does).
for f in guide-review guide-block-authoring prompt-files; do
  src="../../packages/server/guide/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/server/guide/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from \\(['\"]\\)\\.\\./vcs\\1|from \\1./review-core.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./pr\\1|from \\1./pr-provider.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./agent-review-message\\1|from \\1./agent-review-message.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./marker-review\\1|from \\1./marker-review.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./read-only-fork\\1|from \\1./read-only-fork.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./claude-review\\1|from \\1./claude-review.ts\\1|" \
    | sed "s|from \\(['\"]\\)\\.\\./config\\1|from \\1./config.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/guide\\1|from \\1./guide.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/guide-format\\1|from \\1./guide-format.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/data-dir\\1|from \\1./data-dir.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/guide-prompt\\1|from \\1./guide-prompt.ts\\1|" \
    | sed "s|from ['\"]@plannotator/core/\\([^'\"]*\\)['\"]|from './\\1.ts'|g" \
    | sed "s|from ['\"]@plannotator/shared/guide['\"]|from './guide.ts'|g" \
    | sed "s|from ['\"]@plannotator/shared/data-dir['\"]|from './data-dir.ts'|g" \
    > "generated/$f.ts"
done

# guide-share lives in packages/server/guide/ too — the producer half of the
# guide share hosting contract. Pure Web-API code (fetch, CompressionStream,
# crypto.subtle) over the shared compress/crypto/guide-format modules, all of
# which are vendored flat above.
for f in guide-share; do
  src="../../packages/server/guide/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/server/guide/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/compress\\1|from \\1./compress.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/crypto\\1|from \\1./crypto.ts\\1|" \
    | sed "s|from \\(['\"]\\)@plannotator/shared/guide-format\\1|from \\1./guide-format.ts\\1|" \
    > "generated/$f.ts"
done

# Live-app bridge sources from packages/ui — dependency-free string constants
# (BRIDGE_SCRIPT, LIVE_BRIDGE_BOOTSTRAP, ANNOTATION_HIGHLIGHT_CSS) the annotate
# command composes into the proxy-served bridge body for live app sessions.
printf '// @generated — DO NOT EDIT. Source: packages/ui/components/html-viewer/bridge-script.ts\n' \
  | cat - "../../packages/ui/components/html-viewer/bridge-script.ts" > "generated/bridge-script.ts"

# Vendor the moved AI context types and the model catalog from core into generated/ai/.
for f in ai-context model-catalog; do
  printf '// @generated — DO NOT EDIT. Source: packages/core/%s.ts\n' "$f" \
    | cat - "../../packages/core/$f.ts" > "generated/ai/$f.ts"
done

for f in index types provider session-manager endpoints context base-session session-bridge session-bridge-pull; do
  src="../../packages/ai/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/ai/%s.ts\n' "$f" | cat - "$src" \
    | sed -e "s|from ['\"]@plannotator/core/ai-context['\"]|from './ai-context.ts'|g" \
          -e "s|from ['\"]@plannotator/core/model-catalog['\"]|from './model-catalog.ts'|g" \
    > "generated/ai/$f.ts"
done

for f in claude-agent-sdk codex-app-server opencode-sdk command-path child-io pi-sdk pi-sdk-node pi-events pi-version; do
  src="../../packages/ai/providers/$f.ts"
  printf '// @generated — DO NOT EDIT. Source: packages/ai/providers/%s.ts\n' "$f" | cat - "$src" \
    | sed "s|from ['\"]@plannotator/core/model-catalog['\"]|from '../model-catalog.ts'|g" \
    > "generated/ai/providers/$f.ts"
done

# ---------------------------------------------------------------------------
# Normalize vendored specifiers to the dialect this package actually runs in.
#
# The Pi extension is distributed and executed as raw TypeScript through jiti
# (and Bun in tests). A relative "./x.js" specifier names a file that never
# exists here, so jiti reaches it only through a slow last-resort fallback
# (~2ms per import, ~30ms across the eager graph); extensionless imports still
# require probing. Exact ".ts" paths avoid both and satisfy native Node's
# TypeScript resolver, which remaps neither form. Bare specifiers (node:*, npm
# packages) are untouched. This also covers verbatim-copied files whose sources
# use either house style, and any future rule in either style.
find generated -name '*.ts' | while read -r f; do
  sed -E \
    -e "s|(from[[:space:]]+['\"])(\.\.?/[^'\"]+)\.js(['\"])|\1\2.ts\3|g" \
    -e "s|(import[[:space:]]*\(['\"])(\.\.?/[^'\"]+)\.js(['\"])|\1\2.ts\3|g" \
    -e "s|(import[[:space:]]+['\"])(\.\.?/[^'\"]+)\.js(['\"])|\1\2.ts\3|g" \
    -e "s|(from[[:space:]]+['\"])(\.\.?/([^'\"/]+/)*[^'\"/.]+)(['\"])|\1\2.ts\4|g" \
    -e "s|(import[[:space:]]*\(['\"])(\.\.?/([^'\"/]+/)*[^'\"/.]+)(['\"])|\1\2.ts\4|g" \
    -e "s|(import[[:space:]]+['\"])(\.\.?/([^'\"/]+/)*[^'\"/.]+)(['\"])|\1\2.ts\4|g" \
    "$f" > "$f.tmp" && mv "$f.tmp" "$f"
done

# ---------------------------------------------------------------------------
# Vendor the plannotator knowledge skill. Without this, a Pi user gets the
# extension but none of the CLI reference the other hosts ship as a skill.
# bundled-skill.ts offers it to Pi from `resources_discover`, and only when no
# other plannotator skill is loaded (the CLI installer's ~/.agents/skills copy
# wins), so the two install paths never collide (#1642).
#
# Deliberately NOT given the `// @generated` header the .ts files above carry:
# a SKILL.md must open with its YAML frontmatter on line 1, and any prepended
# comment makes the skill unparseable to every loader that reads it. The copy
# is kept honest the same way plannotator.html and call-flow-runtime/ are —
# it is gitignored, so the only copy that can ever exist is this one.
#
# The copy is user-invoked only (`disable-model-invocation: true`, added to its
# frontmatter here; the source stays model-invocable for the hosts whose
# installer asks the user, #1377). An npm-only Pi install never answered that
# question, so the #842 promise holds: no Plannotator skill in Pi's system
# prompt unless the user chose it. `/skill:plannotator` still loads it, and the
# `plannotator` tool's own description is what the model sees.
rm -rf skills
mkdir -p skills
cp -R ../skills/core/plannotator skills/plannotator
awk 'NR == 1 && $0 != "---" { exit 1 } NR == 2 && $0 !~ /^name: / { exit 1 } { print } NR == 2 { print "disable-model-invocation: true" }' \
  ../skills/core/plannotator/SKILL.md > skills/plannotator/SKILL.md
