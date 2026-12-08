# Saif Git

Saif Git is a signed-in GitHub workspace. It reads the repositories your account can see, shows their files and commits, aggregates the JSON records in the `data/` folders this deployment is configured to read, and commits multi-file edits back through the GitHub Data API.

Two pieces, on two origins:

- **Frontend** — plain HTML, CSS, and vanilla JavaScript. Hosted on GitHub Pages, or served by the Worker's static assets.
- **API** — a Cloudflare Worker under `/api`. It handles GitHub OAuth, keeps the access token in an encrypted session cookie, and performs every GitHub read and write.

There is no build step and no framework.

## What changed from v1

v1 was hardwired to one repository and offered pull requests and merges in the browser. v2 removed all of that; v2.1 brought branch viewing, branch creation, and per-branch editing back — but not pull requests or merges:

| v1 | v2 / v2.1 |
| --- | --- |
| One hardcoded `owner`/`repo` | Repository picker over your own, contributed, and starred repositories |
| Branch selector | Branch selector per repository, with **New branch**; the choice is remembered per repository |
| Open PR / merge in the browser | Retired — do that on GitHub (`/api/pulls` returns `410`) |
| Single-file commit | Staged changeset: create, update, delete, rename, move in one atomic commit, on the selected branch |
| Public anonymous browsing of one repo | Every `/api` read requires sign-in, so private repositories work |
| Records from one repo | Dashboard aggregates `data/manifest.json` from a configured list of repositories |

Typical two-person flow: create a branch here, edit records on it, push happens as part of the commit, then merge to the default branch on GitHub. The dashboard always reads each source's default branch, so your edits appear there only after that merge; every dashboard row shows the branch it was read from so unmerged work is not mistaken for lost work.

## Access model

- **Sign-in required for data.** Only `/api/health` and `/api/session` answer anonymously. The repository list, file reads, and dashboard are all per-account, because the account decides what is visible.
- **Two approvals for writes.** The GitHub login must be in `ALLOWED_LOGINS`, and GitHub must report `push` permission on the specific repository being written.
- **Per-repository reads are re-checked.** Before any read or write, the Worker asks GitHub for that repository's `permissions`. A repository you cannot read returns `404`; one you can read but not write hides the write controls.
- **The site URL is not a secret, and it is not protection.** Anyone can load the page; they just see a sign-in screen.

## Architecture

```text
GitHub Pages (https://saifsirhan.github.io/saif-git/)
   │  fetch(url, { credentials: "include" })
   ▼
Cloudflare Worker  https://saif-git.<sub>.workers.dev/api
   ├── OAuth code exchange            → sg_session cookie (AES-GCM sealed)
   ├── reads   → GitHub REST + GraphQL with the session token
   └── writes  → origin + header + session + allowlist + push permission
                 then blobs → tree → commit → ref update (atomic)
```

The Worker never returns the GitHub token to page JavaScript. The session cookie holds a sealed copy of it, is `HttpOnly`, and is `SameSite=None; Secure` over HTTPS so the cross-origin fetch from Pages carries it. On `http://` origins (local development) it falls back to `SameSite=Lax`.

`PAGES_ORIGIN` is an exact-origin allowlist, not a wildcard. It does two jobs at once: it is the CORS `Access-Control-Allow-Origin` value, and it is the CSRF check on every write. A request from any other origin is rejected with `403 ORIGIN_NOT_ALLOWED`.

`PAGES_ORIGIN` holds **no path**, because a browser's `Origin` header never carries one. When the frontend is a GitHub Pages *project* site it lives under a path, so that path goes in `PAGES_BASE_PATH` and is used only to build the OAuth redirect after sign-in. Leave it unset when the app is served from the origin root.

## Views and routes

The frontend is a hash-routed single page. `<meta name="saif-git-api">` in `index.html` tells it where the Worker is; `/api` means "same origin".

| Route | Shows |
| --- | --- |
| `#landing` | Sign-in entry point and the reason for the last rejection |
| `#projects` | Scope tabs (All / Personal / Contributed / Starred), filter, recent repositories |
| `#dashboard` | Companies and Tasks aggregated from `DASHBOARD_REPOS`, with per-row provenance |
| `#repo/{owner}/{name}/code` / `#repo/{owner}/{name}/tree/{path}` | Tree listing and breadcrumb on the selected branch |
| `#repo/{owner}/{name}/file/{path}` | File preview with line numbers, on the selected branch |
| `#repo/{owner}/{name}/commits` | Recent commits on the selected branch |
| `#repo/{owner}/{name}/editor` | Staged changeset editor for the selected branch |

Old v1 hashes still resolve: `#workbench` → editor, `#workspace` → dashboard, `#branches` → code, `#search` → projects. Unknown hashes fall back to `#landing`.

Every repository view has **Open on GitHub** links, and the sidebar carries links to the repository, its branches, issues, pull requests, actions, and settings. Pull requests and merges happen there.

The branch selector is client state, not part of the URL: the hash routes above stay branch-free. Your selection is remembered per `owner/name` in `localStorage` and falls back to the default branch when it is unset or no longer exists. A deep link to a non-default branch is a GitHub concern.

## API surface

```text
GET    /api/health                                   ok, oauthConfigured
GET    /api/session                                  always 200: { authenticated, login, avatarUrl, expiresAt }
GET    /api/auth/login                               redirect to GitHub, or 503 if not configured
GET    /api/auth/callback                            OAuth return, sets sg_session
POST   /api/auth/logout                              clears the session

GET    /api/projects?scope=all|personal|contributed|starred
GET    /api/dashboard

GET    /api/repositories/{owner}/{name}
GET    /api/repositories/{owner}/{name}/tree/{branch}/{path}
GET    /api/repositories/{owner}/{name}/file/{branch}/{path}
GET    /api/repositories/{owner}/{name}/commits?branch={branch}
GET    /api/repositories/{owner}/{name}/branches
POST   /api/repositories/{owner}/{name}/branches
POST   /api/repositories/{owner}/{name}/changesets

GET    /api/pulls/...                                410 Gone (retired)
```

`{branch}` is a real branch name or the literal `default`, which the Worker resolves to the repository's default branch. The UI sends the selected branch; nothing hardcodes `main`. Branch routes are repository-scoped sub-resources, so every one of them is keyed by `{owner}/{name}` and passes the same per-request permission check as a file read: `GET .../branches` needs `pull`, `POST .../branches` needs `push` plus the write header, and a new branch can only be created from a branch name the caller can already reach — never from an arbitrary commit SHA.

## Changing files

Edits are staged in the browser and kept in `localStorage` per repository **and branch**, so navigating away, reloading, or closing the tab does not lose them and staged work cannot leak across branches. Switching the branch selector swaps in that branch's own changeset. The changeset is committed as one GitHub commit:

```json
{
  "branch": "feature-x",
  "message": "Add the North Gate record",
  "expectedHeadSha": "b3f1…",
  "changes": [
    { "operation": "create", "path": "data/companies/north-gate.json", "content": "{…}" },
    { "operation": "update", "path": "data/manifest.json", "content": "{…}" },
    { "operation": "rename", "from": "data/tasks/old.json", "to": "data/tasks/new.json", "content": "{…}" },
    { "operation": "delete", "path": "data/tasks/done.json" }
  ]
}
```

The Worker builds blobs, then one tree on top of the current commit (`sha: null` for deletions), then a commit whose parent is `expectedHeadSha`, then updates the ref with `force: false`. If the branch moved while you were editing, the ref update fails safely and the API answers:

```json
{ "error": "The branch changed while you were editing.",
  "errorCode": "NON_FAST_FORWARD", "currentHeadSha": "9c2a…" }
```

Your staged work is not discarded. The editor shows the conflict and offers **Reload and retry**, which re-reads the branch, rebases the changeset onto the new head, and lets you commit again. Limits: 50 files per changeset, 1 MB per file — larger files are edited on GitHub.

## Dashboard records

`GET /api/dashboard` reads `data/manifest.json` from each repository in `DASHBOARD_REPOS`, then each path listed under its `companies` and `tasks` arrays:

```json
{
  "companies": ["data/companies/cedar-coast.json"],
  "tasks": ["data/tasks/renew-contract.json"]
}
```

The response is `{ sources, companies, tasks, failures }`. Every row keeps its `owner`/`name`/`path` provenance, and a repository that is inaccessible, has no manifest, or has a bad entry is reported in `failures` instead of breaking the page. Up to 10 source repositories and 60 records per kind. **Edit** on any row stages that record in the changeset editor.

## Files

```text
saif-git/
├── index.html            shell, view sections, saif-git-api meta
├── style.css             single stylesheet, no build step
├── script.js             frontend: API client, router, views, changeset store
├── data/                 sample records served as static assets
├── admin/                Decap CMS (separate, unchanged, not part of v2 writes)
├── worker/
│   ├── index.js          fetch entry: /api first, then static assets
│   └── lib/
│       ├── api.js        routing, CORS, retired routes
│       ├── auth.js       OAuth login, callback, session, logout
│       ├── policy.js     origin allowlist, session and permission gates
│       ├── core.js       crypto, cookie and validation primitives
│       ├── github.js     GitHub fetch helper and response shaping
│       ├── repository.js projects list, tree, file, commits
│       ├── dashboard.js  manifest aggregation
│       └── changesets.js changeset validation and atomic Git Data commit
├── tests/                node:test suites for core, API, changesets, dashboard
├── wrangler.jsonc        Worker config, vars, assets
├── .dev.vars.example     local variable template
└── Architecture.v2.md    the design this implements
```

## Local development

```powershell
cd saif-git
Copy-Item .dev.vars.example .dev.vars
npm run dev
```

`npm run dev` and `npm run deploy` call Wrangler through `npx`, so the first run downloads it; there are no committed dependencies.

Open `http://127.0.0.1:8787/`. With `.dev.vars` as shipped, `PAGES_ORIGIN=http://localhost:8787` matches the dev origin, so the frontend and API are same-origin and everything except a real GitHub sign-in works. Sign-in needs a GitHub OAuth App whose callback is `http://127.0.0.1:8787/api/auth/callback`.

```powershell
npm test
```

The suite covers session sealing and tampering, the login allowlist, origin and anti-CSRF gates, the OAuth callback redirect with and without a `PAGES_BASE_PATH`, path and branch validation, repository scope listing, tree and file typing, default-branch resolution, branch listing and creation (permissions, name validation, missing source, duplicate branch), dashboard aggregation and failure reporting, changeset validation, and the non-fast-forward conflict path on a named branch.

## Deployment

### 1. Deploy the Worker

```powershell
npx wrangler login
npm run deploy
```

Note the printed URL, for example `https://saif-git.<your-subdomain>.workers.dev`.

### 2. Create the GitHub OAuth App

GitHub **Settings → Developer settings → OAuth Apps → New OAuth App**:

- **Homepage URL:** the Pages site URL
- **Authorization callback URL:** the Worker URL followed by `/api/auth/callback`

### 3. Add the secrets

Never put secrets in `wrangler.jsonc`, `script.js`, or Git.

```powershell
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ALLOWED_LOGINS
```

`ALLOWED_LOGINS` is a comma-separated list of GitHub usernames (`SaifSirhan,your-partner-login`). Generate `SESSION_SECRET` from at least 32 random bytes:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes)
```

### 4. Set the plain variables

In `wrangler.jsonc` (or with `wrangler secret put` if you prefer to keep them out of the repo):

| Variable | Meaning |
| --- | --- |
| `PAGES_ORIGIN` | Exact browser origin allowed to call the Worker. `https://saifsirhan.github.io` for Pages; only the origin, never a path. Comma-separated for more than one. |
| `PAGES_BASE_PATH` | Where the Pages site is mounted, e.g. `/saif-git` for a project site. Only the OAuth redirect uses it. Unset means the origin root. |
| `DASHBOARD_REPOS` | Comma-separated `owner/name` list the dashboard aggregates. |
| `GITHUB_OAUTH_SCOPE` | Default `repo`. Keep `repo` if any source repository is private. |
| `SESSION_TTL_SECONDS` | Default `28800` (8 hours), clamped to 300–604800. |
| `OAUTH_REDIRECT_URI` | Optional; only if the callback URL is not exactly the Worker URL plus `/api/auth/callback`. |

### 5. Publish the frontend

Either publish the static files as a GitHub Pages site, or just use the Worker URL — `wrangler.jsonc` serves the same files and runs the Worker first for `/api`.

For Pages, edit `index.html` so the frontend knows where the API lives:

```html
<meta name="saif-git-api" content="https://saif-git.<your-subdomain>.workers.dev/api">
```

Then redeploy the Worker so `PAGES_ORIGIN` and that URL agree. A mismatch shows up as `403` on reads and writes, not as a CORS warning you can ignore.

If the site is a project site such as `https://<user>.github.io/saif-git/`, set `PAGES_BASE_PATH=/saif-git` in the same redeploy. Without it, sign-in succeeds and lands you on the wrong page, because the Worker can only redirect to the bare origin.

Using the Worker URL as the app instead of Pages works for browsing, but writes need the Worker's own origin in `PAGES_ORIGIN` too. Otherwise every commit from that URL is refused with `403 ORIGIN_NOT_ALLOWED`.

### 6. Add a collaborator

1. Give them **Write** access on each repository they should edit: `https://github.com/<owner>/<repo>/settings/access`
2. Add their login to `ALLOWED_LOGINS`.
3. They sign in with their own GitHub account. Both checks must pass.

## Known limitations

- **Safari ITP.** A session cookie set by the Worker but sent from a Pages origin is third-party in Safari, and Intelligent Tracking Prevention can drop it after a short time or block it in a fresh private window. The symptom is the app asking you to sign in again. Serving the frontend from the Worker origin removes the problem entirely; that is the settled cure and is deliberately not taken in v2.
- **`DASHBOARD_REPOS` is a deployment-wide list.** It is not per user. Users see only the entries their own account can read; the rest appear under failures.
- **Files over 1 MB** must be edited on GitHub.
- **No caching layer.** Every read goes to GitHub, so a signed-in session uses your account's rate limit rather than the 60 requests per hour of anonymous access.

## Security notes

- OAuth `state` is verified against an `HttpOnly` state cookie.
- Sessions are AES-GCM sealed with authentication; a tampered or expired cookie simply reads as signed out.
- The GitHub token never reaches `script.js`.
- Writes require all four: allowed `Origin`, `X-Saif-Git-Action: 1`, a valid allowlisted session, and GitHub-reported push permission on that repository.
- Branch names, owner/name slugs, and file paths are validated before reaching GitHub; paths inside `.git` are rejected.
- Ref updates use `force: false`, so a changeset can never overwrite someone else's commit.
- The frontend builds the DOM with `createElement` and `textContent` — no `innerHTML` sinks.

## Troubleshooting

- **Sign-in says OAuth is not configured:** set the four secrets.
- **Sign-in returns `503` about `PAGES_ORIGIN`:** the variable is empty on that deployment; set it before the first login.
- **`403 ORIGIN_NOT_ALLOWED`:** `PAGES_ORIGIN` does not exactly match the browser origin (scheme, host, and port).
- **Sign-in lands on the wrong page:** the Worker redirects to `PAGES_ORIGIN` plus `PAGES_BASE_PATH`. If the app is a project site and the base path is unset, you land on the origin root instead. You are signed in — browse back to the app, then fix the variable.
- **`401` after working fine:** the session expired, or Safari dropped the cookie. Sign in again.
- **A repository is missing from the picker:** your account cannot read it, or it is outside the selected scope.
- **Dashboard row shows a failure:** that repository has no `data/manifest.json`, it is not valid JSON, or an entry points at a file that cannot be read.
- **`409 The branch changed while you were editing`:** someone committed while your changeset was open. Use **Reload and retry**; your staged content is kept.
- **`410` on an old link:** pull-request actions moved to GitHub. Branch viewing and creation are repository-scoped now.

## References

- [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
- [Cloudflare Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [GitHub OAuth Apps](https://docs.github.com/en/apps/oauth-apps)
- [GitHub REST API — Git Data](https://docs.github.com/en/rest/git)
- [Same-site cookies and third-party cookies](https://web.dev/articles/same-site-cookie-attribute)
- [Decap CMS Git Gateway](https://decapcms.org/docs/git-gateway-backend/)
