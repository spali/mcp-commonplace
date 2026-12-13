import { describe, expect, it } from "vitest";
import {
  isAllowed,
  isRedirectAllowed,
  isRedirectPermitted,
  isRedirectUriAllowed,
  isValidClientLabel,
  normaliseClientLabel,
  parseHosts,
  parseIds,
  parseRedirectUri,
  parseRedirectUris,
} from "../src/worker/allowlist.ts";

const HOSTS = parseHosts("claude.ai,localhost,127.0.0.1");
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const URIS = parseRedirectUris(`${CLAUDE_CALLBACK},http://localhost/callback,http://127.0.0.1/callback`).uris;

describe("parseIds and isAllowed", () => {
  it("parses numeric ids, ignoring blanks and spaces", () => {
    const { ids, invalid } = parseIds(" 1001, 22 ,,");
    expect([...ids]).toEqual(["1001", "22"]);
    expect(invalid).toEqual([]);
  });

  it("reports logins and placeholders as invalid", () => {
    const { ids, invalid } = parseIds("1001,octocat,<your-numeric-github-id>,0123");
    expect([...ids]).toEqual(["1001"]);
    expect(invalid).toEqual(["octocat", "<your-numeric-github-id>", "0123"]);
  });

  it("matches numbers and strings, never logins", () => {
    const { ids } = parseIds("1001,1002");
    expect(isAllowed(ids, 1001)).toBe(true);
    expect(isAllowed(ids, "1002")).toBe(true);
    expect(isAllowed(ids, 3)).toBe(false);
    expect(isAllowed(ids, "octocat")).toBe(false);
    expect(isAllowed(ids, undefined)).toBe(false);
    expect(isAllowed(ids, " 1001")).toBe(false);
    expect(isAllowed(["1001"], 1001)).toBe(true);
  });

  it("an empty list allows nobody", () => {
    expect(isAllowed(parseIds("").ids, 1)).toBe(false);
    expect(isAllowed(parseIds(undefined).ids, 1)).toBe(false);
  });
});

describe("isRedirectAllowed", () => {
  it("accepts Claude's hosted callback", () => {
    expect(isRedirectAllowed("https://claude.ai/api/mcp/auth_callback", HOSTS)).toBe(true);
  });

  it("accepts loopback on any port, over http", () => {
    expect(isRedirectAllowed("http://localhost:3118/callback", HOSTS)).toBe(true);
    expect(isRedirectAllowed("http://127.0.0.1:50123/callback", HOSTS)).toBe(true);
    expect(isRedirectAllowed("http://localhost/callback", HOSTS)).toBe(true);
  });

  it("requires https on the default port for other hosts", () => {
    expect(isRedirectAllowed("http://claude.ai/api/mcp/auth_callback", HOSTS)).toBe(false);
    expect(isRedirectAllowed("https://claude.ai:8443/api/mcp/auth_callback", HOSTS)).toBe(false);
  });

  it("matches hosts exactly", () => {
    expect(isRedirectAllowed("https://evil.example/cb", HOSTS)).toBe(false);
    expect(isRedirectAllowed("https://claude.ai.evil.example/cb", HOSTS)).toBe(false);
    expect(isRedirectAllowed("https://evil.claude.ai/cb", HOSTS)).toBe(false);
    expect(isRedirectAllowed("https://notclaude.ai/cb", HOSTS)).toBe(false);
    expect(isRedirectAllowed("http://localhost.evil.example/cb", HOSTS)).toBe(false);
  });

  it("refuses userinfo, fragments, other schemes and junk", () => {
    expect(isRedirectAllowed("https://user:pw@claude.ai/cb", HOSTS)).toBe(false);
    expect(isRedirectAllowed("https://evil.example@claude.ai/cb", HOSTS)).toBe(false);
    expect(isRedirectAllowed("https://claude.ai/cb#frag", HOSTS)).toBe(false);
    expect(isRedirectAllowed("javascript:alert(1)", HOSTS)).toBe(false);
    expect(isRedirectAllowed("com.example.app:/cb", HOSTS)).toBe(false);
    expect(isRedirectAllowed("not a url", HOSTS)).toBe(false);
  });

  it("is case-insensitive on the host and honours the configured list", () => {
    expect(isRedirectAllowed("https://CLAUDE.AI/cb", HOSTS)).toBe(true);
    expect(isRedirectAllowed("http://localhost:1/cb", ["claude.ai"])).toBe(false);
  });
});

describe("parseRedirectUris", () => {
  it("normalises entries and ignores blanks", () => {
    const { uris, invalid } = parseRedirectUris(" HTTPS://Claude.AI/api/mcp/auth_callback , ,http://localhost/callback");
    expect(invalid).toEqual([]);
    expect(uris).toEqual([
      { protocol: "https:", hostname: "claude.ai", port: "", anyPort: false, pathname: "/api/mcp/auth_callback" },
      { protocol: "http:", hostname: "localhost", port: "", anyPort: true, pathname: "/callback" },
    ]);
  });

  it("gives loopback entries any port unless one is written, and never other hosts", () => {
    expect(parseRedirectUri("http://127.0.0.1/callback")).toMatchObject({ anyPort: true });
    expect(parseRedirectUri("http://localhost:8080/callback")).toMatchObject({ port: "8080", anyPort: false });
    expect(parseRedirectUri("https://example.com:8443/cb")).toMatchObject({ port: "8443", anyPort: false });
    expect(parseRedirectUri("https://example.com/cb")).toMatchObject({ port: "", anyPort: false });
  });

  it("refuses entries that cannot be matched exactly or safely", () => {
    for (const bad of [
      "claude.ai",
      "claude.ai/api/mcp/auth_callback",
      "http://claude.ai/api/mcp/auth_callback",
      "http://localhost.evil.example/callback",
      "https://claude.ai/api/mcp/auth_callback?x=1",
      "https://claude.ai/api/mcp/auth_callback?",
      "https://claude.ai/api/mcp/auth_callback#",
      "https://user:pw@claude.ai/cb",
      "https://claude.ai/a b",
      "https://claude.ai\\cb",
      "https://[::1]/cb",
      "ftp://claude.ai/cb",
      "javascript:alert(1)",
      "com.example.app:/cb",
    ]) {
      expect(parseRedirectUri(bad), bad).toBeNull();
    }
    expect(parseRedirectUris("https://claude.ai/cb,http://claude.ai/cb").invalid).toEqual(["http://claude.ai/cb"]);
  });
});

describe("isRedirectUriAllowed", () => {
  it("accepts the configured URIs exactly", () => {
    expect(isRedirectUriAllowed(CLAUDE_CALLBACK, URIS)).toBe(true);
    expect(isRedirectUriAllowed("https://CLAUDE.AI/api/mcp/auth_callback", URIS)).toBe(true);
  });

  it("refuses other paths on an allowed host", () => {
    expect(isRedirectUriAllowed("https://claude.ai/", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai/api/mcp/auth_callback/", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai/api/mcp/AUTH_CALLBACK", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai/api/mcp/auth_callback/../../../public/x", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai/public/artifacts/x", URIS)).toBe(false);
    expect(isRedirectUriAllowed("http://localhost:3118/other", URIS)).toBe(false);
  });

  it("refuses another scheme, host or port", () => {
    expect(isRedirectUriAllowed("http://claude.ai/api/mcp/auth_callback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai:8443/api/mcp/auth_callback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://evil.claude.ai/api/mcp/auth_callback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://localhost:3118/callback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://evil.example/api/mcp/auth_callback", URIS)).toBe(false);
  });

  it("accepts a loopback entry written without a port on any port (RFC 8252)", () => {
    expect(isRedirectUriAllowed("http://localhost:3118/callback", URIS)).toBe(true);
    expect(isRedirectUriAllowed("http://127.0.0.1:50123/callback", URIS)).toBe(true);
    expect(isRedirectUriAllowed("http://localhost/callback", URIS)).toBe(true);
  });

  it("pins the port when the entry gives one", () => {
    const pinned = parseRedirectUris("http://localhost:8080/callback").uris;
    expect(isRedirectUriAllowed("http://localhost:8080/callback", pinned)).toBe(true);
    expect(isRedirectUriAllowed("http://localhost:8081/callback", pinned)).toBe(false);
    expect(isRedirectUriAllowed("http://localhost/callback", pinned)).toBe(false);
  });

  it("refuses a query, fragment, userinfo, hidden characters and junk", () => {
    expect(isRedirectUriAllowed(`${CLAUDE_CALLBACK}?next=x`, URIS)).toBe(false);
    expect(isRedirectUriAllowed(`${CLAUDE_CALLBACK}?`, URIS)).toBe(false);
    expect(isRedirectUriAllowed(`${CLAUDE_CALLBACK}#`, URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://evil.example@claude.ai/api/mcp/auth_callback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai/api/mcp/auth_\tcallback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai/api/mcp/auth_\ncallback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("https://claude.ai\\api/mcp/auth_callback", URIS)).toBe(false);
    expect(isRedirectUriAllowed("not a url", URIS)).toBe(false);
    expect(isRedirectUriAllowed(CLAUDE_CALLBACK, [])).toBe(false);
  });
});

describe("isRedirectPermitted", () => {
  it("uses the hosts when no exact URIs are configured", () => {
    expect(isRedirectPermitted("https://claude.ai/any/path", { allowedRedirectHosts: HOSTS })).toBe(true);
  });

  it("uses only the exact URIs when they are configured", () => {
    const allowlist = { allowedRedirectHosts: HOSTS, allowedRedirectUris: URIS };
    expect(isRedirectPermitted(CLAUDE_CALLBACK, allowlist)).toBe(true);
    expect(isRedirectPermitted("https://claude.ai/any/path", allowlist)).toBe(false);
    expect(isRedirectPermitted(CLAUDE_CALLBACK, { allowedRedirectHosts: [], allowedRedirectUris: URIS })).toBe(true);
  });
});

describe("normaliseClientLabel", () => {
  it("slugifies free text", () => {
    expect(normaliseClientLabel("Claude Work")).toBe("claude-work");
    expect(normaliseClientLabel("  claude_code!! ")).toBe("claude-code");
    expect(normaliseClientLabel("Grök")).toBe("grok");
  });

  it("caps the length at 32 without a trailing hyphen", () => {
    const label = normaliseClientLabel("a".repeat(31) + " bbbb");
    expect(label).toBe("a".repeat(31));
    expect(normaliseClientLabel("x".repeat(80))).toHaveLength(32);
  });

  it("falls back to client", () => {
    expect(normaliseClientLabel("")).toBe("client");
    expect(normaliseClientLabel("!!!")).toBe("client");
    expect(normaliseClientLabel(undefined)).toBe("client");
    expect(normaliseClientLabel(null)).toBe("client");
  });

  it("removes anything that could reach a commit trailer", () => {
    expect(normaliseClientLabel("work\nMemory-User: mallory")).toBe("work-memory-user-mallory");
  });

  it("isValidClientLabel is strict", () => {
    expect(isValidClientLabel("claude-work")).toBe(true);
    expect(isValidClientLabel("Claude")).toBe(false);
    expect(isValidClientLabel("")).toBe(false);
    expect(isValidClientLabel("a".repeat(33))).toBe(false);
    expect(isValidClientLabel(42)).toBe(false);
  });
});
