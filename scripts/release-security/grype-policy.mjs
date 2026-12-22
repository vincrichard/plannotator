import { readFile, writeFile } from "node:fs/promises";

import {
  compare,
  fail,
  field,
  isArray,
  isObject,
  parseArgs,
  requireObject,
} from "./validation.mjs";

export const MAX_DATABASE_AGE_HOURS = 120;
export const SUPPORTED_DATABASE_SCHEMA = 6;
export const OPENVEX_CONTEXT = "https://openvex.dev/ns/v0.2.0";

const VALID_JUSTIFICATIONS = new Set([
  "component_not_present",
  "vulnerable_code_not_present",
  "vulnerable_code_not_in_execute_path",
  "vulnerable_code_cannot_be_controlled_by_adversary",
  "inline_mitigations_already_exist",
]);

/** @param {unknown} value - Value to validate.
 * @param {string} label - Field name used in validation errors. */
const requireString = (value, label) => {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${label} must be a non-empty string`);
  }
  return value;
};

/** @param {unknown} value - Value to validate.
 * @param {string} label - Field name in errors. */
const parseTimestamp = (value, label) => {
  const milliseconds = Date.parse(requireString(value, label));
  if (!Number.isFinite(milliseconds)) {
    fail(`${label} must be an ISO-8601 timestamp`);
  }
  return milliseconds;
};

/** @param {unknown} value - Value to validate.
 * @param {string} label - Field name in errors. */
const parseDate = (value, label) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    fail(`${label} must be an ISO date (YYYY-MM-DD)`);
  }
  const milliseconds = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(milliseconds)) {
    fail(`${label} is not a valid date`);
  }
  return milliseconds;
};

/** @param {unknown} value - Value to validate. */
const databaseChecksumFromUrl = (value) => {
  const url = new URL(requireString(value, "database status.from"));
  if (
    url.protocol !== "https:" ||
    url.hostname !== "grype.anchore.io" ||
    !url.pathname.startsWith("/databases/v6/")
  ) {
    fail("database status.from must use the official Grype v6 HTTPS endpoint");
  }
  const checksum = url.searchParams.get("checksum");
  if (!/^sha256:[0-9a-f]{64}$/u.test(checksum ?? "")) {
    fail("database status.from must contain a SHA256 checksum");
  }
  return checksum;
};

/** @param {{status:unknown,listing:unknown,check:unknown,now?:Date}} options - Inputs for this operation. */
export const validateDatabaseEvidence = ({
  status: rawStatus,
  listing,
  check: rawCheck,
  now = new Date(),
}) => {
  const status = requireObject(rawStatus, "database status");
  if (status.valid !== true) {
    fail("Grype database status is not valid");
  }
  const schema = requireString(status.schemaVersion, "database schemaVersion");
  if (!new RegExp(`^v${SUPPORTED_DATABASE_SCHEMA}\\.`, "u").test(schema)) {
    fail(
      `Grype database schema ${schema} is incompatible; expected v${SUPPORTED_DATABASE_SCHEMA}.x`
    );
  }

  const builtMilliseconds = parseTimestamp(status.built, "database built time");
  const nowMilliseconds = now.getTime();
  const ageHours = (nowMilliseconds - builtMilliseconds) / 3_600_000;
  if (ageHours < -1) {
    fail("Grype database build time is unreasonably far in the future");
  }
  if (ageHours > MAX_DATABASE_AGE_HOURS) {
    fail(
      `Grype database is stale (${ageHours.toFixed(1)}h old; maximum ${MAX_DATABASE_AGE_HOURS}h)`
    );
  }

  if (!isArray(listing) || listing.length === 0) {
    fail("Grype database listing is missing or empty");
  }
  const active = listing.filter((entry) => field(entry, "status") === "active");
  if (active.length !== 1) {
    fail(
      `Expected exactly one active Grype database listing, found ${active.length}`
    );
  }
  const activeEntry = requireObject(active[0], "active database listing");
  if (
    activeEntry.schemaVersion !== schema ||
    activeEntry.built !== status.built
  ) {
    fail(
      "Grype database status and active listing disagree on schema or build time"
    );
  }

  const sourceChecksum = databaseChecksumFromUrl(status.from);
  if (activeEntry.checksum !== sourceChecksum) {
    fail("Grype database source and listing checksums do not match");
  }

  const check = requireObject(rawCheck, "database update check");
  const current = requireObject(
    check.currentDB,
    "database update check currentDB"
  );
  if (current.schemaVersion !== schema || current.built !== status.built) {
    fail(
      "Grype database status and update check disagree on the current database"
    );
  }
  if (check.candidateDB !== null || check.updateAvailable !== false) {
    fail(
      "A newer Grype database is available or database update status is ambiguous"
    );
  }

  return {
    schemaVersion: schema,
    built: status.built,
    ageHours: Number(ageHours.toFixed(2)),
    source: status.from,
    checksum: sourceChecksum,
    valid: true,
    updateAvailable: false,
  };
};

/** @param {unknown} value - Value to validate. */
const validateApplicability = (value) => {
  const applicability = requireObject(value, "applicability evidence");
  if (applicability.schemaVersion !== 1) {
    fail("Unsupported applicability evidence schemaVersion");
  }
  /** @param {string} key - Property to read. */
  const names = (key) => {
    const items = applicability[key];
    if (!isArray(items)) {
      fail(`Applicability evidence ${key} must be a string array`);
    }
    return new Set(
      items.map((item) => {
        if (typeof item !== "string") {
          fail(`Applicability evidence ${key} must be a string array`);
        }
        return item;
      })
    );
  };
  const runtime = names("runtimePackageNames");
  const development = names("developmentOnlyPackageNames");
  for (const name of runtime) {
    if (development.has(name)) {
      fail(`Package is both runtime and development-only: ${name}`);
    }
  }
  return { applicability, runtime, development };
};

/** @param {unknown} value - Value to validate. */
const findingIdentity = (value) => {
  const match = requireObject(value, "Grype match");
  const artifact = requireObject(match.artifact, "Grype match artifact");
  const vulnerability = requireObject(
    match.vulnerability,
    "Grype match vulnerability"
  );
  const id = requireString(vulnerability.id, "vulnerability id");
  const name = requireString(artifact.name, `artifact name for ${id}`);
  const version = requireString(artifact.version, `artifact version for ${id}`);
  const purl = requireString(artifact.purl, `artifact purl for ${id}`);
  const severity = requireString(vulnerability.severity, `severity for ${id}`);
  const { fix } = vulnerability;
  if (!isObject(fix) || !isArray(fix.versions)) {
    fail(`fix versions for ${id} must be an array`);
  }
  const knownExploited = vulnerability.knownExploited ?? [];
  if (!isArray(knownExploited)) {
    fail(`knownExploited for ${id} must be an array`);
  }
  const relatedVulnerabilities = match.relatedVulnerabilities ?? [];
  if (!isArray(relatedVulnerabilities)) {
    fail(`relatedVulnerabilities for ${id} must be an array`);
  }
  return {
    relatedVulnerabilities,
    knownExploited,
    fix: { state: fix.state, versions: fix.versions },
    id,
    name,
    version,
    purl,
    severity,
  };
};

/** @param {unknown} document - Optional OpenVEX document.
 * @param {Date} now - Time of the policy evaluation. */
const validateOpenVex = (document, now) => {
  if (document === null || document === undefined) {
    return [];
  }
  const vex = requireObject(document, "OpenVEX document");
  if (vex["@context"] !== OPENVEX_CONTEXT) {
    fail(`OpenVEX @context must be ${OPENVEX_CONTEXT}`);
  }
  requireString(vex["@id"], "OpenVEX @id");
  requireString(vex.author, "OpenVEX author");
  parseTimestamp(vex.timestamp, "OpenVEX timestamp");
  if (
    typeof vex.version !== "number" ||
    !Number.isInteger(vex.version) ||
    vex.version < 1
  ) {
    fail("OpenVEX version must be a positive integer");
  }
  if (!isArray(vex.statements) || vex.statements.length === 0) {
    fail("An OpenVEX exception document must contain at least one statement");
  }

  return vex.statements.map((value, index) => {
    const label = `OpenVEX statement ${index + 1}`;
    const statement = requireObject(value, label);
    const vulnerability = requireObject(
      statement.vulnerability,
      `${label} vulnerability`
    );
    const vulnerabilityId = requireString(
      vulnerability.name,
      `${label} vulnerability name`
    );
    if (vulnerability["@id"] !== undefined) {
      requireString(vulnerability["@id"], `${label} vulnerability @id`);
    }
    if (!isArray(statement.products) || statement.products.length !== 1) {
      fail(
        `${label} must name exactly one product; broad exceptions are forbidden`
      );
    }
    const product = requireObject(statement.products[0], `${label} product`);
    const productId = requireString(product["@id"], `${label} product @id`);
    if (!productId.startsWith("pkg:")) {
      fail(`${label} product must be an exact package URL`);
    }
    if (statement.status !== "not_affected") {
      fail(`${label} status must be not_affected`);
    }
    if (
      typeof statement.justification !== "string" ||
      !VALID_JUSTIFICATIONS.has(statement.justification)
    ) {
      fail(
        `${label} justification is missing or is not an OpenVEX not_affected justification`
      );
    }
    requireString(statement.impact_statement, `${label} impact_statement`);
    const created = parseTimestamp(statement.timestamp, `${label} timestamp`);
    const statusNotes = requireString(
      statement.status_notes,
      `${label} status_notes`
    );
    /** @type {Map<string,string>} */
    const metadata = new Map();
    for (const line of statusNotes.split("\n")) {
      const match =
        /^plannotator-(?<key>owner|evidence|expires): (?<value>.+)$/u.exec(
          line
        );
      if (
        !match ||
        match[1] === undefined ||
        match[2] === undefined ||
        metadata.has(match[1])
      ) {
        fail(
          `${label} status_notes must contain exactly one owner, evidence, and expires line`
        );
      }
      metadata.set(match[1], match[2]);
    }
    if (metadata.size !== 3) {
      fail(
        `${label} status_notes is missing owner, evidence, or expires metadata`
      );
    }
    const owner = requireString(metadata.get("owner"), `${label} owner`);
    const evidence = requireString(
      metadata.get("evidence"),
      `${label} evidence`
    );
    const evidenceUrl = new URL(evidence);
    if (evidenceUrl.protocol !== "https:") {
      fail(`${label} evidence must be an HTTPS URL`);
    }
    const expiresText = metadata.get("expires");
    const expires = parseDate(expiresText, `${label} expires`);
    if (created > now.getTime()) {
      fail(`${label} created date is in the future`);
    }
    if (expires < now.getTime()) {
      fail(`${label} expired on ${expiresText}`);
    }
    if (expires <= created) {
      fail(`${label} expires must be after created`);
    }

    return {
      vulnerabilityId,
      productId,
      owner,
      evidence,
      created: statement.timestamp,
      expires: expiresText,
    };
  });
};

/** @param {ReturnType<typeof findingIdentity>} match - Validated finding. */
const aliasesFor = (match) => {
  const aliases = new Set([match.id]);
  for (const related of match.relatedVulnerabilities) {
    if (isObject(related) && typeof related.id === "string") {
      aliases.add(related.id);
    }
  }
  for (const exploited of match.knownExploited) {
    if (isObject(exploited) && typeof exploited.cve === "string") {
      aliases.add(exploited.cve);
    }
  }
  return aliases;
};

/** @param {ReturnType<typeof findingIdentity>} match - Validated finding. */
const isKev = (match) => {
  if (match.knownExploited.length > 0) {
    return true;
  }
  return match.relatedVulnerabilities.some((related) => {
    const exploited = field(related, "knownExploited");
    return isArray(exploited) && exploited.length > 0;
  });
};

/** @param {ReturnType<typeof findingIdentity>} match - Validated finding.
 * @param {ReturnType<typeof validateOpenVex>} exceptions - Validated exception statements. */
const exceptionFor = (match, exceptions) => {
  const aliases = aliasesFor(match);
  return exceptions.find(
    (exception) =>
      aliases.has(exception.vulnerabilityId) &&
      exception.productId === match.purl
  );
};

/** @param {Parameters<typeof validateDatabaseEvidence>[0] & {scan:unknown,applicability:unknown,vex?:unknown,grypeVersion:string|undefined}} options - Inputs for this operation. */
export const evaluatePolicy = ({
  scan,
  status,
  listing,
  check,
  applicability,
  vex = null,
  now = new Date(),
  grypeVersion,
}) => {
  const database = validateDatabaseEvidence({ status, listing, check, now });
  const { runtime, development } = validateApplicability(applicability);
  const document = requireObject(scan, "Grype scan evidence");
  if (
    !isArray(document.matches) ||
    (document.ignoredMatches !== undefined && !isArray(document.ignoredMatches))
  ) {
    fail(
      "Grype scan evidence must contain matches and, when present, an ignoredMatches array"
    );
  }
  if ((document.ignoredMatches ?? []).length > 0) {
    fail(
      `Grype scan suppressed ${document.ignoredMatches?.length} match(es); scanner-side ignores are forbidden`
    );
  }
  const descriptor = requireObject(
    document.descriptor,
    "Grype scan descriptor"
  );
  if (descriptor.name !== "grype" || descriptor.version !== grypeVersion) {
    fail(`Grype scan descriptor must identify grype ${grypeVersion}`);
  }
  const scanDatabase = requireObject(
    field(descriptor.db, "status"),
    "Grype scan database status"
  );
  if (
    scanDatabase.valid !== true ||
    scanDatabase.schemaVersion !== database.schemaVersion ||
    scanDatabase.built !== database.built ||
    scanDatabase.from !== database.source
  ) {
    fail("Grype scan did not use the separately validated database evidence");
  }

  const exceptions = validateOpenVex(vex, now);
  const matchedExceptions = new Set();
  const findings = document.matches.map((match) => {
    const identity = findingIdentity(match);
    let applicabilityClass = "unknown";
    if (runtime.has(identity.name)) {
      applicabilityClass = "runtime";
    } else if (development.has(identity.name)) {
      applicabilityClass = "development-only";
    }
    const confidence =
      applicabilityClass === "unknown" ? "unknown" : "conservative-name-match";
    const kev = isKev(identity);
    const fixable =
      identity.fix.state === "fixed" && identity.fix.versions.length > 0;
    const exception = exceptionFor(identity, exceptions);
    if (exception) {
      matchedExceptions.add(exception);
    }

    const blockReasons = [];
    const conservativelyApplicable = applicabilityClass !== "development-only";
    if (conservativelyApplicable && kev) {
      blockReasons.push("applicable-cisa-kev");
    }
    if (
      conservativelyApplicable &&
      identity.severity === "Critical" &&
      fixable
    ) {
      blockReasons.push("applicable-fixable-critical");
    }

    const decision = blockReasons.length > 0 ? "block" : "report";
    return {
      vulnerability: identity.id,
      aliases: [...aliasesFor(identity)].toSorted(compare),
      severity: identity.severity,
      package: {
        name: identity.name,
        version: identity.version,
        purl: identity.purl,
      },
      applicability: applicabilityClass,
      confidence,
      fix: {
        state: identity.fix.state,
        versions: identity.fix.versions,
      },
      cisaKev: kev,
      decision: exception ? "suppressed" : decision,
      blockReasons,
      exception: exception
        ? {
            owner: exception.owner,
            evidence: exception.evidence,
            created: exception.created,
            expires: exception.expires,
          }
        : null,
    };
  });

  for (const exception of exceptions) {
    if (!matchedExceptions.has(exception)) {
      fail(
        `OpenVEX exception does not match any finding: ${exception.vulnerabilityId} / ${exception.productId}`
      );
    }
  }

  const counts = {
    total: findings.length,
    blocked: findings.filter((finding) => finding.decision === "block").length,
    suppressed: findings.filter((finding) => finding.decision === "suppressed")
      .length,
    reportOnly: findings.filter((finding) => finding.decision === "report")
      .length,
    runtime: findings.filter((finding) => finding.applicability === "runtime")
      .length,
    developmentOnly: findings.filter(
      (finding) => finding.applicability === "development-only"
    ).length,
    unknown: findings.filter((finding) => finding.applicability === "unknown")
      .length,
    critical: findings.filter((finding) => finding.severity === "Critical")
      .length,
    high: findings.filter((finding) => finding.severity === "High").length,
    cisaKev: findings.filter((finding) => finding.cisaKev).length,
  };

  return {
    schemaVersion: 1,
    decision: counts.blocked === 0 ? "accept" : "reject",
    policy: {
      block: [
        "runtime-or-unknown CISA KEV",
        "runtime-or-unknown fixable Critical",
      ],
      report: ["High", "development-only", "no-fix Critical"],
      maximumDatabaseAgeHours: MAX_DATABASE_AGE_HOURS,
    },
    scanner: { name: "grype", version: grypeVersion },
    database,
    counts,
    findings,
    ignoredMatches: document.ignoredMatches ?? [],
  };
};

/** @param {ReturnType<typeof evaluatePolicy>} result - Policy evaluation. */
export const formatSummary = (result) => {
  const lines = [
    "## Release vulnerability policy",
    "",
    `**Decision:** ${result.decision === "accept" ? "ACCEPT" : "REJECT"}`,
    "",
    `Grype ${result.scanner.version}; database ${result.database.schemaVersion}, built ${String(result.database.built)} (${result.database.ageHours}h old).`,
    "",
    `Findings: ${result.counts.total} total; ${result.counts.blocked} blocked; ${result.counts.suppressed} suppressed; ${result.counts.high} High; ${result.counts.critical} Critical; ${result.counts.cisaKev} CISA KEV.`,
    "",
    `Applicability: ${result.counts.runtime} runtime; ${result.counts.developmentOnly} development-only; ${result.counts.unknown} unknown.`,
    "",
    "The gate blocks runtime or unknown-applicability CISA KEV and fixable Critical findings. High, development-only, and no-fix Critical findings remain visible but report-only.",
  ];
  if (result.counts.blocked > 0) {
    lines.push("", "### Blocking findings", "");
    for (const finding of result.findings.filter(
      (item) => item.decision === "block"
    )) {
      lines.push(
        `- ${finding.vulnerability}: ${finding.package.name}@${finding.package.version} (${finding.blockReasons.join(", ")})`
      );
    }
  }
  return `${lines.join("\n")}\n`;
};

/** @param {string|undefined} filePath - Path to read.
 * @param {string} label - Field name in errors.
 * @returns {Promise<unknown>} - Decoded JSON. */
const readJson = async (filePath, label) => {
  if (filePath === undefined || filePath === "") {
    fail(`Missing ${label} path`);
  }
  try {
    /** @type {unknown} */
    const result = JSON.parse(await readFile(filePath, "utf-8"));
    return result;
  } catch (error) {
    return fail(
      `${label} is missing or malformed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const vexPath = args.get("vex");
  const result = evaluatePolicy({
    scan: await readJson(args.get("scan"), "Grype scan evidence"),
    status: await readJson(args.get("db-status"), "database status evidence"),
    listing: await readJson(args.get("db-list"), "database listing evidence"),
    check: await readJson(args.get("db-check"), "database update evidence"),
    applicability: await readJson(
      args.get("applicability"),
      "applicability evidence"
    ),
    vex:
      vexPath !== undefined && vexPath !== ""
        ? await readJson(vexPath, "OpenVEX exceptions")
        : null,
    grypeVersion: args.get("grype-version"),
  });
  const output = args.get("output");
  const summaryPath = args.get("summary");
  if (
    output === undefined ||
    output === "" ||
    summaryPath === undefined ||
    summaryPath === ""
  ) {
    fail("Missing --output or --summary path");
  }
  await writeFile(output, `${JSON.stringify(result, null, 2)}\n`);
  const summary = formatSummary(result);
  await writeFile(summaryPath, summary);
  console.log(summary);
  if (result.decision !== "accept") {
    process.exitCode = 1;
  }
};

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    await main();
  } catch (error) {
    console.error(
      `Grype policy evidence error: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
}
