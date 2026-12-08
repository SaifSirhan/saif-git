import assert from "node:assert/strict";
import test from "node:test";

import { handleApi } from "../worker/lib/api.js";
import { decryptSession, encryptSession } from "../worker/lib/core.js";

const WORKER_ORIGIN = "https://saif-git-api.test";
const PAGES_ORIGIN = "https://saifsirhan.github.io";
const SESSION_SECRET = "s".repeat(40);

const env = {
  SESSION_SECRET,
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  ALLOWED_LOGINS: "SaifSirhan,partner",
  PAGES_ORIGIN,
  DASHBOARD_REPOS: "SaifSirhan/saif-git",
};

async function sessionCookie(login = "SaifSirhan") {
  const sealed = await encryptSession({
    login,
    avatarUrl: "https://example.test/avatar.png",
    token: "github-token",
    expiresAt: Date.now() + 60_000,
  }, SESSION_SECRET);
  return `sg_session=${encodeURIComponent(sealed)}`;
}

function request(path, options = {}) {
  return new Request(`${WORKER_ORIGIN}${path}`, options);
}

function writeHeaders(cookie, origin = PAGES_ORIGIN) {
  return {
    "content-type": "application/json",
    "x-saif-git-action": "1",
    origin,
    cookie,
  };
}

function stubGitHub(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url).replace("https://api.github.com", "");
    calls.push({ path, method: options.method || "GET", body: options.body });
    const response = handler(path, options);
    if (!response) {
      throw new Error(`Unexpected fetch ${String(url)}`);
    }
    return response;
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const repoData = (overrides = {}) => ({
  id: 1,
  name: "saif-git",
  full_name: "SaifSirhan/saif-git",
  owner: { login: "SaifSirhan" },
  description: "Company records",
  default_branch: "main",
  private: true,
  updated_at: "2026-12-01T02:46:50Z",
  html_url: "https://github.com/SaifSirhan/saif-git",
  permissions: { pull: true, push: true, admin: false },
  ...overrides,
});

const repoJson = (overrides = {}) => Response.json(repoData(overrides));

test("session endpoint reports an anonymous visitor", async () => {
  const response = await handleApi(request("/api/session"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authenticated: false,
    login: null,
    avatarUrl: null,
    oauthConfigured: true,
    expiresAt: null,
  });
});

test("session endpoint rejects a login outside the allowlist", async () => {
  const response = await handleApi(request("/api/session", {
    headers: { cookie: await sessionCookie("intruder") },
  }), env);
  assert.equal((await response.json()).authenticated, false);
});

test("repository reads require a signed-in session", async () => {
  const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git"), env);
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /sign in/i);
});

test("repository reads return the summary for an accessible repository", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/company-records") {
      return repoJson({ name: "company-records", full_name: "SaifSirhan/company-records" });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/company-records", {
      headers: { cookie: await sessionCookie() },
    }), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.fullName, "SaifSirhan/company-records");
    assert.equal(body.defaultBranch, "main");
    assert.equal(body.permissions.push, true);
  } finally {
    stub.restore();
  }
});

test("repository reads fail when GitHub denies access", async () => {
  const stub = stubGitHub(() => Response.json({ message: "Not Found" }, { status: 404 }));
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/private-elsewhere", {
      headers: { cookie: await sessionCookie() },
    }), env);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /does not allow this account/i);
  } finally {
    stub.restore();
  }
});

test("repository routes reject malformed owner and name values", async () => {
  const response = await handleApi(request("/api/repositories/Saif%20Sirhan/..%2F..", {
    headers: { cookie: await sessionCookie() },
  }), env);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /owner and name/i);
});

test("projects rejects an unknown scope", async () => {
  const response = await handleApi(request("/api/projects?scope=nonsense", {
    headers: { cookie: await sessionCookie() },
  }), env);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /scope/i);
});

test("projects maps the personal scope onto GitHub affiliations", async () => {
  const stub = stubGitHub((path) => {
    if (path.startsWith("/user/repos?")) {
      return Response.json([repoData()]);
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/projects?scope=personal", {
      headers: { cookie: await sessionCookie() },
    }), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.scope, "personal");
    assert.equal(body.repositories[0].fullName, "SaifSirhan/saif-git");
    assert.match(stub.calls[0].path, /affiliation=owner/);
  } finally {
    stub.restore();
  }
});

test("projects reads starred repositories", async () => {
  const stub = stubGitHub((path) => {
    if (path.startsWith("/user/starred?")) {
      return Response.json([repoData({ id: 9, name: "other", full_name: "someone/other" })]);
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/projects?scope=starred", {
      headers: { cookie: await sessionCookie() },
    }), env);
    const body = await response.json();
    assert.equal(body.repositories[0].name, "other");
  } finally {
    stub.restore();
  }
});

function contributedStub(viewerPermission) {
  return stubGitHub((path, options) => {
    if (path === "/graphql" && options.method === "POST") {
      return Response.json({
        data: {
          search: {
            nodes: [{
              databaseId: 42,
              name: "company-records",
              owner: { login: "SaifSirhan" },
              description: "Records",
              isPrivate: true,
              url: "https://github.com/SaifSirhan/company-records",
              pushedAt: "2026-12-01T00:00:00Z",
              defaultBranchRef: { name: "main" },
              ...(viewerPermission === null ? {} : { viewerPermission }),
            }],
          },
        },
      });
    }
    return null;
  });
}

async function contributedSummary(viewerPermission) {
  const stub = contributedStub(viewerPermission);
  try {
    const response = await handleApi(request("/api/projects?scope=contributed", {
      headers: { cookie: await sessionCookie() },
    }), env);
    const body = await response.json();
    return { repo: body.repositories[0], query: stub.calls[0].body };
  } finally {
    stub.restore();
  }
}

// GitHub removed Repository.permissions from the GraphQL schema; viewerPermission
// is the only field that answers this now, so the fixture must use its real shape.
test("projects uses GraphQL viewerPermission for the contributed scope", async () => {
  const { repo, query } = await contributedSummary("WRITE");
  assert.equal(repo.fullName, "SaifSirhan/company-records");
  assert.equal(repo.private, true);
  assert.match(query, /involves:@viewer/);
  assert.match(query, /viewerPermission/);
  assert.doesNotMatch(query, /permissions\s*\{/);
  assert.equal(repo.defaultBranch, "main");
});

test("contributed viewerPermission maps to the same pull, push and admin flags as REST", async () => {
  const expected = {
    READ: { pull: true, push: false, admin: false },
    TRIAGE: { pull: true, push: false, admin: false },
    MODERATE: { pull: true, push: false, admin: false },
    WRITE: { pull: true, push: true, admin: false },
    MAINTAIN: { pull: true, push: true, admin: false },
    ADMIN: { pull: true, push: true, admin: true },
    null: { pull: false, push: false, admin: false },
    "": { pull: false, push: false, admin: false },
  };
  for (const [role, flags] of Object.entries(expected)) {
    const { repo } = await contributedSummary(role === "null" ? null : role);
    assert.deepEqual(repo.permissions, flags, `viewerPermission ${JSON.stringify(role)}`);
  }
});

test("file reads decode repository content for the editor", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.startsWith("/repos/SaifSirhan/saif-git/contents/data/companies")) {
      return Response.json({
        type: "file",
        path: "data/companies/cedar-coast.json",
        sha: "file-sha",
        size: 6,
        content: Buffer.from('{"a":1}\n').toString("base64"),
        html_url: "https://github.com/SaifSirhan/saif-git/blob/main/data/companies/cedar-coast.json",
      });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/file/main/data/companies/cedar-coast.json", {
      headers: { cookie: await sessionCookie() },
    }), env);
    const body = await response.json();
    assert.equal(body.content, '{"a":1}\n');
    assert.equal(body.sha, "file-sha");
    assert.equal(body.editable, true);
    assert.equal(body.truncated, false);
  } finally {
    stub.restore();
  }
});

test("file reads above the inline threshold refuse content", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.includes("/contents/")) {
      return Response.json({ type: "file", path: "big.json", sha: "s", size: 1_500_000, content: "" });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/file/main/big.json", {
      headers: { cookie: await sessionCookie() },
    }), env);
    const body = await response.json();
    assert.equal(body.editable, false);
    assert.equal(body.truncated, true);
    assert.equal(body.content, null);
  } finally {
    stub.restore();
  }
});

test("tree reads list folder entries and reject file paths", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.startsWith("/repos/SaifSirhan/saif-git/contents/data?")) {
      return Response.json([
        { name: "manifest.json", path: "data/manifest.json", type: "file", size: 128 },
        { name: "companies", path: "data/companies", type: "dir" },
      ]);
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/tree/main/data", {
      headers: { cookie: await sessionCookie() },
    }), env);
    const body = await response.json();
    assert.deepEqual(body.entries.map((entry) => entry.type), ["tree", "blob"]);
  } finally {
    stub.restore();
  }
});

test("commits reads list recent history", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.startsWith("/repos/SaifSirhan/saif-git/commits?")) {
      return Response.json([{
        sha: "abc123",
        commit: { message: "Update records", author: { name: "Saif", date: "2026-12-01T02:46:50Z" } },
        author: { login: "SaifSirhan" },
        html_url: "https://github.com/SaifSirhan/saif-git/commit/abc123",
      }]);
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/commits?branch=main", {
      headers: { cookie: await sessionCookie() },
    }), env);
    const body = await response.json();
    assert.equal(body.commits[0].sha, "abc123");
    assert.equal(body.commits[0].author, "SaifSirhan");
  } finally {
    stub.restore();
  }
});

test("writes from a foreign origin are refused before GitHub is called", async () => {
  const stub = stubGitHub(() => null);
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie(), "https://evil.example"),
      body: JSON.stringify({ branch: "main", expectedHeadSha: "abc1234", message: "x", changes: [] }),
    }), env);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).errorCode, "ORIGIN_NOT_ALLOWED");
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test("writes require the anti-CSRF header", async () => {
  const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
    method: "POST",
    headers: { origin: PAGES_ORIGIN, "content-type": "application/json", cookie: await sessionCookie() },
    body: JSON.stringify({ branch: "main", expectedHeadSha: "abc1234", message: "x", changes: [] }),
  }), env);
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /security header/i);
});

test("changesets require push permission", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson({ permissions: { pull: true, push: false, admin: false } });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "main",
        expectedHeadSha: "abc1234",
        message: "Update",
        changes: [{ operation: "update", path: "data/a.json", content: "{}" }],
      }),
    }), env);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /cannot write/i);
  } finally {
    stub.restore();
  }
});

test("changesets reject unsafe paths", async () => {
  const stub = stubGitHub((path) => (path === "/repos/SaifSirhan/saif-git" ? repoJson() : null));
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "main",
        expectedHeadSha: "abc1234",
        message: "Leak",
        changes: [{ operation: "update", path: ".git/config", content: "{}" }],
      }),
    }), env);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /\.git/i);
  } finally {
    stub.restore();
  }
});

test("changesets reject the same path twice", async () => {
  const stub = stubGitHub((path) => (path === "/repos/SaifSirhan/saif-git" ? repoJson() : null));
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "main",
        expectedHeadSha: "abc1234",
        message: "Dup",
        changes: [
          { operation: "update", path: "data/a.json", content: "{}" },
          { operation: "delete", path: "data/a.json" },
        ],
      }),
    }), env);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /more than once/i);
  } finally {
    stub.restore();
  }
});

test("changesets require the branch version the edits were based on", async () => {
  const stub = stubGitHub((path) => (path === "/repos/SaifSirhan/saif-git" ? repoJson() : null));
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "main",
        message: "No anchor",
        changes: [{ operation: "update", path: "data/a.json", content: "{}" }],
      }),
    }), env);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /based on/i);
  } finally {
    stub.restore();
  }
});

test("changesets report a conflict when the branch moved", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.startsWith("/repos/SaifSirhan/saif-git/git/ref/heads/")) {
      return Response.json({ object: { sha: "beef001" } });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "main",
        expectedHeadSha: "cafe001",
        message: "Update",
        changes: [{ operation: "update", path: "data/a.json", content: "{}" }],
      }),
    }), env);
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.errorCode, "NON_FAST_FORWARD");
    assert.equal(body.currentHeadSha, "beef001");
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test("changesets assemble one commit with additions, edits, and deletions", async () => {
  const stub = stubGitHub((path, options) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.startsWith("/repos/SaifSirhan/saif-git/git/ref/heads/")) {
      return Response.json({ object: { sha: "abcdef1" } });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/commits/abcdef1") {
      return Response.json({ tree: { sha: "base-tree" } });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/blobs" && options.method === "POST") {
      return Response.json({ sha: `blob-${stub.calls.length}` }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/trees" && options.method === "POST") {
      return Response.json({ sha: "new-tree" }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/commits" && options.method === "POST") {
      return Response.json({ sha: "new-commit", html_url: "https://github.com/SaifSirhan/saif-git/commit/new-commit" }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/refs/heads/main" && options.method === "PATCH") {
      return Response.json({ ref: "refs/heads/main", object: { sha: "new-commit" } });
    }
    return null;
  });

  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "main",
        expectedHeadSha: "abcdef1",
        message: "Update records",
        changes: [
          { operation: "update", path: "data/companies/cedar-coast.json", content: '{"name":"Cedar & Coast"}' },
          { operation: "create", path: "data/tasks/new.json", content: '{"title":"New task"}' },
          { operation: "delete", path: "data/tasks/old.json" },
        ],
      }),
    }), env);

    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.commit.sha, "new-commit");

    const trees = JSON.parse(stub.calls.find((call) => call.path.endsWith("/git/trees")).body);
    assert.equal(trees.base_tree, "base-tree");
    assert.deepEqual(
      trees.tree.map((entry) => [entry.path, entry.sha === null ? "delete" : "add"]),
      [
        ["data/companies/cedar-coast.json", "add"],
        ["data/tasks/new.json", "add"],
        ["data/tasks/old.json", "delete"],
      ],
    );

    const commit = JSON.parse(stub.calls.find((call) => call.path === "/repos/SaifSirhan/saif-git/git/commits").body);
    assert.deepEqual(commit.parents, ["abcdef1"]);

    const refUpdate = JSON.parse(stub.calls.find((call) => call.method === "PATCH").body);
    assert.equal(refUpdate.force, false);
  } finally {
    stub.restore();
  }
});

test("changesets normalize a rename into a delete and an add", async () => {
  const stub = stubGitHub((path, options) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.startsWith("/repos/SaifSirhan/saif-git/git/ref/heads/")) {
      return Response.json({ object: { sha: "abcdef1" } });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/commits/abcdef1") {
      return Response.json({ tree: { sha: "base-tree" } });
    }
    if (path.includes("/contents/data/companies/old.json")) {
      return Response.json({ type: "file", path: "data/companies/old.json", content: Buffer.from('{"name":"Old"}').toString("base64") });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/blobs" && options.method === "POST") {
      return Response.json({ sha: "blob-1" }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/trees" && options.method === "POST") {
      return Response.json({ sha: "new-tree" }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/commits" && options.method === "POST") {
      return Response.json({ sha: "new-commit" }, { status: 201 });
    }
    if (options.method === "PATCH") {
      return Response.json({ ref: "refs/heads/main" });
    }
    return null;
  });

  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "main",
        expectedHeadSha: "abcdef1",
        message: "Rename company file",
        changes: [{ operation: "rename", from: "data/companies/old.json", to: "data/companies/new.json" }],
      }),
    }), env);

    assert.equal(response.status, 201);
    const trees = JSON.parse(stub.calls.find((call) => call.path.endsWith("/git/trees")).body);
    assert.deepEqual(
      trees.tree.map((entry) => ({ path: entry.path, deleted: entry.sha === null })),
      [
        { path: "data/companies/old.json", deleted: true },
        { path: "data/companies/new.json", deleted: false },
      ],
    );
  } finally {
    stub.restore();
  }
});

test("dashboard aggregates manifest records and reports partial failures", async () => {
  const manifest = {
    companies: ["data/companies/cedar-coast.json", "data/companies/missing.json"],
    tasks: ["data/tasks/review-launch-checklist.json"],
  };
  const records = {
    "data/companies/cedar-coast.json": { name: "Cedar & Coast", status: "Lead" },
    "data/tasks/review-launch-checklist.json": { title: "Review launch checklist", status: "In Progress" },
  };

  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.includes("/contents/data/manifest.json")) {
      return Response.json({ type: "file", path: "data/manifest.json", content: Buffer.from(JSON.stringify(manifest)).toString("base64") });
    }
    for (const [file, record] of Object.entries(records)) {
      if (path.includes(`/contents/${file}`)) {
        return Response.json({ type: "file", path: file, content: Buffer.from(JSON.stringify(record)).toString("base64") });
      }
    }
    if (path.includes("/contents/data/companies/missing.json")) {
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
    return null;
  });

  try {
    const response = await handleApi(request("/api/dashboard", {
      headers: { cookie: await sessionCookie() },
    }), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.companies[0].record.name, "Cedar & Coast");
    assert.equal(body.companies[0].source.path, "data/companies/cedar-coast.json");
    assert.equal(body.tasks[0].record.title, "Review launch checklist");
    assert.equal(body.sources.length, 1);
    assert.match(body.failures[0].reason, /could not be read/);
  } finally {
    stub.restore();
  }
});

test("dashboard reports an inaccessible repository as a failure", async () => {
  const stub = stubGitHub(() => Response.json({ message: "Not Found" }, { status: 404 }));
  try {
    const response = await handleApi(request("/api/dashboard", {
      headers: { cookie: await sessionCookie() },
    }), { ...env, DASHBOARD_REPOS: "SaifSirhan/gone" });
    const body = await response.json();
    assert.deepEqual(body.companies, []);
    assert.equal(body.failures[0].reason, "not accessible with this account");
  } finally {
    stub.restore();
  }
});

test("branch and pull request routes are retired", async () => {
  for (const path of ["/api/branches", "/api/pulls", "/api/pulls/7/merge"]) {
    const response = await handleApi(request(path, {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: "{}",
    }), env);
    assert.equal(response.status, 410, path);
    assert.match((await response.json()).error, /on GitHub/i);
  }
});

test("allowed origins receive credentialed CORS headers and others do not", async () => {
  const allowed = await handleApi(request("/api/session", { headers: { origin: PAGES_ORIGIN } }), env);
  assert.equal(allowed.headers.get("access-control-allow-origin"), PAGES_ORIGIN);
  assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");

  const blocked = await handleApi(request("/api/session", { headers: { origin: "https://evil.example" } }), env);
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);
});

test("preflight requests are answered for the Pages origin only", async () => {
  const allowed = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
    method: "OPTIONS",
    headers: { origin: PAGES_ORIGIN },
  }), env);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), PAGES_ORIGIN);

  const blocked = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
    method: "OPTIONS",
    headers: { origin: "https://evil.example" },
  }), env);
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);
});

test("OAuth login fails closed when credentials are missing", async () => {
  const response = await handleApi(request("/api/auth/login"), { ...env, GITHUB_CLIENT_SECRET: "" });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /not configured/i);
});

test("OAuth callback rejects a mismatched state", async () => {
  const response = await handleApi(request("/api/auth/callback?code=abc&state=wrong", {
    headers: { cookie: "sg_oauth_state=expected" },
  }), env);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /state/i);
});

test("OAuth callback creates a cross-origin session and returns to Pages", async () => {
  const stub = stubGitHub((url) => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "oauth-token" });
    }
    if (url === "/user") {
      return Response.json({ login: "SaifSirhan", avatar_url: "https://example.test/avatar.png" });
    }
    return null;
  });

  try {
    const response = await handleApi(request("/api/auth/callback?code=abc&state=expected", {
      headers: { cookie: "sg_oauth_state=expected" },
    }), env);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), `${PAGES_ORIGIN}/#projects`);
    const cookies = response.headers.getSetCookie();
    const session = cookies.find((cookie) => cookie.startsWith("sg_session="));
    assert.match(session, /HttpOnly/);
    assert.match(session, /Secure/);
    assert.match(session, /SameSite=None/);
    const value = decodeURIComponent(session.split(";")[0].slice("sg_session=".length));
    const opened = await decryptSession(value, SESSION_SECRET);
    assert.equal(opened.login, "SaifSirhan");
    assert.equal(opened.token, "oauth-token");
  } finally {
    stub.restore();
  }
});

test("OAuth callback returns to a GitHub Pages project path when configured", async () => {
  const stub = stubGitHub((url) => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "oauth-token" });
    }
    if (url === "/user") {
      return Response.json({ login: "SaifSirhan", avatar_url: "" });
    }
    return null;
  });

  try {
    for (const basePath of ["/saif-git", "saif-git", "/saif-git/"]) {
      const response = await handleApi(request("/api/auth/callback?code=abc&state=expected", {
        headers: { cookie: "sg_oauth_state=expected" },
      }), { ...env, PAGES_BASE_PATH: basePath });
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), `${PAGES_ORIGIN}/saif-git#projects`);
    }
  } finally {
    stub.restore();
  }
});

test("OAuth callback rejects a GitHub account outside the allowlist", async () => {
  const stub = stubGitHub((url) => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "oauth-token" });
    }
    if (url === "/user") {
      return Response.json({ login: "intruder", avatar_url: "" });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/auth/callback?code=abc&state=expected", {
      headers: { cookie: "sg_oauth_state=expected" },
    }), env);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /not allowed/i);
  } finally {
    stub.restore();
  }
});

test("branch reads require a signed-in session", async () => {
  const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches"), env);
  assert.equal(response.status, 401);
});

test("branches list the default branch first with its commit sha", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path === "/repos/SaifSirhan/saif-git/branches?per_page=100") {
      return Response.json([
        { name: "feature-x", commit: { sha: "aaa111" } },
        { name: "main", commit: { sha: "bbb222" } },
      ]);
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches", {
      headers: { cookie: await sessionCookie() },
    }), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.defaultBranch, "main");
    assert.deepEqual(body.branches, [
      { name: "main", sha: "bbb222", isDefault: true },
      { name: "feature-x", sha: "aaa111", isDefault: false },
    ]);
  } finally {
    stub.restore();
  }
});

test("branch creation requires push permission", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson({ permissions: { pull: true, push: false, admin: false } });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({ name: "notes", from: "main" }),
    }), env);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /cannot write/i);
    assert.deepEqual(stub.calls.map((call) => call.path), ["/repos/SaifSirhan/saif-git"]);
  } finally {
    stub.restore();
  }
});

test("branch creation refuses a request without the write header", async () => {
  const stub = stubGitHub((path) => (path === "/repos/SaifSirhan/saif-git" ? repoJson() : null));
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: PAGES_ORIGIN,
        cookie: await sessionCookie(),
      },
      body: JSON.stringify({ name: "notes", from: "main" }),
    }), env);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /security header/i);
  } finally {
    stub.restore();
  }
});

test("branch creation rejects an invalid branch name before calling GitHub", async () => {
  const stub = stubGitHub((path) => (path === "/repos/SaifSirhan/saif-git" ? repoJson() : null));
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({ name: "refs/../notes", from: "main" }),
    }), env);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /branch name is not valid/i);
  } finally {
    stub.restore();
  }
});

test("branch creation reports a missing source branch", async () => {
  const stub = stubGitHub((path) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path === "/repos/SaifSirhan/saif-git/git/ref/heads/gone") {
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({ name: "notes", from: "gone" }),
    }), env);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /source branch "gone" does not exist/i);
  } finally {
    stub.restore();
  }
});

test("branch creation turns GitHub's duplicate reference into a readable conflict", async () => {
  const stub = stubGitHub((path, options) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path === "/repos/SaifSirhan/saif-git/git/ref/heads/main") {
      return Response.json({ object: { sha: "abcdef1" } });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/refs" && options.method === "POST") {
      return Response.json({
        message: "Validation Failed",
        errors: [{ resource: "Ref", field: "ref", code: "custom", message: "Reference already exists" }],
      }, { status: 422 });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({ name: "notes", from: "main" }),
    }), env);
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /already exists/i);
  } finally {
    stub.restore();
  }
});

test("branch creation points the new ref at the source head commit", async () => {
  const stub = stubGitHub((path, options) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path === "/repos/SaifSirhan/saif-git/git/ref/heads/main") {
      return Response.json({ object: { sha: "abcdef1" } });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/refs" && options.method === "POST") {
      return Response.json({ ref: "refs/heads/notes", object: { sha: "abcdef1" } }, { status: 201 });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/branches", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({ name: "notes", from: "main" }),
    }), env);
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body.branch, { name: "notes", sha: "abcdef1" });

    const created = stub.calls.find((call) => call.path === "/repos/SaifSirhan/saif-git/git/refs");
    assert.equal(created.method, "POST");
    assert.deepEqual(JSON.parse(created.body), { ref: "refs/heads/notes", sha: "abcdef1" });
  } finally {
    stub.restore();
  }
});

test("changesets commit to the requested branch, not the default one", async () => {
  const stub = stubGitHub((path, options) => {
    if (path === "/repos/SaifSirhan/saif-git") {
      return repoJson();
    }
    if (path.startsWith("/repos/SaifSirhan/saif-git/git/ref/heads/")) {
      return Response.json({ object: { sha: "abcdef1" } });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/commits/abcdef1") {
      return Response.json({ tree: { sha: "base-tree" } });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/blobs" && options.method === "POST") {
      return Response.json({ sha: "blob-1" }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/trees" && options.method === "POST") {
      return Response.json({ sha: "new-tree" }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/commits" && options.method === "POST") {
      return Response.json({ sha: "new-commit", html_url: "https://github.com/SaifSirhan/saif-git/commit/new-commit" }, { status: 201 });
    }
    if (path === "/repos/SaifSirhan/saif-git/git/refs/heads/saif-notes" && options.method === "PATCH") {
      return Response.json({ ref: "refs/heads/saif-notes", object: { sha: "new-commit" } });
    }
    return null;
  });
  try {
    const response = await handleApi(request("/api/repositories/SaifSirhan/saif-git/changesets", {
      method: "POST",
      headers: writeHeaders(await sessionCookie()),
      body: JSON.stringify({
        branch: "saif-notes",
        expectedHeadSha: "abcdef1",
        message: "Edit on a branch",
        changes: [{ operation: "update", path: "data/companies/cedar-coast.json", content: "{}" }],
      }),
    }), env);
    assert.equal(response.status, 201);

    const refUpdate = stub.calls.find((call) => call.method === "PATCH");
    assert.equal(refUpdate.path, "/repos/SaifSirhan/saif-git/git/refs/heads/saif-notes");
    assert.equal(JSON.parse(refUpdate.body).force, false);
  } finally {
    stub.restore();
  }
});
