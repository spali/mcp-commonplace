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
    expect(active.some((l) => l.startsWith("[ai]") || l.startsWith("routes") || l.startsWith("[[ratelimits]]"))).toBe(false);
    expect(active.some((l) => l.startsWith("ALLOWED_REDIRECT_URIS"))).toBe(false);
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

  it("uncomments ALLOWED_REDIRECT_URIS in place and checks it with the Worker's validator", () => {
    const uris = "https://claude.ai/api/mcp/auth_callback,http://localhost/callback";
    const toml = build({ ALLOWED_REDIRECT_URIS: uris });
    expect(toml.split("\n")).toContain(`ALLOWED_REDIRECT_URIS = "${uris}"`);
    expect(toml).not.toMatch(/^#\s*ALLOWED_REDIRECT_URIS\s*=/m);
    const found = problems({ ...BASE, ALLOWED_REDIRECT_URIS: "http://evil.example/cb" });
    expect(found.some((p) => p.startsWith("ALLOWED_REDIRECT_URIS must"))).toBe(true);
    expect(found.join("\n")).not.toContain("evil.example");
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

  it("adds each rate limiter on its own, with the default namespace ids", () => {
    const auth = build({ RATE_LIMIT_AUTH: "20/60" });
    expect(auth).toMatch(/^\[\[ratelimits\]\]\nname = "AUTH_RATE_LIMITER"\nnamespace_id = "1001"\nsimple = \{ limit = 20, period = 60 \}$/m);
    expect(auth).not.toMatch(/^name = "MCP_RATE_LIMITER"$/m);

    const mcp = build({ RATE_LIMIT_MCP: "300/10" });
    expect(mcp).toMatch(/^\[\[ratelimits\]\]\nname = "MCP_RATE_LIMITER"\nnamespace_id = "1002"\nsimple = \{ limit = 300, period = 10 \}$/m);
    expect(mcp).not.toMatch(/^name = "AUTH_RATE_LIMITER"$/m);

    const both = buildDeployConfig(TEMPLATE, { ...BASE, RATE_LIMIT_AUTH: " 20/60 ", RATE_LIMIT_MCP: "300/60" });
    expect(both.ok && both.enabled).toEqual(["auth rate limiting (AUTH_RATE_LIMITER)", "MCP rate limiting (MCP_RATE_LIMITER)"]);
  });

  it("takes rate limiter namespace ids from settings and keeps them apart", () => {
    const toml = build({ RATE_LIMIT_AUTH: "20/60", RATE_LIMIT_AUTH_NAMESPACE_ID: "4711", RATE_LIMIT_MCP: "300/60", RATE_LIMIT_MCP_NAMESPACE_ID: "4712" });
    expect(toml).toMatch(/^name = "AUTH_RATE_LIMITER"\nnamespace_id = "4711"$/m);
    expect(toml).toMatch(/^name = "MCP_RATE_LIMITER"\nnamespace_id = "4712"$/m);
    expect(problems({ ...BASE, RATE_LIMIT_AUTH: "20/60", RATE_LIMIT_MCP: "300/60", RATE_LIMIT_MCP_NAMESPACE_ID: "1001" })).toEqual([
      "RATE_LIMIT_MCP_NAMESPACE_ID and RATE_LIMIT_AUTH_NAMESPACE_ID must differ (defaults 1002 and 1001)",
    ]);
    // Only the limiters that are on count: MCP alone may use 1001.
    expect(build({ RATE_LIMIT_MCP: "300/60", RATE_LIMIT_MCP_NAMESPACE_ID: "1001" })).toMatch(/^namespace_id = "1001"$/m);
  });

  it("rejects malformed rate limits and namespace ids without echoing them", () => {
    for (const value of ["20", "20/30", "0/60", "20/60s", "-5/60", "20 / 60", "1e3/60"]) {
      const found = problems({ ...BASE, RATE_LIMIT_AUTH: value });
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(/^RATE_LIMIT_AUTH must be "limit\/period"/);
    }
    for (const value of ["0", "abc", "-1", "10.5"]) {
      expect(problems({ ...BASE, RATE_LIMIT_MCP: "300/60", RATE_LIMIT_MCP_NAMESPACE_ID: value })).toEqual([
        'RATE_LIMIT_MCP_NAMESPACE_ID must be a positive integer, e.g. "1002"',
      ]);
    }
  });

  it("refuses a rate limiter namespace id without its limit", () => {
    expect(problems({ ...BASE, RATE_LIMIT_AUTH_NAMESPACE_ID: "4711" })).toEqual([
      "RATE_LIMIT_AUTH_NAMESPACE_ID only applies with RATE_LIMIT_AUTH, which is not set",
    ]);
  });

  it("refuses to add a rate limiter the template already defines", () => {
    const template = `${TEMPLATE}\n[[ratelimits]]\nname = "MCP_RATE_LIMITER"\nnamespace_id = "1002"\nsimple = { limit = 300, period = 60 }\n`;
    const result = buildDeployConfig(template, { ...BASE, RATE_LIMIT_MCP: "300/60" });
    expect(result.ok ? [] : result.problems).toEqual([
      "wrangler.toml already has the MCP_RATE_LIMITER binding; leave it commented out when RATE_LIMIT_MCP is set",
    ]);
    // The other limiter is still fine.
    expect(buildDeployConfig(template, { ...BASE, RATE_LIMIT_AUTH: "20/60" }).ok).toBe(true);
  });
});
