# Setup

About 10 minutes. You need a GitHub account, a Cloudflare account (the free plan covers requests and KV; see the README's [Limits](../README.md#limits) for CPU) and Node 22.18 or later (or no Node at all: see [Deploy from GitHub Actions](#deploy-from-github-actions)).

**Fast path:** once you have the private repo, the storage token (step 2), your numeric id (step 3) and, optionally, a GitHub OAuth app (step 8), one command does the rest. It signs in to Cloudflare, creates the KV namespace, writes `wrangler.local.toml`, deploys and asks for the secrets with hidden input:

```sh
scripts/setup.sh --github-id <numeric id> --memory-repo <owner/name> [--client-id <OAuth client id>]
```

The steps below are the same thing by hand.

Throughout, `<worker>` means your Worker's host, for example `mcp-commonplace.your-subdomain.workers.dev`.

## 1. Create the private memory repo

Create a new **private** repository on GitHub, for example `memory`, with a `main` branch (add a README when you create it, so the branch exists). To start from the example layout, copy the contents of [`examples/memory-repo`](../examples/memory-repo) into it, or import an existing Claude export later (see the [README](../README.md#importer-and-grok-brief)).

## 2. Create the storage token

GitHub > your profile picture > **Settings** > **Developer settings** > **Personal access tokens** > **Fine-grained tokens** > **Generate new token**.

- Resource owner: the account that owns the memory repo.
- Expiration: a date you are happy to rotate by.
- Repository access: **Only select repositories**, then pick only the memory repo.
- Permissions, repository: **Contents: Read and write**. GitHub adds **Metadata: Read-only** automatically.
- Click **Generate token** and copy it. You store it as `MEMORY_GITHUB_TOKEN` in step 9.

## 3. Find your numeric GitHub id

Logins can be renamed and re-registered, so the allowlist uses the numeric id.

```sh
curl -s https://api.github.com/users/<your-login>
```

Read the `"id"` field. This goes into `ALLOWED_GITHUB_IDS` (comma-separated if more than one person).

## 4. Install and sign in to Cloudflare

```sh
git clone https://github.com/boscofoulsham/mcp-commonplace.git
cd mcp-commonplace
npm ci
npx wrangler login
```

## 5. Create the KV namespace

```sh
npx wrangler kv namespace create OAUTH_KV
```

Copy the `id` it prints. The binding must be named `OAUTH_KV`. If Wrangler offers to add the binding to your config file for you, decline: the template already has an `OAUTH_KV` binding, and you paste the id into it in the next step.

## 6. Create your local config

```sh
cp wrangler.toml wrangler.local.toml
```

`wrangler.local.toml` is gitignored. Edit it and fill in:

| Setting | Value |
|---|---|
| `[[kv_namespaces]] id` | the KV namespace id from step 5 |
| `ALLOWED_GITHUB_IDS` | your numeric id from step 3 |
| `MEMORY_REPO` | `owner/name` of the private memory repo |
| `MEMORY_BRANCH` | `main` unless you use another branch |
| `MCP_RESOURCE` | leave the placeholder for now; you set it in step 7 |
| `ALLOWED_REDIRECT_HOSTS` | keep `claude.ai,localhost,127.0.0.1`; see [clients.md](clients.md) for Grok |
| `ALLOWED_REDIRECT_URIS` | optional, recommended: uncomment the example to allow only Claude's exact callbacks (see below) |
| `COMMIT_AUTHOR_NAME`, `COMMIT_AUTHOR_EMAIL` | optional, set both or neither |

The Worker refuses to serve while any value still contains a `<placeholder>`, and it never reports the value, only the setting name.

### Exact redirect URIs (optional)

`ALLOWED_REDIRECT_HOSTS` lets any path on a listed host receive authorisation codes. `claude.ai` is shared by every Claude user, so for a tighter check set `ALLOWED_REDIRECT_URIS` to the exact callbacks your clients use:

```toml
ALLOWED_REDIRECT_URIS = "https://claude.ai/api/mcp/auth_callback,http://localhost/callback,http://127.0.0.1/callback"
```

- `https://claude.ai/api/mcp/auth_callback` is the callback Claude's connectors use (Claude Help Center, "Get started with custom connectors using remote MCP").
- Claude Code listens on `http://localhost:<port>/callback` with a random port unless you pass `--callback-port` (Claude Code docs, "Connect Claude Code to tools via MCP"). Version 2.1.229 sent `http://127.0.0.1:<port>/callback` instead, which the third entry covers; drop it if you do not need it.

When this setting is present it replaces the host check: each redirect URI must match an entry in scheme, host, port and path (host case aside), and `ALLOWED_REDIRECT_HOSTS` is not used for matching, though it is still validated. Entries must be https, or http on `localhost` or `127.0.0.1`, with no userinfo, query or fragment. A loopback entry without a port matches any port, as RFC 8252 section 7.3 asks for native apps; write a port to pin it. Leave the setting out to keep the host check exactly as before. If a client you trust is refused, look up its full callback URI in its documentation and add it to the list.

## 7. Deploy once to learn the URL

```sh
npx wrangler deploy -c wrangler.local.toml
```

Wrangler prints the URL, for example `https://mcp-commonplace.your-subdomain.workers.dev`. The Worker answers with a "not configured" error until you finish. Now set `MCP_RESOURCE` in `wrangler.local.toml` to that URL with `/mcp` on the end, in canonical form (lowercase, https, no trailing slash):

```toml
MCP_RESOURCE = "https://mcp-commonplace.your-subdomain.workers.dev/mcp"
```

## 8. Create the GitHub OAuth app

GitHub > your profile picture > **Settings** > **Developer settings** > **OAuth Apps** > **New OAuth App** (the button reads **Register a new application** if you have none yet).

- Application name: anything, for example `mcp-commonplace`.
- Homepage URL: `https://<worker>`
- Authorization callback URL: `https://<worker>/callback`
- Leave **Enable Device Flow** unticked, then click **Register application**.

An OAuth app has exactly one callback URL, so if you later move to a custom domain, update it. On the app's page, copy the **Client ID**, click **Generate a new client secret** and copy the secret. You need both in the next step.

## 9. Set the secrets

Each command prompts for the value, so nothing lands in your shell history.

```sh
npx wrangler secret put GITHUB_CLIENT_ID -c wrangler.local.toml
npx wrangler secret put GITHUB_CLIENT_SECRET -c wrangler.local.toml
npx wrangler secret put MEMORY_GITHUB_TOKEN -c wrangler.local.toml
```

## 10. Deploy again

```sh
npx wrangler deploy -c wrangler.local.toml
```

## 11. Verify

```sh
curl -i https://<worker>/mcp
```

Expect `HTTP/2 401` with a `WWW-Authenticate: Bearer resource_metadata=...` header. A `500` with `server_not_configured` means a var or secret is missing; run `npx wrangler tail -c wrangler.local.toml` and read the problem names (never values) in the log.

```sh
curl https://<worker>/.well-known/oauth-authorization-server
```

Expect JSON listing `authorization_endpoint`, `token_endpoint`, `registration_endpoint` and `code_challenge_methods_supported` containing `S256`.

Then connect a client: [clients.md](clients.md).

## 12. Optional: rate limiting

Client registration at `/oauth/register` is open, as MCP clients require, and each registration uses one of the free plan's 1,000 KV writes a day. The sign-in and token endpoints can be reached without a token too.

The Worker has built-in rate limiting with Cloudflare's [Workers Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). It works on `workers.dev` addresses as well as on your own domain, and nothing needs creating first. Uncomment the `[[ratelimits]]` blocks at the end of `wrangler.local.toml` and deploy again (with [Deploy from GitHub Actions](#deploy-from-github-actions), set the variables `RATE_LIMIT_AUTH` and `RATE_LIMIT_MCP` instead):

| Binding | Applies to | Key | Example |
|---|---|---|---|
| `AUTH_RATE_LIMITER` | `/authorize`, `/callback`, `/oauth/token`, `/oauth/register` | client IP (an IPv6 address by its /64) | 20 requests per 60 seconds |
| `MCP_RATE_LIMITER` | `/mcp`, after the token and allowlist checks | GitHub user id | 300 requests per 60 seconds |

Each binding is optional; without it that check does not run and the Worker behaves as before. `namespace_id` is any positive integer, written as a string, that no other rate limiter in your account uses. `period` must be 10 or 60 seconds. Over the limit the Worker answers 429 with `Retry-After: 60` and a short message that says nothing about the caller; browsers get a page, OAuth and MCP clients get JSON. One sign-in takes about five requests on the auth endpoints, so keep `AUTH_RATE_LIMITER` well above that.

Limits:

- Cloudflare counts separately in each of its locations and the counts are eventually consistent, so a limit is approximate. It slows a flood from one address; it is not a quota.
- The longest window is 60 seconds, so no limit here caps a day. One address at 20 registrations a minute could still use up the 1,000 KV writes in under an hour, and many addresses together are not limited at all. Rate limiting makes the attack slower and costlier; it does not rule it out.
- If the binding itself fails, the request is allowed, so a limiter outage cannot lock you out.

If you serve the Worker from your own domain on Cloudflare, you can add a WAF rate-limiting rule instead or as well (Security > WAF > Rate limiting rules; the free plan includes one rule), for example 5 requests per 10 seconds per IP on `/oauth/register`. Such rules apply to zones you own, not to `workers.dev` addresses.

## Deploy from GitHub Actions

Optional. Instead of steps 4 to 7, 9 and 10 (and the setup script); steps 1 to 3, 8 and 11 stay, your fork of this repository can deploy the Worker itself with [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml). Your machine needs no Node; everything below happens on github.com and dash.cloudflare.com. The committed `wrangler.toml` keeps its placeholders: the workflow fills them from GitHub Actions variables into a generated `wrangler.deploy.toml` (with [`scripts/deploy-config.ts`](../scripts/deploy-config.ts), which checks the values with the Worker's own validator first) and uploads the Worker secrets with the deploy.

The workflow runs only when you start it (**Actions** > **Deploy** > **Run workflow**), or on a pushed `v*` tag if you set the repository variable `DEPLOY_ON_TAG` to `true`. It never runs for pull requests. It first runs the type check, lint and tests, then the deploy job in the GitHub Environment `production`.

### A. Cloudflare: account id, API token, KV namespace

- **Account id:** shown on the **Workers & Pages** overview in dash.cloudflare.com (it is also the hex string in the address bar after `dash.cloudflare.com/`). On the same page, check that your account has a `workers.dev` subdomain (new accounts pick one there on first visit); a deploy from CI cannot choose it for you.
- **API token:** your profile > **API Tokens** > **Create Token** > **Create Custom Token**, with:
  - Permissions: **Account** > **Workers Scripts** > **Edit**. That is enough to create and deploy the Worker and set its secrets; binding the KV namespaces, Vectorize and Workers AI by name or id needs no extra permission.
  - Only if you set `WORKER_DOMAIN`: also **Zone** > **Workers Routes** > **Edit**, with Zone Resources limited to that domain's zone.
  - Account Resources: only your account. Optionally restrict the client IP ranges and set an expiry.
- **KV namespace:** **Storage & Databases** > **KV** > **Create**, name it for example `mcp-commonplace-oauth`, and copy its id. (The name is free; the binding name `OAUTH_KV` is set by `wrangler.toml`.)

Cloudflare documents the token for CI in [GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) and what each action needs in [Workers authorization](https://developers.cloudflare.com/workers/authorization/workers/).

### B. Your Worker URL

Before the first deploy you already know the URL: `https://<worker-name>.<your-workers.dev-subdomain>.workers.dev`, where the Worker name is `mcp-commonplace` unless you set `WORKER_NAME`. `MCP_RESOURCE` is that URL followed by `/mcp`; the OAuth app's callback (step 8) is that URL followed by `/callback`. With `WORKER_DOMAIN`, use `https://<that domain>` instead (the domain must be a zone on your Cloudflare account).

### C. GitHub: environment, variables and secrets

In your fork: **Settings** > **Environments** > **New environment**, name it `production`. Add yourself under **Required reviewers** so each deploy waits for your approval, and under **Deployment branches and tags** allow only `main` (and `v*` tags if you use `DEPLOY_ON_TAG`). Put the secrets below in this environment (**Environment secrets**), so only an approved deploy job can read them. The variables can be environment variables too, or repository variables (**Settings** > **Secrets and variables** > **Actions** > **Variables**); `DEPLOY_ON_TAG` must be a repository variable.

Variables (not secret; they appear in the deploy log):

| Variable | Required | Value |
|---|---|---|
| `MCP_RESOURCE` | yes | Worker URL plus `/mcp`, in canonical form (B) |
| `ALLOWED_GITHUB_IDS` | yes | your numeric GitHub id (step 3), comma-separated for several |
| `MEMORY_REPO` | yes | `owner/name` of the private memory repo |
| `OAUTH_KV_ID` | yes | id of the KV namespace from A |
| `ALLOWED_REDIRECT_HOSTS` | no | default `claude.ai,localhost,127.0.0.1`; see [clients.md](clients.md) for Grok |
| `ALLOWED_REDIRECT_URIS` | no | exact redirect URIs, comma-separated; replaces the host check when set (see [Exact redirect URIs](#exact-redirect-uris-optional)) |
| `MEMORY_BRANCH` | no | default `main` |
| `COMMIT_AUTHOR_NAME`, `COMMIT_AUTHOR_EMAIL` | no | set both or neither |
| `WORKER_NAME` | no | Worker name, default `mcp-commonplace` |
| `WORKER_DOMAIN` | no | a custom domain such as `mcp.example.com`, added as a Custom Domain route |
| `VECTORIZE_INDEX`, `INDEX_KV_ID` | no | hybrid search: the Vectorize index name and the INDEX_KV namespace id (see the end of `wrangler.toml` for how to create them); set both, and the workflow adds the `AI`, `VECTORIZE` and `INDEX_KV` bindings. Leave those blocks commented out in `wrangler.toml` |
| `RERANK` | no | `on` adds the reranker to hybrid search |
| `RATE_LIMIT_AUTH` | no | rate limiting of the auth endpoints (step 12) as `limit/period`, e.g. `20/60`; period `10` or `60` seconds. Adds the `AUTH_RATE_LIMITER` binding |
| `RATE_LIMIT_MCP` | no | rate limiting of `/mcp` (step 12), e.g. `300/60`. Adds the `MCP_RATE_LIMITER` binding. Each of the two works on its own; leave their blocks commented out in `wrangler.toml` |
| `RATE_LIMIT_AUTH_NAMESPACE_ID`, `RATE_LIMIT_MCP_NAMESPACE_ID` | no | the limiters' `namespace_id`, default `1001` and `1002`; change them only if another rate limiter in your Cloudflare account uses those |
| `DEPLOY_ON_TAG` | no | `true` to also deploy on pushed `v*` tags (repository variable) |

Secrets:

| Secret | Required | Value |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | yes | the API token from A |
| `CLOUDFLARE_ACCOUNT_ID` | yes | your Cloudflare account id |
| `GH_CLIENT_ID` | first deploy | Client ID of the GitHub OAuth app (step 8); uploaded as the Worker secret `GITHUB_CLIENT_ID` |
| `GH_CLIENT_SECRET` | first deploy | its client secret; uploaded as `GITHUB_CLIENT_SECRET` |
| `MEMORY_GITHUB_TOKEN` | first deploy | the storage token (step 2) |

GitHub does not allow secret names that start with `GITHUB_`, hence the `GH_` names. Each deploy uploads the Worker secrets that are set, together with the new version (`wrangler deploy --secrets-file`); a Worker secret whose GitHub secret is not set keeps its current value. So you can delete the three from GitHub after the first deploy and keep only the Cloudflare pair there, or keep them there to rotate: change the GitHub secret, run the workflow.

### D. Run it

**Actions** > **Deploy** > **Run workflow** on `main`, then approve the deploy job. The workflow fails with the setting's name (never its value) if a variable is missing or invalid, and at the end checks that `MCP_RESOURCE` answers `401`, as in step 11. Then connect a client: [clients.md](clients.md).

### How the workflow is hardened

- Actions are pinned to commit SHAs, as in CI; Dependabot updates them. The token has `contents: read` only, and checkout keeps no credentials.
- The check job installs dependencies with their install scripts, like CI, but holds no secrets. The deploy job runs `npm ci --ignore-scripts` and uses no dependency cache, so no package install script and no cache another run saved ever runs next to the Cloudflare token. Wrangler works without install scripts: esbuild and workerd ship their binaries as optional dependencies, which stay installed (see [esbuild's notes on `--ignore-scripts`](https://esbuild.github.io/getting-started/#install-esbuild); do not add `--omit=optional` there, as esbuild cannot work with both).
- The Worker secrets go into a temporary file readable only by the runner user, which the job deletes afterwards; they are never echoed.
- Only one deploy runs at a time; a second one waits.

## Rotating and removing

- **Rotate the storage token:** create a new one, run `npx wrangler secret put MEMORY_GITHUB_TOKEN -c wrangler.local.toml`, delete the old token on GitHub.
- **Revoke someone:** remove their id from `ALLOWED_GITHUB_IDS` and deploy. Existing tokens stop working on their next request.
- **Remove everything:** `npx wrangler delete -c wrangler.local.toml`, delete the KV namespace, and delete the GitHub OAuth app and token.

## Local development

For a local Worker, create `.dev.vars` (gitignored) next to `wrangler.local.toml` with the three secrets and `MCP_RESOURCE=http://localhost:8787/mcp` (values in `.dev.vars` override `[vars]` during `wrangler dev`), then run:

```sh
npx wrangler dev -c wrangler.local.toml
```

Plain HTTP is accepted only on `localhost` and `127.0.0.1`. Because an OAuth app has one callback URL, use a second GitHub OAuth app with the callback `http://localhost:8787/callback` for local sign-in.
