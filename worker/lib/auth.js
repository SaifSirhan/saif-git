import {
  ApiError,
  encryptSession,
  isAllowedLogin,
  jsonResponse,
  parseCookies,
  randomToken,
  serializeCookie,
} from "./core.js";
import { githubFetch } from "./github.js";
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  configuredOrigins,
  readSession,
} from "./policy.js";

const DEFAULT_TTL_SECONDS = 8 * 60 * 60;

export function oauthConfigured(env) {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.SESSION_SECRET && env.ALLOWED_LOGINS);
}

function useSecureCookies(request) {
  return new URL(request.url).protocol === "https:";
}

function sessionCookie(session, request, maxAge) {
  const secure = useSecureCookies(request);
  return serializeCookie(SESSION_COOKIE, session, {
    maxAge,
    secure,
    sameSite: secure ? "None" : "Lax",
  });
}

function clearCookie(name, request) {
  const secure = useSecureCookies(request);
  return serializeCookie(name, "", {
    maxAge: 0,
    secure,
    sameSite: secure ? "None" : "Lax",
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

function pagesTarget(env, hash) {
  const origin = configuredOrigins(env)[0];
  if (!origin) {
    throw new ApiError("PAGES_ORIGIN is not configured on this deployment.", 503);
  }
  // PAGES_ORIGIN stays a bare origin because the browser's Origin header never
  // carries a path; a Pages project site needs this separate path to redirect.
  const basePath = (env.PAGES_BASE_PATH || "").trim().replace(/^\/+/u, "").replace(/\/+$/u, "");
  return basePath ? `${origin}/${basePath}#${hash}` : `${origin}/#${hash}`;
}

export async function handleSession(request, env) {
  const session = await readSession(request, env);
  return jsonResponse({
    authenticated: Boolean(session),
    login: session?.login || null,
    avatarUrl: session?.avatarUrl || null,
    oauthConfigured: oauthConfigured(env),
    expiresAt: session?.expiresAt || null,
  });
}

export async function handleLogin(request, env) {
  if (!oauthConfigured(env)) {
    return jsonResponse({ error: "GitHub OAuth is not configured on this deployment." }, 503);
  }
  const url = new URL(request.url);
  const state = randomToken(24);
  const redirectUri = env.OAUTH_REDIRECT_URI || new URL("/api/auth/callback", url.origin).toString();
  const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
  authorizeUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", env.GITHUB_OAUTH_SCOPE || "repo");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("allow_signup", "false");

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl.toString(),
      "Set-Cookie": serializeCookie(STATE_COOKIE, state, {
        maxAge: 10 * 60,
        secure: useSecureCookies(request),
        sameSite: useSecureCookies(request) ? "None" : "Lax",
      }),
    },
  });
}

export async function handleCallback(request, env) {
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

  const ttl = Math.min(604800, Math.max(300, Number(env.SESSION_TTL_SECONDS) || DEFAULT_TTL_SECONDS));
  const session = await encryptSession({
    login: user.login,
    avatarUrl: user.avatar_url || "",
    token,
    expiresAt: Date.now() + ttl * 1000,
  }, env.SESSION_SECRET);

  const headers = new Headers({ Location: pagesTarget(env, "projects") });
  headers.append("Set-Cookie", sessionCookie(session, request, ttl));
  headers.append("Set-Cookie", clearCookie(STATE_COOKIE, request));
  return new Response(null, { status: 302, headers });
}

export async function handleLogout(request) {
  return jsonResponse({ ok: true }, 200, {
    "Set-Cookie": clearCookie(SESSION_COOKIE, request),
  });
}
