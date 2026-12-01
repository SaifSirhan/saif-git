import { handleCallback, handleLogin, handleLogout, handleSession, oauthConfigured } from "./auth.js";
import { handleChangeset } from "./changesets.js";
import { ApiError, jsonResponse, validateSlug } from "./core.js";
import { handleDashboard } from "./dashboard.js";
import {
  handleBranches,
  handleCommits,
  handleCreateBranch,
  handleFile,
  handleProjects,
  handleRepository,
  handleTree,
} from "./repository.js";
import { isAllowedOrigin } from "./policy.js";

const WRITE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function corsHeaders(request, env) {
  if (!isAllowedOrigin(request, env)) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": request.headers.get("origin").replace(/\/+$/u, ""),
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, x-saif-git-action",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request, env))) {
    headers.set(key, value);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function repositoryRoute(path) {
  const match = path.match(/^repositories\/([^/]+)\/([^/]+)(?:\/(.+))?$/u);
  if (!match) {
    return null;
  }
  const owner = decodeURIComponent(match[1]);
  const name = decodeURIComponent(match[2]);
  if (!validateSlug(owner) || !validateSlug(name)) {
    throw new ApiError("The repository owner and name are not valid.", 400);
  }
  return { owner, name, action: match[3] || "" };
}

const RETIRED_ROUTES = /^(branches|pulls)(\/|$)/u;

async function route(request, env, path, method) {
  if (RETIRED_ROUTES.test(path)) {
    throw new ApiError("Pull requests are handled on GitHub, and branch listing is per repository under /api/repositories/{owner}/{name}/branches.", 410);
  }
  if (path === "health" || path === "") {
    return jsonResponse({ ok: true, service: "saif-git-api", oauthConfigured: oauthConfigured(env) });
  }
  if (path === "session" && method === "GET") {
    return handleSession(request, env);
  }
  if (path === "auth/login" && method === "GET") {
    return handleLogin(request, env);
  }
  if (path === "auth/callback" && method === "GET") {
    return handleCallback(request, env);
  }
  if (path === "auth/logout" && method === "POST") {
    return handleLogout(request);
  }
  if (path === "projects" && method === "GET") {
    return handleProjects(request, env);
  }
  if (path === "dashboard" && method === "GET") {
    return handleDashboard(request, env);
  }

  const routeMatch = repositoryRoute(path);
  if (!routeMatch) {
    throw new ApiError("API route not found.", 404);
  }
  const { owner, name, action } = routeMatch;

  if (action === "" && method === "GET") {
    return handleRepository(request, env, owner, name);
  }
  if (action.startsWith("tree/") && method === "GET") {
    return handleTree(request, env, owner, name, action.slice("tree/".length));
  }
  if (action.startsWith("file/") && method === "GET") {
    return handleFile(request, env, owner, name, action.slice("file/".length));
  }
  if (action === "commits" && method === "GET") {
    return handleCommits(request, env, owner, name);
  }
  if (action === "branches" && method === "GET") {
    return handleBranches(request, env, owner, name);
  }
  if (action === "branches" && method === "POST") {
    return handleCreateBranch(request, env, owner, name);
  }
  if (action === "changesets" && method === "POST") {
    return handleChangeset(request, env, owner, name);
  }
  throw new ApiError("API route not found.", 404);
}

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  try {
    if (method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), request, env);
    }
    if (WRITE_METHODS.has(method) && !isAllowedOrigin(request, env)) {
      throw new ApiError("The request origin is not allowed.", 403, "ORIGIN_NOT_ALLOWED");
    }

    const path = url.pathname.replace(/^\/api\/?/u, "").replace(/\/+$/u, "");
    return withCors(await route(request, env, path, method), request, env);
  } catch (error) {
    if (error instanceof ApiError) {
      return withCors(
        jsonResponse({ error: error.message, errorCode: error.code || null, ...(error.detail || {}) }, error.status),
        request,
        env,
      );
    }
    console.error(error);
    return withCors(jsonResponse({ error: "The request could not be completed.", errorCode: "INTERNAL" }, 500), request, env);
  }
}
