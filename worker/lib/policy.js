import {
  ApiError,
  decryptSession,
  isAllowedLogin,
  isSessionValid,
  parseCookies,
  parseList,
} from "./core.js";
import { githubFetch, repoSummary } from "./github.js";

export const SESSION_COOKIE = "sg_session";
export const STATE_COOKIE = "sg_oauth_state";
const WRITE_HEADER = "x-saif-git-action";

export function configuredOrigins(env) {
  return parseList(env.PAGES_ORIGIN)
    .map((value) => value.replace(/\/+$/u, ""))
    .filter(Boolean);
}

export function requestOrigin(request) {
  const header = request.headers.get("origin");
  if (!header) {
    return "";
  }
  return header.replace(/\/+$/u, "");
}

export function isAllowedOrigin(request, env) {
  const origin = requestOrigin(request);
  return origin !== "" && configuredOrigins(env).includes(origin);
}

export async function readSession(request, env) {
  const cookies = parseCookies(request.headers.get("cookie"));
  if (!cookies[SESSION_COOKIE] || !env.SESSION_SECRET) {
    return null;
  }
  const session = await decryptSession(cookies[SESSION_COOKIE], env.SESSION_SECRET);
  if (!isSessionValid(session) || !isAllowedLogin(session.login, env.ALLOWED_LOGINS)) {
    return null;
  }
  return session;
}

export async function requireSession(request, env) {
  const session = await readSession(request, env);
  if (!session) {
    throw new ApiError("Sign in with GitHub to continue.", 401);
  }
  return session;
}

export async function requireWriter(request, env) {
  if (!isAllowedOrigin(request, env)) {
    throw new ApiError("The request origin is not allowed.", 403, "ORIGIN_NOT_ALLOWED");
  }
  if (request.headers.get(WRITE_HEADER) !== "1") {
    throw new ApiError("The write request is missing its security header.", 403);
  }
  return requireSession(request, env);
}

export async function repositoryAccess(env, session, owner, name, level) {
  const repo = await githubFetch(env, `/repos/${owner}/${name}`, { token: session.token }).catch((error) => {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
      throw new ApiError(`GitHub does not allow this account to access ${owner}/${name}.`, 404);
    }
    throw error;
  });
  const summary = repoSummary(repo);
  if (level === "push" ? !summary.permissions.push : !summary.permissions.pull) {
    throw new ApiError(`This account cannot ${level === "push" ? "write to" : "read"} ${owner}/${name}.`, 403);
  }
  return summary;
}
