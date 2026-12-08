import { ApiError, jsonResponse, readJsonBody, validateBranchName, validateFilePath } from "./core.js";
import {
  byteLength,
  commitSummary,
  decodeBase64Text,
  encodeRepoPath,
  githubFetch,
  githubGraphql,
  repoSummary,
} from "./github.js";
import { repositoryAccess, requireSession, requireWriter } from "./policy.js";

export const MAX_INLINE_BYTES = 1_000_000;
const MAX_BRANCH_BODY = 8_192;
const PAGE_SIZE = 100;
const CONTRIBUTED_QUERY = `
  query($query: String!, $first: Int!) {
    search(query: $query, type: REPOSITORY, first: $first) {
      nodes {
        ... on Repository {
          databaseId
          name
          owner { login }
          description
          isPrivate
          url
          pushedAt
          defaultBranchRef { name }
          viewerPermission
        }
      }
    }
  }
`;

const SCOPES = new Set(["personal", "contributed", "starred", "all"]);

// GitHub removed Repository.permissions from the GraphQL schema; viewerPermission
// is a single enum, so the REST-style flags are reconstructed from it here.
const PULL_ROLES = new Set(["READ", "TRIAGE", "MODERATE", "WRITE", "MAINTAIN", "ADMIN"]);
const PUSH_ROLES = new Set(["WRITE", "MAINTAIN", "ADMIN"]);

function permissionsFromViewerRole(role) {
  const value = typeof role === "string" ? role.toUpperCase() : "";
  return {
    pull: PULL_ROLES.has(value),
    push: PUSH_ROLES.has(value),
    admin: value === "ADMIN",
  };
}

function graphqlRepoSummary(node) {
  return {
    id: node.databaseId,
    owner: node.owner?.login || "",
    name: node.name || "",
    fullName: `${node.owner?.login || ""}/${node.name || ""}`,
    description: node.description || "",
    defaultBranch: node.defaultBranchRef?.name || "main",
    private: Boolean(node.isPrivate),
    updatedAt: node.pushedAt || "",
    permissions: permissionsFromViewerRole(node.viewerPermission),
    githubUrl: node.url || "",
  };
}

async function ownedRepositories(env, token) {
  return githubFetch(env, `/user/repos?affiliation=owner&per_page=${PAGE_SIZE}&sort=updated&direction=desc`, { token });
}

async function starredRepositories(env, token) {
  return githubFetch(env, `/user/starred?per_page=${PAGE_SIZE}`, { token });
}

async function contributedRepositories(env, token) {
  const data = await githubGraphql(env, CONTRIBUTED_QUERY, { query: "involves:@viewer archived:false", first: PAGE_SIZE }, token);
  return (data?.search?.nodes || []).filter((node) => node?.databaseId);
}

function sortRepositories(repositories) {
  return [...repositories].sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
}

export async function handleProjects(request, env) {
  const session = await requireSession(request, env);
  const scope = new URL(request.url).searchParams.get("scope") || "all";
  if (!SCOPES.has(scope)) {
    throw new ApiError("The project scope is not valid.", 400);
  }

  let repositories = [];
  if (scope === "personal") {
    repositories = (await ownedRepositories(env, session.token)).map(repoSummary);
  } else if (scope === "starred") {
    repositories = (await starredRepositories(env, session.token)).map(repoSummary);
  } else if (scope === "contributed") {
    repositories = (await contributedRepositories(env, session.token)).map(graphqlRepoSummary);
  } else {
    const [owned, starred, contributed] = await Promise.all([
      ownedRepositories(env, session.token),
      starredRepositories(env, session.token),
      contributedRepositories(env, session.token),
    ]);
    const merged = new Map();
    for (const repo of [...owned.map(repoSummary), ...starred.map(repoSummary), ...contributed.map(graphqlRepoSummary)]) {
      if (repo.id && !merged.has(repo.id)) {
        merged.set(repo.id, repo);
      }
    }
    repositories = [...merged.values()];
  }

  return jsonResponse({ scope, repositories: sortRepositories(repositories) });
}

function resolveBranch(rawBranch, repo) {
  if (!rawBranch || rawBranch === "default") {
    return repo.defaultBranch;
  }
  if (!validateBranchName(rawBranch)) {
    throw new ApiError("The branch name is not valid.", 400);
  }
  return rawBranch;
}

function cleanPath(rawPath) {
  const path = rawPath.replace(/^\/+|\/+$/gu, "");
  if (path === "") {
    return "";
  }
  if (!validateFilePath(path)) {
    throw new ApiError("The repository path is not valid.", 400);
  }
  return path;
}

export async function handleRepository(request, env, owner, name) {
  const session = await requireSession(request, env);
  const repo = await repositoryAccess(env, session, owner, name, "pull");
  return jsonResponse(repo);
}

export async function handleTree(request, env, owner, name, branchAndPath) {
  const session = await requireSession(request, env);
  const repo = await repositoryAccess(env, session, owner, name, "pull");
  const separator = branchAndPath.indexOf("/");
  const rawBranch = separator === -1 ? branchAndPath : branchAndPath.slice(0, separator);
  const path = cleanPath(separator === -1 ? "" : branchAndPath.slice(separator + 1));
  const branch = resolveBranch(rawBranch, repo);
  const suffix = path === "" ? "" : `/${encodeRepoPath(path)}`;
  const contents = await githubFetch(env, `/repos/${owner}/${name}/contents${suffix}?ref=${encodeURIComponent(branch)}`, { token: session.token });

  if (!Array.isArray(contents)) {
    throw new ApiError("The selected path is a file, not a folder.", 400);
  }

  return jsonResponse({
    branch,
    path,
    entries: contents
      .map((entry) => ({ name: entry.name, path: entry.path, type: entryType(entry.type), size: entry.size || 0 }))
      .sort((left, right) => (left.type === right.type ? left.name.localeCompare(right.name) : left.type === "tree" ? -1 : 1)),
  });
}

function entryType(type) {
  if (type === "dir") {
    return "tree";
  }
  if (type === "symlink" || type === "submodule") {
    return "link";
  }
  return "blob";
}

function contentType(path) {
  if (path.endsWith(".json")) {
    return "application/json";
  }
  if (path.endsWith(".md") || path.endsWith(".txt")) {
    return "text/plain";
  }
  return "application/octet-stream";
}

export async function handleFile(request, env, owner, name, branchAndPath) {
  const session = await requireSession(request, env);
  const repo = await repositoryAccess(env, session, owner, name, "pull");
  const separator = branchAndPath.indexOf("/");
  const rawBranch = separator === -1 ? branchAndPath : branchAndPath.slice(0, separator);
  const path = cleanPath(separator === -1 ? "" : branchAndPath.slice(separator + 1));
  if (path === "") {
    throw new ApiError("A file path is required.", 400);
  }
  const branch = resolveBranch(rawBranch, repo);
  const file = await githubFetch(env, `/repos/${owner}/${name}/contents/${encodeRepoPath(path)}?ref=${encodeURIComponent(branch)}`, { token: session.token });

  if (file?.type !== "file") {
    throw new ApiError("The selected path is not a file.", 400);
  }

  const payload = {
    branch,
    path: file.path,
    sha: file.sha,
    size: file.size,
    contentType: contentType(file.path),
    githubUrl: file.html_url || "",
    editable: false,
    truncated: false,
    content: null,
  };

  if (Number(file.size) > MAX_INLINE_BYTES || typeof file.content !== "string") {
    payload.truncated = true;
    return jsonResponse(payload);
  }

  const text = decodeBase64Text(file.content);
  if (byteLength(text) > MAX_INLINE_BYTES) {
    payload.truncated = true;
    return jsonResponse(payload);
  }

  payload.content = text;
  payload.editable = true;
  return jsonResponse(payload);
}

export async function handleCommits(request, env, owner, name) {
  const session = await requireSession(request, env);
  const repo = await repositoryAccess(env, session, owner, name, "pull");
  const url = new URL(request.url);
  const branch = resolveBranch(url.searchParams.get("branch"), repo);
  const commits = await githubFetch(env, `/repos/${owner}/${name}/commits?sha=${encodeURIComponent(branch)}&per_page=30`, { token: session.token });
  return jsonResponse({ branch, commits: (commits || []).map(commitSummary) });
}

export async function handleBranches(request, env, owner, name) {
  const session = await requireSession(request, env);
  const repo = await repositoryAccess(env, session, owner, name, "pull");
  const branches = await githubFetch(env, `/repos/${owner}/${name}/branches?per_page=${PAGE_SIZE}`, { token: session.token });
  const list = (branches || []).map((branch) => ({
    name: branch.name,
    sha: branch.commit?.sha || "",
    isDefault: branch.name === repo.defaultBranch,
  }));
  list.sort((left, right) => (left.isDefault === right.isDefault ? left.name.localeCompare(right.name) : left.isDefault ? -1 : 1));
  return jsonResponse({ defaultBranch: repo.defaultBranch, branches: list });
}

export async function handleCreateBranch(request, env, owner, name) {
  const session = await requireWriter(request, env);
  await repositoryAccess(env, session, owner, name, "push");

  const body = await readJsonBody(request, MAX_BRANCH_BODY);
  const branch = String(body.name || "").trim();
  const source = String(body.from || "").trim();
  if (!validateBranchName(branch)) {
    throw new ApiError("The new branch name is not valid.", 400);
  }
  if (!validateBranchName(source)) {
    throw new ApiError("Select a valid source branch.", 400);
  }

  const sourceRef = await githubFetch(env, `/repos/${owner}/${name}/git/ref/heads/${encodeURIComponent(source)}`, { token: session.token }).catch((error) => {
    if (error instanceof ApiError && (error.status === 404 || error.status === 422)) {
      throw new ApiError(`The source branch "${source}" does not exist.`, 404);
    }
    throw error;
  });
  const sha = sourceRef?.object?.sha;
  if (!sha) {
    throw new ApiError("GitHub did not return the source branch commit.", 502);
  }

  try {
    const created = await githubFetch(env, `/repos/${owner}/${name}/git/refs`, {
      token: session.token,
      method: "POST",
      body: { ref: `refs/heads/${branch}`, sha },
    });
    return jsonResponse({ ok: true, branch: { name: created?.ref?.replace("refs/heads/", "") || branch, sha: created?.object?.sha || sha } }, 201);
  } catch (error) {
    if (error instanceof ApiError && error.status === 422 && /already exists/iu.test(error.message)) {
      throw new ApiError(`A branch named "${branch}" already exists.`, 409);
    }
    throw error;
  }
}
