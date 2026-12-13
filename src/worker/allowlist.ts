// Pure allowlist helpers: no Workers imports, unit tested in plain Node.

/** Numeric GitHub user id, as GitHub reports it (`id` on GET /user). */
const GITHUB_ID = /^[1-9][0-9]{0,19}$/;

export interface ParsedIds {
  ids: Set<string>;
  /** Entries that are not numeric GitHub ids (logins, placeholders, typos). */
  invalid: string[];
}

/** Parse a comma-separated list of numeric GitHub user ids. Blank entries are ignored. */
export function parseIds(raw: string | undefined): ParsedIds {
  const ids = new Set<string>();
  const invalid: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    if (GITHUB_ID.test(entry)) ids.add(entry);
    else invalid.push(entry);
  }
  return { ids, invalid };
}

/** True when the GitHub user id is on the allowlist. Compares numeric ids, never logins. */
export function isAllowed(ids: ReadonlySet<string> | readonly string[], githubId: number | string | undefined | null): boolean {
  if (githubId === undefined || githubId === null) return false;
  const id = String(githubId);
  if (!GITHUB_ID.test(id)) return false;
  return ids instanceof Set ? ids.has(id) : (ids as readonly string[]).includes(id);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** Parse a comma-separated host list into lowercase hostnames. */
export function parseHosts(raw: string): string[] {
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
}

/**
 * Whether an OAuth redirect URI may receive authorisation codes from this server.
 * The host must match an entry exactly (no subdomains). `localhost` and `127.0.0.1` may use
 * any port and plain http (Claude Code's loopback callback); every other host needs https
 * on the default port. URIs with userinfo or a fragment are refused.
 */
export function isRedirectAllowed(redirectUri: string, hosts: readonly string[]): boolean {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "" || url.hash !== "") return false;
  const host = url.hostname.toLowerCase();
  if (!hosts.includes(host)) return false;
  if (LOOPBACK_HOSTS.has(host)) return url.protocol === "http:" || url.protocol === "https:";
  return url.protocol === "https:" && url.port === "";
}

/** True for a host that only reaches the user's own machine. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** A lowercase DNS name or dotted IPv4 address: no scheme, port, path or brackets. */
export function isValidHostname(host: string): boolean {
  return HOSTNAME.test(host);
}

// Whitespace, control characters and backslashes: the URL parser drops or rewrites them silently,
// so a URI containing one is refused rather than matched in its rewritten form.
// eslint-disable-next-line no-control-regex
const UNSAFE_URI_CHARS = /[\s\u0000-\u001f\u007f\\]/;

/** One entry of ALLOWED_REDIRECT_URIS, normalised by the URL parser. */
export interface RedirectUri {
  protocol: "http:" | "https:";
  /** Lowercase host. */
  hostname: string;
  /** Explicit port, or "" for the scheme's default. Ignored when `anyPort` is set. */
  port: string;
  /** Loopback entry written without a port: matches any port (RFC 8252 section 7.3). */
  anyPort: boolean;
  /** Path, compared exactly (case-sensitive). */
  pathname: string;
}

export interface ParsedRedirectUris {
  uris: RedirectUri[];
  /** Entries that are not acceptable redirect URIs. */
  invalid: string[];
}

/**
 * Parse one exact redirect URI. Accepted: an absolute https URL, or http on localhost or
 * 127.0.0.1, with no userinfo, query or fragment. A loopback entry without a port matches any
 * port, because native apps such as Claude Code listen on a random one; give a port to pin it.
 */
export function parseRedirectUri(entry: string): RedirectUri | null {
  if (entry === "" || UNSAFE_URI_CHARS.test(entry) || entry.includes("?") || entry.includes("#")) return null;
  let url: URL;
  try {
    url = new URL(entry);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  const protocol = url.protocol;
  if (protocol !== "https:" && protocol !== "http:") return null;
  if (!isValidHostname(url.hostname)) return null;
  const loopback = isLoopbackHost(url.hostname);
  if (protocol === "http:" && !loopback) return null;
  return {
    protocol,
    hostname: url.hostname,
    port: url.port,
    anyPort: loopback && url.port === "",
    pathname: url.pathname,
  };
}

/** Parse a comma-separated list of exact redirect URIs. Blank entries are ignored. */
export function parseRedirectUris(raw: string): ParsedRedirectUris {
  const uris: RedirectUri[] = [];
  const invalid: string[] = [];
  for (const part of raw.split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    const uri = parseRedirectUri(entry);
    if (uri) uris.push(uri);
    else invalid.push(entry);
  }
  return { uris, invalid };
}

/**
 * Whether an OAuth redirect URI matches one of the configured exact redirect URIs: same scheme,
 * host, port and path after normalisation. Loopback entries written without a port accept any
 * port. URIs with userinfo, a query, a fragment, whitespace, control characters or backslashes
 * are refused, since no entry can hold them.
 */
export function isRedirectUriAllowed(redirectUri: string, uris: readonly RedirectUri[]): boolean {
  if (UNSAFE_URI_CHARS.test(redirectUri) || redirectUri.includes("?") || redirectUri.includes("#")) return false;
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return false;
  return uris.some(
    (u) => u.protocol === url.protocol && u.hostname === url.hostname && (u.anyPort || u.port === url.port) && u.pathname === url.pathname,
  );
}

/** The redirect settings from the Worker config. */
export interface RedirectAllowlist {
  allowedRedirectHosts: readonly string[];
  allowedRedirectUris?: readonly RedirectUri[];
}

/**
 * The one redirect check every auth route uses: exact URIs when ALLOWED_REDIRECT_URIS is set,
 * otherwise the host allowlist (ALLOWED_REDIRECT_HOSTS), exactly as before that setting existed.
 */
export function isRedirectPermitted(redirectUri: string, allowlist: RedirectAllowlist): boolean {
  return allowlist.allowedRedirectUris
    ? isRedirectUriAllowed(redirectUri, allowlist.allowedRedirectUris)
    : isRedirectAllowed(redirectUri, allowlist.allowedRedirectHosts);
}

export const CLIENT_LABEL_PATTERN = "[a-z0-9-]{1,32}";
const CLIENT_LABEL = new RegExp(`^${CLIENT_LABEL_PATTERN}$`);
export const DEFAULT_CLIENT_LABEL = "client";

/**
 * Turn free text into a client label slug (`[a-z0-9-]{1,32}`), e.g. "Claude Work" becomes
 * "claude-work". Anything that leaves nothing usable becomes "client".
 */
export function normaliseClientLabel(input: unknown): string {
  if (typeof input !== "string") return DEFAULT_CLIENT_LABEL;
  const slug = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // drop accents left as combining marks
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return CLIENT_LABEL.test(slug) ? slug : DEFAULT_CLIENT_LABEL;
}

/** Strict check for a label that has already been normalised. */
export function isValidClientLabel(label: unknown): label is string {
  return typeof label === "string" && CLIENT_LABEL.test(label);
}
