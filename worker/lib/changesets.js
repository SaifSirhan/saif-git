import {
  ApiError,
  jsonResponse,
  readJsonBody,
  validateBranchName,
  validateFilePath,
} from "./core.js";
import { byteLength, decodeBase64Text, encodeBase64Text, encodeRepoPath, githubFetch } from "./github.js";
import { MAX_INLINE_BYTES } from "./repository.js";
import { repositoryAccess, requireWriter } from "./policy.js";

const MAX_REQUEST_BYTES = 4_000_000;
const MAX_CHANGES = 50;
const OPERATIONS = new Set(["create", "update", "delete", "rename", "move"]);
const SHA_PATTERN = /^[0-9a-f]{7,40}$/iu;

function assertSafePath(path, label) {
  if (!validateFilePath(path)) {
    throw new ApiError(`${label} is not a valid repository path.`, 400);
  }
  if (path.split("/").includes(".git")) {
    throw new ApiError(`${label} cannot point inside the .git directory.`, 400);
  }
  return path;
}

export function validateChangeset(body) {
  const branch = String(body.branch || "").trim();
  const message = String(body.message || "").trim();
  const expectedHeadSha = String(body.expectedHeadSha || "").trim().toLowerCase();
  const changes = body.changes;

  if (!validateBranchName(branch)) {
    throw new ApiError("Select a valid branch.", 400);
  }
  if (!SHA_PATTERN.test(expectedHeadSha)) {
    throw new ApiError("The changeset is missing the branch version it was based on.", 400);
  }
  if (message.length === 0 || message.length > 200) {
    throw new ApiError("Commit messages must contain between 1 and 200 characters.", 400);
  }
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new ApiError("A changeset needs at least one change.", 400);
  }
  if (changes.length > MAX_CHANGES) {
    throw new ApiError(`A changeset is limited to ${MAX_CHANGES} files.`, 413);
  }

  const ops = [];
  const finalState = new Map();

  const claim = (path, state) => {
    const previous = finalState.get(path);
    if (previous) {
      throw new ApiError(`"${path}" is changed more than once in this changeset.`, 400);
    }
    finalState.set(path, state);
  };

  for (const raw of changes) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError("Every change must be a JSON object.", 400);
    }
    const operation = String(raw.operation || "").trim().toLowerCase();
    if (!OPERATIONS.has(operation)) {
      throw new ApiError(`"${operation || raw.operation}" is not a supported operation.`, 400);
    }

    if (operation === "rename" || operation === "move") {
      const from = assertSafePath(String(raw.from || "").trim(), "The source path");
      const to = assertSafePath(String(raw.to || "").trim(), "The destination path");
      if (from === to) {
        throw new ApiError(`"${from}" is renamed onto itself.`, 400);
      }
      claim(from, "delete");
      claim(to, "add");
      ops.push({ kind: "delete", path: from });
      ops.push({ kind: "add", path: to, content: typeof raw.content === "string" ? raw.content : null, from });
      continue;
    }

    const path = assertSafePath(String(raw.path || "").trim(), "The file path");
    if (operation === "delete") {
      claim(path, "delete");
      ops.push({ kind: "delete", path });
      continue;
    }

    const content = raw.content;
    if (typeof content !== "string") {
      throw new ApiError(`"${path}" needs text content.`, 400);
    }
    if (byteLength(content) > MAX_INLINE_BYTES) {
      throw new ApiError(`"${path}" is larger than 1 MB and must be edited on GitHub.`, 413);
    }
    claim(path, "add");
    ops.push({ kind: "add", path, content });
  }

  return { branch, message, expectedHeadSha, ops };
}

function nonFastForward(env, session, owner, name, branch) {
  return githubFetch(env, `/repos/${owner}/${name}/git/ref/heads/${encodeURIComponent(branch)}`, { token: session.token })
    .then((ref) => ref?.object?.sha || null)
    .catch(() => null)
    .then((currentHeadSha) => new ApiError("The branch changed while you were editing.", 409, "NON_FAST_FORWARD", { currentHeadSha }));
}

export async function handleChangeset(request, env, owner, name) {
  const session = await requireWriter(request, env);
  await repositoryAccess(env, session, owner, name, "push");

  const body = await readJsonBody(request, MAX_REQUEST_BYTES);
  const { branch, message, expectedHeadSha, ops } = validateChangeset(body);

  const ref = await githubFetch(env, `/repos/${owner}/${name}/git/ref/heads/${encodeURIComponent(branch)}`, { token: session.token });
  const headSha = ref?.object?.sha;
  if (!headSha) {
    throw new ApiError("GitHub did not return the branch commit.", 502);
  }
  if (headSha !== expectedHeadSha) {
    throw new ApiError("The branch changed while you were editing.", 409, "NON_FAST_FORWARD", { currentHeadSha: headSha });
  }

  const baseCommit = await githubFetch(env, `/repos/${owner}/${name}/git/commits/${headSha}`, { token: session.token });
  if (!baseCommit?.tree?.sha) {
    throw new ApiError("GitHub did not return the base tree.", 502);
  }

  const tree = [];
  for (const op of ops) {
    if (op.kind === "delete") {
      tree.push({ path: op.path, mode: "100644", type: "blob", sha: null });
      continue;
    }
    let content = op.content;
    if (content === null) {
      const source = await githubFetch(
        env,
        `/repos/${owner}/${name}/contents/${encodeRepoPath(op.from)}?ref=${encodeURIComponent(branch)}`,
        { token: session.token },
      );
      content = source?.type === "file" ? decodeBase64Text(source.content) : "";
    }
    const blob = await githubFetch(env, `/repos/${owner}/${name}/git/blobs`, {
      token: session.token,
      method: "POST",
      body: { content: encodeBase64Text(content), encoding: "base64" },
    });
    if (!blob?.sha) {
      throw new ApiError(`GitHub rejected the content for "${op.path}".`, 502);
    }
    tree.push({ path: op.path, mode: "100644", type: "blob", sha: blob.sha });
  }

  const newTree = await githubFetch(env, `/repos/${owner}/${name}/git/trees`, {
    token: session.token,
    method: "POST",
    body: { base_tree: baseCommit.tree.sha, tree },
  });
  if (!newTree?.sha) {
    throw new ApiError("GitHub did not create the tree for this changeset.", 502);
  }

  const commit = await githubFetch(env, `/repos/${owner}/${name}/git/commits`, {
    token: session.token,
    method: "POST",
    body: { message, tree: newTree.sha, parents: [expectedHeadSha] },
  });
  if (!commit?.sha) {
    throw new ApiError("GitHub did not create the commit.", 502);
  }

  try {
    await githubFetch(env, `/repos/${owner}/${name}/git/refs/heads/${encodeURIComponent(branch)}`, {
      token: session.token,
      method: "PATCH",
      body: { sha: commit.sha, force: false },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      throw await nonFastForward(env, session, owner, name, branch);
    }
    throw error;
  }

  return jsonResponse({ ok: true, commit: { sha: commit.sha, htmlUrl: commit.html_url || "" } }, 201);
}
