import assert from "node:assert/strict";
import test from "node:test";

import { handleApi } from "../worker/lib/api.js";
import { decryptSession, encryptSession } from "../worker/lib/core.js";

const env = {
  SESSION_SECRET: "s".repeat(40),
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  GITHUB_OWNER: "SaifSirhan",
  GITHUB_REPO: "saif-git",
  GITHUB_BRANCH: "main",
  ALLOWED_LOGINS: "SaifSirhan,partner",
};

async function sessionCookie() {
  const sealed = await encryptSession({
    login: "SaifSirhan",
    avatarUrl: "https://example.test/avatar.png",
    token: "github-token",
    expiresAt: Date.now() + 60_000,
  }, env.SESSION_SECRET);
  return `sg_session=${encodeURIComponent(sealed)}`;
}

function request(path, options = {}) {
  return new Request(`https://saif-git.pages.dev${path}`, options);
}

test("session endpoint reports an anonymous visitor", async () => {
  const response = await handleApi(request("/api/session"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authenticated: false,
    login: null,
    avatarUrl: null,
    oauthConfigured: true,
  });
});

test("branch creation rejects an anonymous request", async () => {
  const response = await handleApi(request("/api/branches", {
    method: "POST",
    headers: { "content-type": "application/json", "x-saif-git-action": "1" },
    body: JSON.stringify({ name: "feature/test", from: "main" }),
  }), env);
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /sign in/i);
});

test("branch creation rejects an unsafe branch name before calling GitHub", async () => {
  const response = await handleApi(request("/api/branches", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-saif-git-action": "1",
      cookie: await sessionCookie(),
    },
    body: JSON.stringify({ name: "bad name", from: "main" }),
  }), env);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /branch name/i);
});

test("write actions require the anti-CSRF header", async () => {
  const response = await handleApi(request("/api/branches", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: await sessionCookie(),
    },
    body: JSON.stringify({ name: "feature/test", from: "main" }),
  }), env);
  assert.equal(response.status, 403);
});

test("OAuth login fails closed when credentials are missing", async () => {
  const response = await handleApi(request("/api/auth/login"), {
    ...env,
    GITHUB_CLIENT_SECRET: "",
  });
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

test("OAuth callback creates an encrypted session for an approved collaborator", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "oauth-token" });
    }
    if (String(url).endsWith("/user")) {
      return Response.json({ login: "SaifSirhan", avatar_url: "https://example.test/avatar.png" });
    }
    if (String(url).endsWith("/repos/SaifSirhan/saif-git")) {
      return Response.json({ permissions: { push: true } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };

  try {
    const response = await handleApi(request("/api/auth/callback?code=abc&state=expected", {
      headers: { cookie: "sg_oauth_state=expected" },
    }), env);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://saif-git.pages.dev/?auth=success#workbench");
    const cookies = response.headers.getSetCookie();
    const sessionCookie = cookies.find((cookie) => cookie.startsWith("sg_session="));
    assert.ok(sessionCookie);
    assert.match(sessionCookie, /HttpOnly/);
    assert.match(sessionCookie, /SameSite=Lax/);
    const value = decodeURIComponent(sessionCookie.split(";")[0].slice("sg_session=".length));
    const session = await decryptSession(value, env.SESSION_SECRET);
    assert.equal(session.login, "SaifSirhan");
    assert.equal(session.token, "oauth-token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OAuth callback rejects a GitHub account outside the allowlist", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "oauth-token" });
    }
    if (String(url).endsWith("/user")) {
      return Response.json({ login: "intruder", avatar_url: "" });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };

  try {
    const response = await handleApi(request("/api/auth/callback?code=abc&state=expected", {
      headers: { cookie: "sg_oauth_state=expected" },
    }), env);
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /not allowed/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("branch creation uses the signed session and GitHub API", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", body: options.body });
    if (String(url).endsWith("/git/ref/heads/main")) {
      return Response.json({ object: { sha: "base-sha" } });
    }
    if (String(url).endsWith("/git/refs")) {
      return Response.json({ ref: "refs/heads/feature/test", object: { sha: "base-sha" } }, { status: 201 });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };

  try {
    const response = await handleApi(request("/api/branches", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-saif-git-action": "1",
        cookie: await sessionCookie(),
      },
      body: JSON.stringify({ name: "feature/test", from: "main" }),
    }), env);

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), {
      ok: true,
      branch: "feature/test",
      sha: "base-sha",
    });
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /repos\/SaifSirhan\/saif-git\/git\/ref\/heads\/main$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pull request merge validates the PR number and returns GitHub's result", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/pulls/7/merge") && options.method === "PUT") {
      return Response.json({ merged: true, message: "Pull Request successfully merged", sha: "merge-sha" });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };

  try {
    const response = await handleApi(request("/api/pulls/7/merge", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-saif-git-action": "1",
        cookie: await sessionCookie(),
      },
      body: JSON.stringify({ merge_method: "merge" }),
    }), env);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      merged: true,
      message: "Pull Request successfully merged",
      sha: "merge-sha",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
