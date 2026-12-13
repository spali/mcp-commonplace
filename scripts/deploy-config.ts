// Writes a deploy config from wrangler.toml and settings in the environment, for the optional GitHub Actions
// deploy (.github/workflows/deploy.yml; see docs/setup.md, "Deploy from GitHub Actions").
//
//   node scripts/deploy-config.ts <out-file>
//
// The committed wrangler.toml keeps its placeholders. This fills them from environment variables (VAR_KEYS,
// OAUTH_KV_ID, WORKER_NAME, WORKER_DOMAIN), adds the OPTIONAL_BLOCKS whose settings are set, checks the vars with the Worker's own
// validator and refuses to write anything while a setting is missing or wrong. Secrets never pass through it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type ConfigInput } from "../src/worker/config.ts";

export type Settings = Readonly<Record<string, string | undefined>>;
export type BuildResult = { ok: true; toml: string; enabled: string[] } | { ok: false; problems: string[] };

/** Worker [vars] set from settings of the same name. Unset optional ones keep the template's value. */
const VAR_KEYS = [
  "MCP_RESOURCE",
  "ALLOWED_GITHUB_IDS",
  "ALLOWED_REDIRECT_HOSTS",
  "ALLOWED_REDIRECT_URIS",
  "MEMORY_REPO",
  "MEMORY_BRANCH",
  "COMMIT_AUTHOR_NAME",
  "COMMIT_AUTHOR_EMAIL",
  "RERANK",
] as const;

const KV_ID = /^[0-9a-f]{32}$/;
// Worker names: lowercase letters, digits and dashes, at most 63 characters.
const WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const INDEX_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
// Rate limits: "limit/period", a whole number of requests per 10 or 60 seconds (the only periods the binding takes).
const RATE_LIMIT = /^([1-9][0-9]{0,8})\/(10|60)$/;
// Rate limiter namespace ids: a positive integer, unique among the rate limiters in the Cloudflare account.
const NAMESPACE_ID = /^[1-9][0-9]{0,9}$/;

/**
 * Optional blocks appended to the config. Each is added only when its settings are set; to support another
 * optional binding, add an entry here (and its settings to the workflow's env and docs/setup.md).
 */
interface OptionalBlock {
  name: string;
  /** Settings that switch the block on. Setting some but not all of them is an error. */
  settings: readonly string[];
  /** Settings the block reads that have a default. Setting one while the block is off is an error. */
  optional?: readonly string[];
  /** Bindings the block adds; the template must not already define them. */
  bindings: readonly string[];
  check: (get: (key: string) => string) => string[];
  render: (get: (key: string) => string) => string;
}

/** The two rate limiters (src/worker/rate-limit.ts), with the namespace ids wrangler.toml suggests. */
const RATE_LIMITERS = [
  { name: "auth rate limiting", binding: "AUTH_RATE_LIMITER", setting: "RATE_LIMIT_AUTH", namespace: "1001" },
  { name: "MCP rate limiting", binding: "MCP_RATE_LIMITER", setting: "RATE_LIMIT_MCP", namespace: "1002" },
] as const;

type RateLimiter = (typeof RATE_LIMITERS)[number];

const namespaceSetting = (limiter: RateLimiter): string => `${limiter.setting}_NAMESPACE_ID`;
const namespaceOf = (limiter: RateLimiter, get: (key: string) => string): string => get(namespaceSetting(limiter)) || limiter.namespace;

/** A [[ratelimits]] block. Its namespace id must differ from those of the limiters listed before it that are on. */
function rateLimitBlock(limiter: RateLimiter, earlier: readonly RateLimiter[]): OptionalBlock {
  return {
    name: `${limiter.name} (${limiter.binding})`,
    settings: [limiter.setting],
    optional: [namespaceSetting(limiter)],
    bindings: [limiter.binding],
    check: (get) => {
      const problems: string[] = [];
      if (!RATE_LIMIT.test(get(limiter.setting))) {
        problems.push(`${limiter.setting} must be "limit/period", a whole number of requests per 10 or 60 seconds, e.g. "20/60"`);
      }
      const namespace = namespaceOf(limiter, get);
      if (!NAMESPACE_ID.test(namespace)) problems.push(`${namespaceSetting(limiter)} must be a positive integer, e.g. "${limiter.namespace}"`);
      for (const other of earlier) {
        if (get(other.setting) !== "" && namespaceOf(other, get) === namespace) {
          problems.push(`${namespaceSetting(limiter)} and ${namespaceSetting(other)} must differ (defaults ${limiter.namespace} and ${other.namespace})`);
        }
      }
      return problems;
    },
    render: (get) => {
      const match = RATE_LIMIT.exec(get(limiter.setting));
      return [
        "[[ratelimits]]",
        `name = ${tomlString(limiter.binding)}`,
        `namespace_id = ${tomlString(namespaceOf(limiter, get))}`,
        `simple = { limit = ${Number(match?.[1])}, period = ${Number(match?.[2])} }`,
      ].join("\n");
    },
  };
}

const OPTIONAL_BLOCKS: readonly OptionalBlock[] = [
  {
    name: "hybrid search (Workers AI, Vectorize, INDEX_KV)",
    settings: ["VECTORIZE_INDEX", "INDEX_KV_ID"],
    bindings: ["AI", "VECTORIZE", "INDEX_KV"],
    check: (get) => [
      ...(INDEX_NAME.test(get("VECTORIZE_INDEX")) ? [] : ["VECTORIZE_INDEX must be a Vectorize index name (lowercase letters, digits, dashes)"]),
      ...(KV_ID.test(get("INDEX_KV_ID")) ? [] : ["INDEX_KV_ID must be a 32-character hex KV namespace id"]),
    ],
    render: (get) =>
      [
        "[ai]",
        'binding = "AI"',
        "",
        "[[vectorize]]",
        'binding = "VECTORIZE"',
        `index_name = ${tomlString(get("VECTORIZE_INDEX"))}`,
        "",
        "[[kv_namespaces]]",
        'binding = "INDEX_KV"',
        `id = ${tomlString(get("INDEX_KV_ID"))}`,
      ].join("\n"),
  },
  // Each rate limiter is independent; see wrangler.toml and docs/setup.md step 12.
  ...RATE_LIMITERS.map((limiter, i) => rateLimitBlock(limiter, RATE_LIMITERS.slice(0, i))),
];

/** A TOML basic string. JSON's escapes (\" \\ \n \t \uXXXX ...) are all valid TOML escapes. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

const isTableHeader = (line: string): boolean => /^\s*\[/.test(line);

function indexBetween(lines: readonly string[], from: number, to: number, pattern: RegExp): number {
  for (let i = from; i < to; i++) if (pattern.test(lines[i] as string)) return i;
  return -1;
}

/** Build the deploy config from the wrangler.toml template. Problems name settings, never their values. */
export function buildDeployConfig(template: string, settings: Settings): BuildResult {
  const get = (key: string): string => (settings[key] ?? "").trim();
  const has = (key: string): boolean => get(key) !== "";
  const problems: string[] = [];

  if (!has("OAUTH_KV_ID")) problems.push("OAUTH_KV_ID is not set");
  else if (!KV_ID.test(get("OAUTH_KV_ID"))) problems.push("OAUTH_KV_ID must be a 32-character hex KV namespace id");
  if (has("WORKER_NAME") && !WORKER_NAME.test(get("WORKER_NAME"))) {
    problems.push("WORKER_NAME must be lowercase letters, digits and dashes (at most 63)");
  }
  if (has("WORKER_DOMAIN") && !DOMAIN.test(get("WORKER_DOMAIN"))) problems.push("WORKER_DOMAIN must be a bare hostname, e.g. mcp.example.com");

  // The vars go through the Worker's own validator, so a missing or bad var (MCP_RESOURCE, ALLOWED_GITHUB_IDS and
  // MEMORY_REPO are required) fails here instead of as a 500 after the deploy. The secrets are not known here
  // (they may already be on the Worker), so they get stand-in values.
  const input: ConfigInput = { GITHUB_CLIENT_ID: "set", GITHUB_CLIENT_SECRET: "set", MEMORY_GITHUB_TOKEN: "set" };
  for (const key of VAR_KEYS) if (key !== "RERANK" && has(key)) input[key] = get(key);
  const checked = loadConfig(input);
  if (!checked.ok) problems.push(...checked.problems);

  const lines = template.replace(/\r\n/g, "\n").split("\n");
  const enabled: string[] = [];
  for (const block of OPTIONAL_BLOCKS) {
    const set = block.settings.filter(has);
    if (set.length === 0) {
      const stray = (block.optional ?? []).filter(has);
      if (stray.length > 0) problems.push(`${stray.join(", ")} only applies with ${block.settings.join(", ")}, which is not set`);
      continue;
    }
    if (set.length < block.settings.length) {
      problems.push(`${block.name} needs all of ${block.settings.join(", ")}; missing ${block.settings.filter((k) => !has(k)).join(", ")}`);
      continue;
    }
    problems.push(...block.check(get));
    // Most bindings are named by `binding = "..."`; [[ratelimits]] blocks use `name = "..."`.
    for (const binding of block.bindings) {
      if (lines.some((l) => new RegExp(`^(?:binding|name)\\s*=\\s*"${binding}"`).test(l))) {
        problems.push(`wrangler.toml already has the ${binding} binding; leave it commented out when ${block.settings.join(", ")} ${block.settings.length === 1 ? "is" : "are"} set`);
      }
    }
    enabled.push(block.name);
  }

  const firstTable = lines.findIndex(isTableHeader);
  if (firstTable < 0) problems.push("wrangler.toml has no tables; is it the right file?");

  // Top-level keys: name, and a custom domain route.
  if (firstTable >= 0 && has("WORKER_NAME")) {
    const i = indexBetween(lines, 0, firstTable, /^name\s*=/);
    if (i < 0) problems.push("wrangler.toml has no top-level name line");
    else lines[i] = `name = ${tomlString(get("WORKER_NAME"))}`;
  }

  // OAUTH_KV id: the id line of the [[kv_namespaces]] block whose binding is OAUTH_KV.
  const oauthBinding = lines.findIndex((l) => /^binding\s*=\s*"OAUTH_KV"\s*$/.test(l));
  if (oauthBinding < 0) {
    problems.push('wrangler.toml has no [[kv_namespaces]] binding = "OAUTH_KV"');
  } else if (has("OAUTH_KV_ID")) {
    let end = lines.findIndex((l, i) => i > oauthBinding && isTableHeader(l));
    if (end < 0) end = lines.length;
    const i = indexBetween(lines, oauthBinding + 1, end, /^id\s*=/);
    if (i < 0) problems.push("the OAUTH_KV block in wrangler.toml has no id line");
    else lines[i] = `id = ${tomlString(get("OAUTH_KV_ID"))}`;
  }

  // [vars]: replace the active or commented-out line of each set var, or add it under the header.
  const varsHeader = lines.findIndex((l) => l.trim() === "[vars]");
  if (varsHeader < 0) {
    problems.push("wrangler.toml has no [vars] table");
  } else {
    for (const key of VAR_KEYS) {
      if (!has(key)) continue;
      let end = lines.findIndex((l, i) => i > varsHeader && isTableHeader(l));
      if (end < 0) end = lines.length;
      const line = `${key} = ${tomlString(get(key))}`;
      let i = indexBetween(lines, varsHeader + 1, end, new RegExp(`^${key}\\s*=`));
      if (i < 0) i = indexBetween(lines, varsHeader + 1, end, new RegExp(`^#\\s*${key}\\s*=`));
      if (i >= 0) lines[i] = line;
      else lines.splice(varsHeader + 1, 0, line);
    }
  }

  // Top-level keys must come before the first table.
  if (firstTable >= 0 && has("WORKER_DOMAIN")) {
    lines.splice(firstTable, 0, `routes = [{ pattern = ${tomlString(get("WORKER_DOMAIN"))}, custom_domain = true }]`, "");
  }

  if (problems.length > 0) return { ok: false, problems };

  let toml = `# Generated by scripts/deploy-config.ts from wrangler.toml. Do not commit.\n${lines.join("\n").replace(/\n*$/, "\n")}`;
  for (const block of OPTIONAL_BLOCKS) {
    if (block.settings.every(has)) toml += `\n${block.render(get)}\n`;
  }

  // Anything still holding a <placeholder> outside comments would make the Worker refuse to serve.
  for (const line of toml.split("\n")) {
    if (line.trimStart().startsWith("#")) continue;
    if (/<[^>]*>/.test(line)) problems.push(`wrangler.toml still has a placeholder in: ${line.split("=")[0]?.trim() ?? "?"}`);
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, toml, enabled };
}

if (process.argv[1] === import.meta.filename) {
  const out = process.argv[2];
  if (!out) {
    process.stderr.write("usage: node scripts/deploy-config.ts <out-file>\n");
    process.exit(2);
  }
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
  const result = buildDeployConfig(readFileSync(join(root, "wrangler.toml"), "utf8"), process.env);
  // In GitHub Actions, ::error:: puts each problem on the run's summary page.
  const prefix = process.env.GITHUB_ACTIONS === "true" ? "::error::" : "deploy-config: ";
  if (!result.ok) {
    for (const problem of result.problems) process.stderr.write(`${prefix}${problem}\n`);
    process.exit(1);
  }
  writeFileSync(out, result.toml);
  process.stdout.write(`Wrote ${out}. Optional blocks: ${result.enabled.length > 0 ? result.enabled.join("; ") : "none"}.\n`);
}
