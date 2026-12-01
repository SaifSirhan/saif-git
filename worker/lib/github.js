import { ApiError } from "./core.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function headers(token) {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "saif-git-workspace",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function githubFetch(env, path, options = {}) {
  const request = {
    method: options.method || "GET",
    headers: headers(options.token),
  };
  if (options.body !== undefined) {
    request.headers["Content-Type"] = "application/json";
    request.body = JSON.stringify(options.body);
  }

  const response = await fetch(`https://api.github.com${path}`, request);
  const raw = response.status === 204 ? null : await response.text();
  let data = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    throw gitHubError(response.status, data);
  }
  return data;
}

export async function githubGraphql(env, query, variables, token) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...headers(token), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw gitHubError(response.status, data);
  }
  if (data?.errors?.length) {
    throw new ApiError(data.errors[0]?.message || "GitHub rejected the GraphQL query.", 502);
  }
  return data?.data ?? null;
}

function gitHubError(status, data) {
  const detail = data?.errors?.map((item) => item.message).filter(Boolean).join(" ");
  const message = detail || data?.message || `GitHub request failed with HTTP ${status}.`;
  return new ApiError(message, status, data?.code || null);
}

export function encodeRepoPath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function decodeBase64Text(value) {
  const compact = String(value || "").replace(/\s+/g, "");
  if (compact === "") {
    return "";
  }
  const binary = atob(compact);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return textDecoder.decode(bytes);
}

export function encodeBase64Text(text) {
  const bytes = textEncoder.encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function byteLength(text) {
  return textEncoder.encode(text).byteLength;
}

export function repoSummary(repo) {
  return {
    id: repo.id,
    owner: repo.owner?.login || "",
    name: repo.name || "",
    fullName: repo.full_name || "",
    description: repo.description || "",
    defaultBranch: repo.default_branch || "main",
    private: Boolean(repo.private),
    updatedAt: repo.updated_at || "",
    permissions: {
      pull: Boolean(repo.permissions?.pull),
      push: Boolean(repo.permissions?.push),
      admin: Boolean(repo.permissions?.admin),
    },
    githubUrl: repo.html_url || "",
  };
}

export function commitSummary(commit) {
  return {
    sha: commit.sha,
    message: commit.commit?.message || "",
    author: commit.author?.login || commit.commit?.author?.name || "unknown",
    authoredAt: commit.commit?.author?.date || "",
    htmlUrl: commit.html_url || "",
  };
}
