import {
  decryptSession,
  encryptSession,
  isAllowedLogin,
  isSessionValid,
  jsonResponse,
  parseCookies,
  randomToken,
  serializeCookie,
  validateBranchName,
  validateFilePath,
} from "./core.js";

const SESSION_COOKIE = "sg_session";
const STATE_COOKIE = "sg_oauth_state";
const DEFAULT_TTL_SECONDS = 8 * 60 * 60;
const MAX_CONTENT_BYTES = 1_000_000;

class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function repoConfig(env) {
  return {
    owner: env.GITHUB_OWNER || "SaifSirhan",
    repo: env.GITHUB_REPO || "saif-git",
    branch: env.GITHUB_BRANCH || "main",
  };
}

function oauthConfigured(env) {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.SESSION_SECRET && env.ALLOWED_LOGINS);
}

function useSecureCookies(request) {
  return new URL(request.url).protocol === "https:";
}

function sessionCookie(session, request, maxAge) {
  return serializeCookie(SESSION_COOKIE, session, {
    maxAge,
    secure: useSecureCookies(request),
  });
}

function clearCookie(name, request) {
  return serializeCookie(name, "", {
    maxAge: 0,
    secure: useSecureCookies(request),
  });
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function readSession(request, env) {
  const cookies = parseCookies(request.headers.get("cookie"));
  if (!cookies[SESSION_COOKIE] || !env.SESSION_SECRET) {
    return null;
  }
  const session = await decryptSession(cookies[SESSION_COOKIE], env.SESSION_SECRET);
  return isSessionValid(session) ? session : null;
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > MAX_CONTENT_BYTES * 2) {
    throw new ApiError("The request body is too large.", 413);
  }
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError("The request body must be a JSON object.", 400);
    }
    return body;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError("The request body must be valid JSON.", 400);
  }
}

async function githubFetch(env, path, options = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "saif-git-workspace",
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(`https://api.github.com${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  let data = null;
  if (response.status !== 204) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const detail = data?.errors?.map((item) => item.message).filter(Boolean).join(" ");
    throw new ApiError(detail || data?.message || `GitHub request failed with HTTP ${response.status}.`, response.status);
  }

  return data;
}

function encodeRepoPath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

function base64EncodeText(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function pullSummary(pull) {
  return {
    number: pull.number,
    title: pull.title,
    state: pull.state,
    draft: Boolean(pull.draft),
    author: pull.user?.login || "unknown",
    head: pull.head?.ref || "",
    base: pull.base?.ref || "",
    htmlUrl: pull.html_url,
    createdAt: pull.created_at,
    updatedAt: pull.updated_at,
    mergeableState: pull.mergeable_state || "unknown",
  };
}

async function handleSession(request, env) {
  const session = await readSession(request, env);
  return jsonResponse({
    authenticated: Boolean(session),
    login: session?.login || null,
    avatarUrl: session?.avatarUrl || null,
    oauthConfigured: oauthConfigured(env),
  });
}

async function handleLogin(request, env) {
  if (!oauthConfigured(env)) {
    return jsonResponse({ error: "GitHub OAuth is not configured on this deployment." }, 503);
  }
  const url = new URL(request.url);
  const state = randomToken(24);
  const redirectUri = env.OAUTH_REDIRECT_URI || new URL("/api/auth/callback", url.origin).toString();
  const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
  authorizeUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", env.GITHUB_OAUTH_SCOPE || "public_repo");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("allow_signup", "true");

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl.toString(),
      "Set-Cookie": serializeCookie(STATE_COOKIE, state, {
        maxAge: 10 * 60,
        secure: useSecureCookies(request),
      }),
    },
  });
}

async function handleCallback(request, env) {
  if (!oauthConfigured(env)) {
    return jsonResponse({ error: "GitHub OAuth is not configured on this deployment." }, 503);
  }

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookies = parseCookies(request.headers.get("cookie"));
  const expectedState = cookies[STATE_COOKIE];

  if (!code || !state || !expectedState || !safeEqual(state, expectedState)) {
    return jsonResponse({ error: "The OAuth state is missing or does not match." }, 400);
  }

  const redirectUri = env.OAUTH_REDIRECT_URI || new URL("/api/auth/callback", url.origin).toString();
  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "saif-git-workspace",
    },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
    }),
  });
  const tokenData = await tokenResponse.json().catch(() => null);
  if (!tokenResponse.ok || !tokenData?.access_token) {
    return jsonResponse({ error: tokenData?.error_description || "GitHub did not return an access token." }, 400);
  }

  const token = tokenData.access_token;
  const user = await githubFetch(env, "/user", { token });
  if (!isAllowedLogin(user.login, env.ALLOWED_LOGINS)) {
    return jsonResponse({ error: "This GitHub account is not allowed to use the workspace." }, 403);
  }

  const { owner, repo } = repoConfig(env);
  const repository = await githubFetch(env, `/repos/${owner}/${repo}`, { token });
  if (!repository?.permissions?.push) {
    return jsonResponse({ error: "This GitHub account does not have write access to the repository." }, 403);
  }

  const ttl = Math.min(604800, Math.max(300, Number(env.SESSION_TTL_SECONDS) || DEFAULT_TTL_SECONDS));
  const session = await encryptSession({
    login: user.login,
    avatarUrl: user.avatar_url || "",
    token,
    expiresAt: Date.now() + ttl * 1000,
  }, env.SESSION_SECRET);

  const headers = new Headers({ Location: new URL("/?auth=success#workbench", url.origin).toString() });
  headers.append("Set-Cookie", sessionCookie(session, request, ttl));
  headers.append("Set-Cookie", clearCookie(STATE_COOKIE, request));
  return new Response(null, { status: 302, headers });
}

async function handleLogout(request) {
  return jsonResponse({ ok: true }, 200, {
    "Set-Cookie": clearCookie(SESSION_COOKIE, request),
  });
}

async function requireWriter(request, env) {
  if (request.headers.get("x-saif-git-action") !== "1") {
    throw new ApiError("The write request is missing its security header.", 403);
  }
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    throw new ApiError("Cross-origin writes are not allowed.", 403);
  }
  const session = await readSession(request, env);
  if (!session) {
    throw new ApiError("Sign in with GitHub before changing the repository.", 401);
  }
  return session;
}

async function createBranch(request, env, session) {
  const body = await readJsonBody(request);
  const name = String(body.name || "").trim();
  const from = String(body.from || repoConfig(env).branch).trim();
  if (!validateBranchName(name)) {
    throw new ApiError("The new branch name is not valid.", 400);
  }
  if (!validateBranchName(from)) {
    throw new ApiError("The source branch name is not valid.", 400);
  }

  const { owner, repo } = repoConfig(env);
  const base = await githubFetch(env, `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(from)}`, { token: session.token });
  const sha = base?.object?.sha;
  if (!sha) {
    throw new ApiError("GitHub did not return the source branch commit.", 502);
  }
  await githubFetch(env, `/repos/${owner}/${repo}/git/refs`, {
    token: session.token,
    method: "POST",
    body: { ref: `refs/heads/${name}`, sha },
  });
  return jsonResponse({ ok: true, branch: name, sha }, 201);
}

async function commitFile(request, env, session) {
  const body = await readJsonBody(request);
  const branch = String(body.branch || "").trim();
  const path = String(body.path || "").trim();
  const content = String(body.content ?? "");
  const message = String(body.message || "").trim();

  if (!validateBranchName(branch)) {
    throw new ApiError("Select a valid branch.", 400);
  }
  if (!validateFilePath(path)) {
    throw new ApiError("Enter a valid repository file path.", 400);
  }
  if (message.length === 0 || message.length > 200) {
    throw new ApiError("Commit messages must contain between 1 and 200 characters.", 400);
  }
  if (new TextEncoder().encode(content).byteLength > MAX_CONTENT_BYTES) {
    throw new ApiError("The file content is larger than 1 MB.", 413);
  }

  const { owner, repo } = repoConfig(env);
  const encodedPath = encodeRepoPath(path);
  let existingSha;
  try {
    const existing = await githubFetch(env, `/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`, { token: session.token });
    if (existing?.type !== "file") {
      throw new ApiError("The selected path is not a file.", 400);
    }
    existingSha = existing.sha;
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) {
      throw error;
    }
  }

  const result = await githubFetch(env, `/repos/${owner}/${repo}/contents/${encodedPath}`, {
    token: session.token,
    method: "PUT",
    body: {
      message,
      content: base64EncodeText(content),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    },
  });

  return jsonResponse({
    ok: true,
    commit: result?.commit?.sha || null,
    htmlUrl: result?.commit?.html_url || null,
  });
}

async function listPulls(request, env, session) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") || "open";
  if (!["open", "closed", "all"].includes(state)) {
    throw new ApiError("The pull request state is not valid.", 400);
  }
  const { owner, repo } = repoConfig(env);
  const pulls = await githubFetch(env, `/repos/${owner}/${repo}/pulls?state=${state}&per_page=30&sort=updated&direction=desc`, { token: session.token });
  return jsonResponse({ pulls: pulls.map(pullSummary) });
}

async function createPull(request, env, session) {
  const body = await readJsonBody(request);
  const title = String(body.title || "").trim();
  const head = String(body.head || "").trim();
  const base = String(body.base || repoConfig(env).branch).trim();
  const description = String(body.body || "").trim();

  if (title.length === 0 || title.length > 200) {
    throw new ApiError("Pull request titles must contain between 1 and 200 characters.", 400);
  }
  if (!validateBranchName(head) || !validateBranchName(base)) {
    throw new ApiError("Select valid head and base branches.", 400);
  }
  if (description.length > 10_000) {
    throw new ApiError("The pull request description is too long.", 413);
  }

  const { owner, repo } = repoConfig(env);
  const pull = await githubFetch(env, `/repos/${owner}/${repo}/pulls`, {
    token: session.token,
    method: "POST",
    body: { title, head, base, body: description },
  });
  return jsonResponse({ ok: true, pull: pullSummary(pull) }, 201);
}

async function mergePull(request, env, session, number) {
  if (!/^\d+$/u.test(number)) {
    throw new ApiError("The pull request number is not valid.", 400);
  }
  const body = await readJsonBody(request).catch(() => ({}));
  const method = String(body.merge_method || "merge");
  if (!["merge", "squash", "rebase"].includes(method)) {
    throw new ApiError("The merge method is not valid.", 400);
  }

  const { owner, repo } = repoConfig(env);
  const result = await githubFetch(env, `/repos/${owner}/${repo}/pulls/${number}/merge`, {
    token: session.token,
    method: "PUT",
    body: { merge_method: method },
  });
  return jsonResponse({
    ok: true,
    merged: Boolean(result?.merged),
    message: result?.message || "",
    sha: result?.sha || null,
  });
}

export async function handleApi(request, env) {
  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/?/u, "").replace(/\/+$/u, "");
    const method = request.method.toUpperCase();

    if (path === "session" && method === "GET") {
      return await handleSession(request, env);
    }
    if (path === "auth/login" && method === "GET") {
      return await handleLogin(request, env);
    }
    if (path === "auth/callback" && method === "GET") {
      return await handleCallback(request, env);
    }
    if (path === "auth/logout" && method === "POST") {
      return await handleLogout(request);
    }
    if (path === "branches" && method === "POST") {
      return await createBranch(request, env, await requireWriter(request, env));
    }
    if (path === "commit" && method === "POST") {
      return await commitFile(request, env, await requireWriter(request, env));
    }
    if (path === "pulls" && method === "GET") {
      return await listPulls(request, env, await requireWriter(request, env));
    }
    if (path === "pulls" && method === "POST") {
      return await createPull(request, env, await requireWriter(request, env));
    }
    const mergeMatch = path.match(/^pulls\/(\d+)\/merge$/u);
    if (mergeMatch && method === "POST") {
      return await mergePull(request, env, await requireWriter(request, env), mergeMatch[1]);
    }

    if (path === "" || path === "health") {
      return jsonResponse({ ok: true, service: "saif-git-api" });
    }
    return jsonResponse({ error: "API route not found." }, 404);
  } catch (error) {
    if (error instanceof ApiError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    console.error(error);
    return jsonResponse({ error: "The request could not be completed." }, 500);
  }
}
