import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDeployConfig, type Settings } from "../scripts/deploy-config.ts";

const TEMPLATE = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const KV = "0123456789abcdef0123456789abcdef";
const BASE: Settings = {
  MCP_RESOURCE: "https://mcp-commonplace.example.workers.dev/mcp",
  ALLOWED_GITHUB_IDS: "1001,22",
  MEMORY_REPO: "someone/memory",
  OAUTH_KV_ID: KV,
};

function build(extra: Settings = {}): string {
  const result = buildDeployConfig(TEMPLATE, { ...BASE, ...extra });
  if (!result.ok) throw new Error(result.problems.join("; "));
  return result.toml;
}

function problems(settings: Settings): string[] {
  const result = buildDeployConfig(TEMPLATE, settings);
  return result.ok ? [] : result.problems;
}

describe("buildDeployConfig", () => {
  it("fills the required settings and leaves no placeholder outside comments", () => {
    const toml = build();
    expect(toml).toContain('MCP_RESOURCE = "https://mcp-commonplace.example.workers.dev/mcp"');
    expect(toml).toContain('ALLOWED_GITHUB_IDS = "1001,22"');
    expect(toml).toContain('MEMORY_REPO = "someone/memory"');
    expect(toml).toContain(`id = "${KV}"`);
    expect(toml).toContain('ALLOWED_REDIRECT_HOSTS = "claude.ai,localhost,127.0.0.1"');
    const active = toml.split("\n").filter((l) => !l.trimStart().startsWith("#"));
    expect(active.some((l) => /<[^>]*>/.test(l))).toBe(false);
    expect(active.some((l) => l.startsWith("[ai]") || l.startsWith("routes"))).toBe(false);
  });

  it("names every missing required setting", () => {
    const found = problems({});
    for (const key of ["OAUTH_KV_ID", "MCP_RESOURCE", "ALLOWED_GITHUB_IDS", "MEMORY_REPO"]) {
      expect(found.some((p) => p.startsWith(key))).toBe(true);
    }
  });

  it("treats empty settings as unset, as GitHub gives unset variables as empty strings", () => {
    expect(problems({ ...BASE, MEMORY_REPO: "  " })).toContain("MEMORY_REPO is not set");
  });

  it("checks values with the Worker's validator and never echoes them", () => {
    const found = problems({ ...BASE, MEMORY_REPO: "not-a-repo-value", OAUTH_KV_ID: "secretish" });
    expect(found).toContain('MEMORY_REPO must be "owner/name"');
    expect(found).toContain("OAUTH_KV_ID must be a 32-character hex KV namespace id");
    expect(found.join("\n")).not.toMatch(/not-a-repo-value|secretish/);
  });

  it("uncomments optional vars and escapes quotes", () => {
    const toml = build({ COMMIT_AUTHOR_NAME: 'Bot "memory"', COMMIT_AUTHOR_EMAIL: "bot@users.noreply.github.com", RERANK: "on" });
    expect(toml).toContain('COMMIT_AUTHOR_NAME = "Bot \\"memory\\""');
    expect(toml).toContain('COMMIT_AUTHOR_EMAIL = "bot@users.noreply.github.com"');
    expect(toml).toMatch(/^RERANK = "on"$/m);
  });

  it("requires both commit author settings", () => {
    expect(problems({ ...BASE, COMMIT_AUTHOR_NAME: "Bot" })).toContain("COMMIT_AUTHOR_NAME and COMMIT_AUTHOR_EMAIL must be set together");
  });

  it("sets the Worker name and a custom domain before the first table", () => {
    const toml = build({ WORKER_NAME: "my-memory", WORKER_DOMAIN: "mcp.example.com" });
    expect(toml).toMatch(/^name = "my-memory"$/m);
    const routes = toml.indexOf('routes = [{ pattern = "mcp.example.com", custom_domain = true }]');
    expect(routes).toBeGreaterThan(-1);
    expect(routes).toBeLessThan(toml.indexOf("[vars]"));
    expect(problems({ ...BASE, WORKER_NAME: "My_Worker" })[0]).toMatch(/^WORKER_NAME/);
  });

  it("adds the hybrid search bindings only when all their settings are set", () => {
    const toml = build({ VECTORIZE_INDEX: "mcp-commonplace-memory", INDEX_KV_ID: "fedcba9876543210fedcba9876543210" });
    expect(toml).toMatch(/^\[ai\]\nbinding = "AI"$/m);
    expect(toml).toMatch(/^index_name = "mcp-commonplace-memory"$/m);
    expect(toml).toMatch(/^binding = "INDEX_KV"\nid = "fedcba9876543210fedcba9876543210"$/m);
    expect(problems({ ...BASE, VECTORIZE_INDEX: "mcp-commonplace-memory" })[0]).toMatch(/missing INDEX_KV_ID$/);
  });

  it("refuses to add bindings the template already defines", () => {
    const template = `${TEMPLATE}\n[ai]\nbinding = "AI"\n`;
    const result = buildDeployConfig(template, { ...BASE, VECTORIZE_INDEX: "idx", INDEX_KV_ID: KV });
    expect(result.ok).toBe(false);
  });
});
