# Saif Git architecture v3 — an admin-controlled workspace

Status: proposed. Supersedes the access model in `Architecture.v2.md`; v2 remains the record of the
repository-viewing and changeset-writing layers, which this document keeps unchanged.

Written after the operator stated the goal as: several developers in different teams sign in to one
website, work on different projects, and one admin grants, hides, and monitors all of it.

## Decisions taken before this document

| Question | Answer |
| --- | --- |
| Who decides what a person can see | The admin, inside the website |
| Does hiding a project also block the API | Yes — the app refuses before GitHub is contacted |
| Whose GitHub credential reads and writes | The signed-in person's own token, both directions |
| Is chat/presence in this slice | No — parked, see "Parked" |

## Trust model

Two layers, and they are not symmetric.

**GitHub is the floor.** Every read and write uses the signed-in person's OAuth token, so a repository
that person cannot read is unreachable no matter what the database says, and a repository they cannot
push to stays unwritable no matter what role the admin gave them. Commit authorship stays human.

**The app is the ceiling.** The database decides which registered projects a person sees and works in.
Because the app cannot widen GitHub's answer, "the admin grants access" is two steps, and the UI must
say so rather than let the admin believe one step did it:

1. Admin registers the project and grants the person. The website now lists it.
2. The owner invites that person on GitHub. The website can now load it.

Until step 2 happens the project appears with its real GitHub error, not a fake success.

The app can only subtract, never add. That is a consequence of the credential choice, not a limitation
of the schema.

## Data model

One D1 database, `saif-git-acl`. Three tables in slice 1.

```sql
CREATE TABLE users (
  id           INTEGER PRIMARY KEY,
  login        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  avatar_url   TEXT    NOT NULL DEFAULT '',
  role         TEXT    NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  created_at   TEXT    NOT NULL,
  last_seen_at TEXT    NOT NULL
);

CREATE TABLE projects (
  id           INTEGER PRIMARY KEY,
  owner        TEXT    NOT NULL COLLATE NOCASE,
  name         TEXT    NOT NULL COLLATE NOCASE,
  display_name TEXT    NOT NULL,
  visibility   TEXT    NOT NULL DEFAULT 'granted' CHECK (visibility IN ('granted', 'all-members')),
  created_at   TEXT    NOT NULL,
  UNIQUE (owner, name)
);

CREATE TABLE memberships (
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  role        TEXT    NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor', 'lead')),
  granted_by  INTEGER REFERENCES users(id),
  granted_at  TEXT    NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
```

`login` is `COLLATE NOCASE` because GitHub logins are case-insensitive but not case-stable; the session
stores whatever GitHub returned, and rows must not fork on capitalisation.

`visibility = 'all-members'` is the escape hatch for the convenience v2 gave by accident: one row makes
a project visible to everyone who can sign in, without inserting a membership per person.

`memberships.role` is an **app-side** role. It never overrides GitHub. `editor` and `lead` gate the
website's own write surfaces; whether a commit actually lands is still GitHub's decision.

## Enforcement

A single new function in `worker/lib/policy.js`, used by every route that names a repository:

```js
requireProjectAccess(request, env, session, owner, name, level)
```

Order, and the order is the security property:

```text
1. session          → 401 unsigned in
2. users row        → 403 NOT_A_MEMBER   (a login the admin removed cannot reach anything)
3. projects row     → 404 PROJECT_NOT_REGISTERED
4. membership or visibility='all-members', or users.role='admin'
                      → 403 NOT_GRANTED
5. GitHub permissions (existing repositoryAccess)
                      → 404 unreadable / 403 unwritable for level
```

GitHub is asked last, so a hand-written request to an exact `/api/repositories/{owner}/{name}/...` URL
follows the same path as the UI and gets the same `403`. Nothing in the current code consults the app
layer, so this function replaces `repositoryAccess()` at each call site rather than sitting beside it.

Admins bypass step 4 only. They do not bypass steps 2, 3, or 5 — an admin who is not a GitHub
collaborator still cannot read the repository.

### Bootstrap and break-glass

`ALLOWED_LOGINS` stops being the general gate and becomes the emergency one. On a successful OAuth
callback, every login in `ALLOWED_LOGINS` is ensured to exist with `role = 'admin'`.

The consequence must be stated plainly: **revoking an admin who is listed in `ALLOWED_LOGINS` does not
stick.** They are re-promoted on their next sign-in. To revoke permanently, remove them from the secret
as well. This is deliberate — a wrong row must never be able to lock the operator out of the account
that can fix the row — but it means the secret is still a real control, and it stays a
`wrangler secret put` that only the operator can run.

Everyone else is created by the admin in the website, or on first sign-in if the admin pre-added their
login as a `member` row.

### Who may sign in at all

v2 refuses an unknown GitHub account inside the OAuth callback via `isAllowedLogin()`, and re-checks that
same secret on every request in `readSession()` ([worker/lib/policy.js:40](worker/lib/policy.js)). Both
halves have to move, or the admin's decisions are second-guessed by a secret:

- **Callback:** accept the login if it is in `ALLOWED_LOGINS` **or** a `users` row exists for it.
  Otherwise `403` with "Ask an admin to add you." Without this, any GitHub account in the world could
  complete the OAuth flow and hold a valid sealed session, which the app would then have to refuse
  request by request instead of at the door.
- **`readSession()`:** keeps the seal and expiry checks, drops the `ALLOWED_LOGINS` comparison. The
  membership question is answered by the database, per request, in `requireProjectAccess()`.

**Revocation is therefore immediate, and it works because of the per-request read, not because of the
cookie.** Sessions are stateless sealed cookies with no server-side store, so there is nothing to delete
when an admin removes a person — their `sg_session` stays cryptographically valid until it expires. The
`users` row check on every request is what actually cuts them off, which is why step 2 sits before GitHub
in the enforcement order rather than being folded into the sign-in step. A removed person who reloads the
page gets `403 NOT_A_MEMBER`, and no repository endpoint will serve them.

`last_seen_at` is refreshed by the same read path, throttled to once a minute per session so the activity
slice does not turn every page into a write.

## API surface

New, all under the existing write gates (`Origin`, `X-Saif-Git-Action`, session) plus `role = 'admin'`:

```text
GET    /api/admin/overview                       users, projects, counts
GET    /api/admin/users
POST   /api/admin/users                          { login, role }
PATCH  /api/admin/users/{login}                  { role }
DELETE /api/admin/users/{login}                  removes the person and their grants
GET    /api/admin/projects
POST   /api/admin/projects                       { owner, name, displayName, visibility }
PATCH  /api/admin/projects/{id}                  { displayName, visibility }
DELETE /api/admin/projects/{id}
GET    /api/admin/projects/{id}/members
PUT    /api/admin/projects/{id}/members/{login}  { role }
DELETE /api/admin/projects/{id}/members/{login}
```

Changed:

```text
GET    /api/projects                             GitHub's answer, annotated: each repository carries
                                                 granted (bool), projectRole, and registered (bool)
GET    /api/repositories/...                     now passes requireProjectAccess()
POST   /api/repositories/.../changesets          ditto, level 'push'
POST   /api/repositories/.../branches            ditto, level 'push'
```

`/api/projects` deliberately does not filter. The listing is GitHub's truth, and the app adds labels, so
an admin can discover an unregistered repository and grant it from the place they are already looking.
Filtering here would hide the thing the admin needs to act on.

`memberships.role` maps onto surfaces exactly: any membership reads; `editor`, `lead`, or admin creates
branches and commits changesets; admin is the only role that reaches `/api/admin/*`. These are app-side
surfaces only — GitHub still decides whether the resulting commit or branch is actually permitted.

`/api/health` and `/api/session` stay anonymous. `/api/dashboard` gains the same gate per source
repository and skips sources that are not registered or not granted, reporting them as `hidden` rather
than `failed` — an ungranted project must not look like a broken one.

## Frontend

`#projects` keeps its tabs, and the tabs keep telling the truth about GitHub. What changes is what
happens when you pick something:

- A granted project opens as it does today.
- A repository GitHub shows but the admin has not granted opens a **Not granted here** screen with the
  reason and, for an admin, a **Register and grant** action right there. This is the path that keeps the
  admin from having to leave the page to do their job.
- A login with no `users` row sees the same screen for everything, with "Ask an admin".

New `#admin` route: two panels, People and Projects, each a table with inline add, role select, and
remove. No separate theme, no separate layout — the existing table and form styles.

`#landing` and the sidebar show the signed-in person's role, so nobody wonders whether they are looking
at an admin view.

## Testing

The ACL is security code, so it is tested as a matrix rather than as a happy path. For each of
`member | admin | removed | not-a-member`, against `visibility = granted | all-members`, against
`level = pull | push`, assert the exact status and error code — 32 cases, table-driven, in
`tests/acl.test.js`.

Three cases that are the actual risk, called out because a suite can be green while all three are wrong:

1. A direct request to an exact repository URL for a non-granted project is `403`, not `200`.
2. A granted project the person cannot read on GitHub is still `404` — the app must not leak that the
   repository exists with content it cannot serve.
3. A removed admin who is still in `ALLOWED_LOGINS` is re-promoted, and the test asserts that this is
   the documented behaviour, not an accident.

D1 is reached through an in-memory fake implementing `prepare().bind().all()`, so no dependency is added
and the zero-build-step rule survives. **That fake never executes SQL**, so it cannot catch a bad
`CHECK`, a missing index, or a `COLLATE` typo. Schema validity is therefore checked once per change
against a real local database:

```powershell
wrangler d1 migrations apply saif-git-acl --local
npx wrangler d1 execute saif-git-acl --local --file=./worker/schema.sql --json
```

and the gap between the fake and the real engine is reported, not assumed away.

## Rollout

Order matters, because the gate goes up before any project is registered.

```text
1. npx wrangler d1 create saif-git-acl        → paste the database_id into wrangler.jsonc
2. worker/schema.sql + migrations dir, applied to the real (remote) database
3. deploy the Worker with the gate in place    → reads are dark until step 4
4. sign in, register the existing projects, grant the people
```

Steps 3 and 4 belong in one sitting. Between them the site lists nothing and every repository read is
`404 PROJECT_NOT_REGISTERED`. If that is unacceptable, the alternative is to ship the admin surface and
the database first and turn the gate on in the next deploy — which is a feature flag by another name, so
it is offered as a deliberate choice rather than built in.

## Slices

Each slice is independently deployable and has an acceptance test the operator can run in a browser.

**1. Access control.** Schema, `requireProjectAccess`, admin API, `#admin`, the Not-granted screen.
Done when: a second login sees only granted projects, a direct API call to an ungranted repository is
`403`, and the operator can grant and revoke without leaving the site.

**2. Tasks as work items.** A `tasks` table (project, title, body, assignee, status, created_by), a
**My tasks** page, and task creation from any repository view. Replaces the current `data/tasks` JSON
records for assignment purposes; the JSON records stay as the source of truth for record content.
Done when: one person leaves a task for the other and it appears on their page.

**3. Activity and monitoring.** An `activity` table written by the Worker on commit, grant, revoke, and
task events, an activity feed per project, and the admin's cross-project view. This is where presence
gets cheap — a `last_seen_at` heartbeat, not a socket.
Done when: the admin can say what happened in every project today without opening GitHub.

**4. Merge in the website.** Reverses v2's retirement of merge. GitHub's merge API with the person's own
token, so only someone GitHub allows can merge, and the button appears on a branch that is behind.
Deliberately last: it is the smallest slice and the one most likely to be wanted differently.

## Parked

**Chat and presence.** Designed in full before this re-scope: one shared team room, a Durable Object with
hibernatable WebSockets, roster recomputed from `getWebSockets()` plus serialized attachments, a 50-message
rolling buffer, an alarm that clears it five minutes after the room empties, and an `Origin` check on the
handshake because browsers do not apply CORS to WebSocket upgrades. It is parked because it is a second
new subsystem underneath a brand-new access boundary, and slice 3's activity feed delivers most of the
"who is doing what" value with no socket at all. The design is sound and this document records it so the
work is not repeated.

**Teams.** Not modelled. There are two people. Per-person grants are a strict subset of what teams would
allow, and `memberships` migrates into a team table without re-deriving anything. Building teams before a
second team exists would be designing on air.

## Non-goals

No identity provider other than GitHub. No per-branch or per-path access control. No private or encrypted
messaging. No audit log that survives an admin deleting rows. No claim that an app-side `role` is a
security boundary — GitHub's answer is the boundary for content, and the app's answer is the boundary for
visibility.

## Open questions

1. Does an app-side `viewer` need to be able to *see* a repository they cannot read on GitHub, or is the
   Not-granted screen enough? This document assumes the latter.
2. Should `DASHBOARD_REPOS` be replaced by the `projects` table in slice 1 or slice 3? Replacing it in
   slice 1 removes one deployment-wide secret list and one source of drift, at the cost of making the
   dashboard depend on the admin having registered things.
3. Who is the second admin? A single operator account is a bus factor of one, and `ALLOWED_LOGINS` is
   where the answer lives until the admin surface can promote someone.
