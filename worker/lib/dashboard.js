import { ApiError, jsonResponse, parseList, validateSlug } from "./core.js";
import { decodeBase64Text, githubFetch } from "./github.js";
import { repositoryAccess, requireSession } from "./policy.js";

const MANIFEST_PATH = "data/manifest.json";
const MAX_SOURCES = 10;
const MAX_RECORDS_PER_KIND = 60;

function sources(env) {
  const configured = parseList(env.DASHBOARD_REPOS).slice(0, MAX_SOURCES);
  return configured.map((entry) => {
    const [owner, name] = entry.split("/");
    if (!validateSlug(owner) || !validateSlug(name)) {
      throw new ApiError(`DASHBOARD_REPOS contains an invalid entry: "${entry}".`, 500);
    }
    return { owner, name };
  });
}

async function readJsonFile(env, token, owner, name, branch, path) {
  const file = await githubFetch(env, `/repos/${owner}/${name}/contents/${path}?ref=${encodeURIComponent(branch)}`, { token });
  if (file?.type !== "file" || typeof file.content !== "string") {
    throw new ApiError(`"${path}" is not a readable file.`, 404);
  }
  return JSON.parse(decodeBase64Text(file.content));
}

function collect(manifest, key) {
  const value = manifest?.[key];
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").slice(0, MAX_RECORDS_PER_KIND) : [];
}

export async function handleDashboard(request, env) {
  const session = await requireSession(request, env);
  const wanted = sources(env);
  const sourcesOut = [];
  const companies = [];
  const tasks = [];
  const failures = [];

  for (const { owner, name } of wanted) {
    let repo;
    try {
      repo = await repositoryAccess(env, session, owner, name, "pull");
    } catch {
      failures.push({ owner, name, reason: "not accessible with this account" });
      continue;
    }

    sourcesOut.push({ owner, name, branch: repo.defaultBranch, manifest: MANIFEST_PATH });

    let manifest;
    try {
      manifest = await readJsonFile(env, session.token, owner, name, repo.defaultBranch, MANIFEST_PATH);
    } catch {
      failures.push({ owner, name, reason: `${MANIFEST_PATH} is missing or is not valid JSON` });
      continue;
    }

    const kinds = [["companies", companies, collect(manifest, "companies")], ["tasks", tasks, collect(manifest, "tasks")]];
    for (const [label, bucket, paths] of kinds) {
      for (const path of paths) {
        try {
          const record = await readJsonFile(env, session.token, owner, name, repo.defaultBranch, path);
          bucket.push({ source: { owner, name, path }, record });
        } catch {
          failures.push({ owner, name, reason: `${label} entry "${path}" could not be read` });
        }
      }
    }
  }

  return jsonResponse({ sources: sourcesOut, companies, tasks, failures });
}
