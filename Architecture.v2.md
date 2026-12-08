# Saif Git — Architecture v2

Date: 2026-12-01
Replaces: the earlier GitLab-style repository-browser architecture (in-app branches, pull requests, merges)
Amended 2026-12-01 (v2.1): repository-scoped branch viewing, branch creation, and per-branch editing are back. Pull requests, merges, branch deletion, and conflict resolution remain out of scope. See "Branch scope" below.

## Product

Saif Git is an authenticated dashboard over JSON records stored in GitHub repositories: companies and tasks for an external client, aggregated across repositories and editable in the browser. Editing can target any branch, so two people can work without waiting on each other; the merge that publishes a branch to the default branch is done on GitHub. This tool is not a Git client.

## Non-goals

In-app pull requests, in-app merges, branch deletion, conflict-resolution UI, multi-user presence, notifications, webhooks, server-side changeset storage, KV, Durable Objects, Cloudflare Pages hosting, and any caching layer.

## Deployment

```text
Browser
  ├── GitHub Pages frontend   https://<user>.github.io/<repo>/
  │     static HTML/CSS/vanilla JS, no secrets, no repository data
  └── Cloudflare Worker API   https://<worker>.workers.dev/api
        OAuth, session, repository reads, changeset commits, dashboard aggregation
```

Different origins by design. Only the Worker holds the GitHub client secret and user tokens. Every frontend call is therefore a credentialed cross-origin request, and the session cookie is third-party from the browser's point of view (see Safari below).

## Security

**Sign-in.** GitHub OAuth web flow handled entirely by the Worker. `/api/auth/login` redirects to GitHub; `/api/auth/callback` exchanges the code, calls `/user`, checks the login against `ALLOWED_LOGINS`, and redirects back to Pages. The client secret never leaves the Worker.

**Session.** Stateless encrypted cookie on the Worker origin:
`sg_session=<encrypted>; HttpOnly; Secure; SameSite=None; Path=/`
Payload: login, avatar URL, GitHub token, expiry. Encrypted and signed with `SESSION_SECRET`, unreadable by the frontend, no server-side session store.

**Authorization is two layers.** (1) the login is allowlisted, (2) for every read and write the Worker re-checks the caller's GitHub permission on the target repository. The allowlist alone is never the boundary — a listed login still cannot touch a repository GitHub says it cannot access.

**CSRF.** The origin check is the entire v1 mitigation: writes are accepted only when `Origin == PAGES_ORIGIN` (exact configured value, never a wildcard). The frontend sends `credentials: 'include'` on every request and `X-Saif-Git-Action: 1` on writes; that header is a request-shape guard, not the defense. No CSRF tokens in v1.

**CORS.** Worker responds with `Access-Control-Allow-Origin: <PAGES_ORIGIN>`, `Access-Control-Allow-Credentials: true`, and an explicit method/header list. No `*`.

**Safari / ITP.** Third-party cookies can be blocked, so a user may sign in successfully and still appear anonymous on the next request. v1 behaviour: detect the missing session after the redirect and show a "log in again" prompt with a one-line explanation. If this proves persistent, the real fix is to serve the frontend from the Worker origin — out of scope for v1.

## Frontend routes

```text
#landing                              sign-in gate for anonymous visitors
#projects                             Personal / Contributed / Starred repository lists
#dashboard                            aggregated Companies + Tasks tables
#repo/{owner}/{name}/code             repository overview, selected branch
#repo/{owner}/{name}/tree/{path}      folder view
#repo/{owner}/{name}/file/{path}      read-only file view
#repo/{owner}/{name}/editor           staged multi-file changeset — the only write surface
#repo/{owner}/{name}/commits          read-only history
```

Deleted: `#repo/.../branches`, `#repo/.../collaborate`. Merge and PR actions become "Open on GitHub" links.

### Branch scope (v2.1)

A repository view carries one selected branch. It is client state (`state.branch`), not a URL segment: the hash router stays untouched, and a deep link to a non-default branch remains a GitHub concern. The selection is persisted per `owner/name` and falls back to `defaultBranch` when unset or when the stored branch no longer exists.

Read routes already accepted a `{branch}` segment in v2, where the frontend only ever sent the literal `default`. They now receive a real branch name, which `resolveBranch` validates before it reaches GitHub.

## Worker endpoints

```text
GET  /api/session
GET  /api/auth/login | /api/auth/callback
POST /api/auth/logout

GET  /api/projects?scope=personal|contributed|starred|all
GET  /api/repositories/{owner}/{name}
GET  /api/repositories/{owner}/{name}/tree/{branch}/{path}
GET  /api/repositories/{owner}/{name}/file/{branch}/{path}
GET  /api/repositories/{owner}/{name}/commits?branch={branch}
GET  /api/repositories/{owner}/{name}/branches
POST /api/repositories/{owner}/{name}/branches
POST /api/repositories/{owner}/{name}/changesets
GET  /api/dashboard
```

Deleted: the **global** `/api/branches`, `/api/pulls`, `/api/pulls/{n}/merge` — they still return `410 Gone`. v2.1 adds branch handling only as a repository-scoped sub-resource, so every route stays keyed by `{owner}/{name}` from the URL and the per-request permission check still applies. There is no `CONFIG.owner` / `CONFIG.repo` anywhere.

### Contracts

`repo` shape, reused below:

```json
{
  "id": 123, "owner": "SaifSirhan", "name": "saif-git", "fullName": "SaifSirhan/saif-git",
  "description": "Company records", "defaultBranch": "main", "private": true,
  "updatedAt": "2026-12-01T02:46:50Z",
  "permissions": { "pull": true, "push": true, "admin": false }
}
```

**`GET /api/session`** → `{ authenticated, login, avatarUrl, oauthConfigured, expiresAt }`

**`GET /api/projects?scope=`** → `{ scope, repositories: [repo] }`
Sources: `personal` = REST `GET /user/repos?affiliation=owner`; `starred` = REST `GET /user/starred`; `contributed` = GraphQL repository search `involves:@viewer` (REST affiliations have no GitLab-style "contributed"); `all` = union deduped by `id`.

**`GET /api/repositories/{owner}/{name}`** → `repo` + `githubUrl`

**`GET .../tree/{branch}/{path}`** → `{ branch, path, entries: [{ name, path, type: "blob" | "tree", size }] }`

**`GET .../file/{branch}/{path}`** → `{ branch, path, sha, size, content, editable, truncated, githubUrl }`
`content` is decoded text. Above the 1 MB inline threshold the Worker omits content and returns `editable: false`, `truncated: true`; the editor links to GitHub instead.

**`GET .../commits?branch=`** → `{ branch, commits: [{ sha, message, author, authoredAt, htmlUrl }] }`

**`GET .../branches`** → `{ defaultBranch, branches: [{ name, sha, isDefault }] }`
First page only (100 branches), default branch listed first. Requires `pull`, like every read.

**`POST .../branches`** — request body `{ "name": "feature-x", "from": "main" }` → `201 { ok: true, branch: { name, sha } }`
Requires `push` and the write header, same gate as a changeset. `name` runs through `validateBranchName`; `from` resolves to a head commit via `git/ref/heads/{from}`, then `POST git/refs` creates `refs/heads/{name}`. A name that already exists surfaces GitHub's `422` as a readable conflict, never as a silent success. Branches are created from a named branch, not an arbitrary SHA, so a caller cannot point a ref at a commit they cannot already reach by name.

**`POST .../changesets`** — request body:

```json
{
  "branch": "main",
  "expectedHeadSha": "abc123",
  "message": "Update Cedar & Coast",
  "changes": [
    { "operation": "update", "path": "data/companies/cedar-coast.json", "content": "{...}" },
    { "operation": "create", "path": "data/tasks/review.json", "content": "{...}" },
    { "operation": "delete", "path": "data/tasks/old.json" },
    { "operation": "rename", "from": "data/companies/a.json", "to": "data/companies/b.json" }
  ]
}
```

Operations: `create`, `update`, `delete`, `rename`, `move`. Git has no rename object, so rename and move are normalized to delete + add before assembly, and the editor says so in its UX. Every field is untrusted input.

Success `201` → `{ ok: true, commit: { sha, htmlUrl } }`
Conflict `409` → `{ ok: false, errorCode: "NON_FAST_FORWARD", currentHeadSha, message }`

`expectedHeadSha` is the head the editor loaded **for that branch**. The commit uses it as its only parent and the ref update sends `force: false`, so a branch that moved mid-edit fails as non-fast-forward instead of silently dropping the newer commit. `branch` may be any existing branch; it is validated and checked against `push` permission, and a changeset can never create the ref it writes to — `POST .../branches` does that first.

Changeset state itself lives only in the client (memory plus optional `localStorage`), keyed per `owner/name/branch` so staged work cannot leak across branches. The Worker holds nothing between requests.

**`GET /api/dashboard`** → `{ sources: [{ owner, name, branch, manifest }], companies: [{ source: { owner, name, path }, record }], tasks: [same], failures: [{ owner, name, reason }] }`
Sources come from `DASHBOARD_REPOS` (comma-separated `owner/name`), each expected to expose `data/manifest.json`. A repository that fails to load is reported in `failures` and does not blank the rest of the dashboard.

The dashboard reads each source's **default branch** and is unchanged by v2.1: a record committed to a feature branch is deliberately invisible until it is merged. Because that could read as lost work, `sources[].branch` is rendered next to the records and the dashboard states which branch it aggregated.

## Component boundaries

Frontend (vanilla JS, hash-routed SPA):

- **auth** — session bootstrap, sign-in redirect, sign-out, lost-session/ITP recovery
- **api-client** — Worker base URL, `credentials: 'include'`, JSON in/out, status → message mapping, timeouts
- **router** — hash parse/build, route guards, current `{owner}/{name}` selection
- **projects** — scope tabs, filter, recent repositories, open repository
- **repo-browser** — branch selector and creation, tree, folder, file preview, commit list, GitHub links
- **editor** — client-side staged changeset (the only writer), local validation, 409 recovery, optional draft persistence
- **dashboard** — Companies/Tasks tables from `/api/dashboard`, per-row "edit in repository" handoff to the editor

Worker:

- **auth** — OAuth login/callback/logout, session encrypt/decrypt, `ALLOWED_LOGINS`
- **github-client** — REST + GraphQL, token injection, ETag/Cache-Control passthrough, GitHub error normalization
- **repo-policy** — owner/name/branch/path validation, per-request permission check, Pages origin check, write guard
- **changeset-validator** — operation allowlist, path safety, size limits, duplicate/conflicting paths, rename normalization
- **commit-assembler** — blobs → tree (`base_tree`, deletions as `sha: null`) → commit → ref update with `force: false`
- **dashboard-aggregator** — `DASHBOARD_REPOS` → manifest → records → combined view with source provenance

Boundary rule: the frontend never talks to GitHub directly and never sees a token; the Worker never trusts a client-supplied path, operation, or head SHA without validating it.

## Data flow

**Sign-in**

```text
Pages → Worker /api/auth/login → GitHub authorize
GitHub → Worker /api/auth/callback?code&state
Worker: exchange code → GET /user → check ALLOWED_LOGINS → encrypt session
Worker: Set-Cookie sg_session (Worker origin) → 302 → Pages #projects
Pages → Worker /api/session (credentials: include) → Worker decrypts → identity
```

**Read a file**

```text
user picks repository + file
→ Pages → Worker /file/{branch}/{path}
Worker: valid session? → allowlisted login? → GitHub pull permission on {owner}/{name}?
→ GitHub contents API → { content, sha, editable }
→ read-only preview; "Edit" stages the file into the editor
```

**Commit a changeset**

```text
user stages create/update/delete/rename/move — client memory + localStorage only
→ POST /changesets { branch, expectedHeadSha, message, changes[] }
Worker: Origin == PAGES_ORIGIN → session → allowlist → push permission on target repo
→ validate every path, operation, size
→ GET ref/{branch}; head != expectedHeadSha → 409 NON_FAST_FORWARD (changeset stays on the client)
→ POST blobs for new/changed content
→ POST tree { base_tree, additions/updates, deletions as sha: null }
→ POST commit { tree, parents: [expectedHeadSha] }
→ PATCH ref { sha, force: false }        (409 here if the branch moved after the check)
→ 201 { commit.sha, commit.htmlUrl } → client clears changeset, refetches file + dashboard
```

On `409`, in order of preference: re-apply the changeset onto `currentHeadSha` and retry, or offer to open GitHub and finish there. Never discard staged work silently.

**Load dashboard**

```text
#dashboard → GET /api/dashboard
Worker: per DASHBOARD_REPOS entry → permission check → data/manifest.json → referenced record files
→ { companies[], tasks[], sources[], failures[] }
→ tables render, each row keeps owner/name/path provenance
```

## Caching

None in v1 beyond forwarding GitHub's `ETag` / `Last-Modified` / `Cache-Control` to the browser where appropriate. Private records never enter static assets. Bounded caching is a v2 concern and must be invalidatable on commit and never shared across users.

## Configuration

Required Worker environment: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`, `ALLOWED_LOGINS`, `PAGES_ORIGIN`, `DASHBOARD_REPOS`.
Optional: `SESSION_TTL_SECONDS` (default 8h), `GITHUB_OAUTH_SCOPE` (default `repo`, required for private repositories), `PAGES_BASE_PATH` (path prefix of the frontend, used only to build the OAuth redirect), `OAUTH_REDIRECT_URI` (only when the callback URL is not the Worker origin plus `/api/auth/callback`).

## Open questions

1. `PAGES_ORIGIN` is now set, and only its scheme, host, and port matter for CORS and the origin check. One correction to the earlier note here: the Pages site is a **project** site, so the app lives under a path such as `/saif-git/`, and that path does affect one thing — the OAuth redirect. It cannot go inside `PAGES_ORIGIN`, because a browser's `Origin` header never carries a path, so an exact match against a path-bearing value would reject every request. It lives in a separate `PAGES_BASE_PATH`, used only when the callback builds its redirect target.
2. "Contributed" uses GraphQL `involves:@viewer`, which is broader than "repositories where the user authored commits". Following the decision; revisit only if the tab proves too noisy.
3. `DASHBOARD_REPOS` is a static environment list. Per-user dashboard selection would reintroduce a storage dependency, so it is deferred rather than rejected.
4. Serving the frontend from the Worker origin is the known cure for Safari ITP cookie blocking. Deferred for v1 as decided; flagged here because it is the one settled decision with a user-visible failure mode.
