const CONFIG = Object.freeze({
  owner: "SaifSirhan",
  repo: "saif-git",
  title: "Saif Git",
  defaultBranch: "main",
  apiBase: "/api",
});

const state = {
  branch: CONFIG.defaultBranch,
  path: "",
  view: "code",
  repo: null,
  tree: [],
  treeByPath: new Map(),
  branches: [],
  commits: [],
  tags: [],
  pathCommits: new Map(),
  session: null,
  apiAvailable: false,
  oauthConfigured: false,
  workspaceLoaded: false,
  filePath: "",
  fileContent: "",
  openPulls: [],
  pendingMerge: null,
};

const els = {};
const VIEW_TITLES = {
  code: "Code · Saif Git",
  file: "File · Saif Git",
  commits: "Commits · Saif Git",
  branches: "Branches · Saif Git",
  workspace: "Workspace · Saif Git",
  workbench: "Collaborate · Saif Git",
};

function cacheElements() {
  [
    "search-button", "find-file-button", "search-dialog", "search-input", "search-results", "search-status", "search-close",
    "mobile-menu-button", "mobile-nav-dialog", "mobile-nav-close",
    "session-area", "nav-write-badge", "workbench-access", "auth-gate", "auth-status", "sign-in-workbench",
    "workbench-content", "sign-out-button", "sign-out-status", "session-login",
    "repo-branch-select", "repo-status", "repo-error", "latest-commit", "latest-commit-message", "latest-commit-author",
    "latest-commit-time", "latest-commit-sha", "copy-commit-button", "breadcrumb", "current-path-label",
    "copy-path-button", "repo-tree-body", "files-caption",
    "project-commit-count", "project-branch-count", "project-tag-count", "project-language", "project-size",
    "project-created", "clone-url", "copy-clone-button", "download-zip-link", "open-github-link", "readme-link",
    "new-file-link",
    "file-title", "file-breadcrumb", "file-meta", "file-github-link", "file-download-link", "copy-file-button",
    "file-status", "file-error", "file-content",
    "commits-status", "commits-list", "branches-status", "branches-list",
    "workspace-status", "workspace-notice", "workspace-error", "company-count", "task-count",
    "company-section-count", "task-section-count", "companies-body", "tasks-body", "companies-error", "tasks-error",
    "branch-form", "branch-source", "branch-name", "branch-status",
    "commit-form", "commit-branch", "commit-path", "commit-file-status", "load-file-button", "commit-content",
    "commit-message", "commit-status",
    "pr-form", "pr-head", "pr-base", "pr-title", "pr-body", "pr-status", "refresh-prs", "pr-list",
    "merge-dialog", "merge-title", "merge-meta", "merge-status", "merge-confirm",
    "toast-region", "sidebar-toggle", "app-shell",
  ].forEach((id) => {
    els[id.replaceAll("-", "_")] = document.getElementById(id);
  });
  els.appShell = document.querySelector(".app-shell");
  els.views = [...document.querySelectorAll(".view")];
  els.navLinks = [...document.querySelectorAll("[data-view]")];
}

function icon(name, className = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (className) svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

function setText(element, value) {
  if (element) element.textContent = value;
}

function setStatus(element, message, kind = "") {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("is-error", kind === "error");
  element.classList.toggle("is-success", kind === "success");
}

function showElement(element, visible = true) {
  if (element) element.hidden = !visible;
}

function initials(value) {
  const clean = String(value || "").trim();
  if (!clean) return "SG";
  return clean.split(/[\s_-]+/u).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

function setAvatar(container, avatarUrl, login) {
  if (!container) return;
  container.replaceChildren();
  if (avatarUrl) {
    const image = document.createElement("img");
    image.src = avatarUrl;
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    container.append(image);
  } else {
    container.textContent = initials(login);
  }
}

function toast(message, options = {}) {
  const element = document.createElement("div");
  element.className = `toast${options.error ? " is-error" : ""}`;
  element.textContent = message;
  els.toast_region.append(element);
  window.setTimeout(() => element.remove(), options.error ? 7000 : 4200);
}

function relativeTime(value) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "—";
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const ranges = [
    ["year", 60 * 60 * 24 * 365],
    ["month", 60 * 60 * 24 * 30],
    ["week", 60 * 60 * 24 * 7],
    ["day", 60 * 60 * 24],
    ["hour", 60 * 60],
    ["minute", 60],
    ["second", 1],
  ];
  for (const [unit, size] of ranges) {
    if (Math.abs(seconds) >= size || unit === "second") {
      return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(Math.round(seconds / size), unit);
    }
  }
  return "—";
}

function formatDate(value, options = { dateStyle: "medium" }) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function repoPath() {
  return `${CONFIG.owner}/${CONFIG.repo}`;
}

function encodeRepoPath(path) {
  return String(path).split("/").map(encodeURIComponent).join("/");
}

function rawUrl(path, branch = state.branch) {
  return `https://raw.githubusercontent.com/${repoPath()}/${encodeURIComponent(branch)}/${encodeRepoPath(path)}`;
}

function blobUrl(path, branch = state.branch) {
  return `https://github.com/${repoPath()}/blob/${encodeURIComponent(branch)}/${encodeRepoPath(path)}`;
}

function commitUrl(sha) {
  return `https://github.com/${repoPath()}/commit/${sha}`;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(options.timeout || 20_000),
  });
  if (!response.ok) {
    const error = new Error(`Request failed with HTTP ${response.status}.`);
    error.status = response.status;
    error.url = url;
    throw error;
  }
  return response.json();
}

async function githubRead(path) {
  return fetchJson(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
}

async function apiRequest(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = { Accept: "application/json" };
  if (method !== "GET") headers["X-Saif-Git-Action"] = "1";
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(`${CONFIG.apiBase}/${path}`, {
    method,
    headers,
    credentials: "same-origin",
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) {
      state.session = null;
      renderSession();
      renderWorkbench();
    }
    const error = new Error(data.error || `Request failed with HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function readableError(error) {
  if (error?.name === "TimeoutError") {
    return "The request timed out. Check your connection and try again.";
  }
  if (error?.status === 403) {
    return "GitHub denied the request. The public API may be rate-limited, or this account may lack permission.";
  }
  if (error?.status === 404) {
    return "The repository, branch, or file was not found.";
  }
  return error?.message || "The request could not be completed.";
}

async function copyText(text, successMessage) {
  try {
    await navigator.clipboard.writeText(text);
    toast(successMessage);
  } catch {
    toast("The clipboard is unavailable in this browser.", { error: true });
  }
}

async function loadSession() {
  try {
    const response = await fetch(`${CONFIG.apiBase}/session`, {
      credentials: "same-origin",
      signal: AbortSignal.timeout(8_000),
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error("API unavailable");
    const data = await response.json();
    state.apiAvailable = true;
    state.oauthConfigured = Boolean(data.oauthConfigured);
    state.session = data.authenticated ? { login: data.login, avatarUrl: data.avatarUrl } : null;
  } catch {
    state.apiAvailable = false;
    state.oauthConfigured = false;
    state.session = null;
  }
  renderSession();
  renderWorkbench();
}

function renderSession() {
  const area = els.session_area;
  area.replaceChildren();

  if (state.session) {
    const chip = document.createElement("a");
    chip.className = "user-chip";
    chip.href = "#workbench";
    chip.title = `Signed in as ${state.session.login}`;
    const avatar = document.createElement("span");
    avatar.className = "avatar avatar-tiny";
    setAvatar(avatar, state.session.avatarUrl, state.session.login);
    const name = document.createElement("span");
    name.className = "user-name";
    name.textContent = state.session.login;
    chip.append(avatar, name);
    area.append(chip);
    els.nav_write_badge.hidden = false;
    return;
  }

  els.nav_write_badge.hidden = true;

  if (state.apiAvailable && state.oauthConfigured) {
    const link = document.createElement("a");
    link.className = "sign-in-link";
    link.href = `${CONFIG.apiBase}/auth/login`;
    link.textContent = "Sign in with GitHub";
    area.append(link);
    return;
  }

  const status = document.createElement("span");
  status.className = "status-line";
  if (!state.apiAvailable) {
    status.textContent = "Read-only";
    status.title = "Secure writes require the Cloudflare deployment.";
  } else if (!state.oauthConfigured) {
    status.textContent = "Writes not configured";
    status.title = "Configure the GitHub OAuth secrets in Cloudflare.";
  } else {
    status.textContent = "Read-only";
  }
  area.append(status);
}

function renderWorkbench() {
  const authenticated = Boolean(state.session);
  els.auth_gate.hidden = authenticated;
  els.workbench_content.hidden = !authenticated;
  els.workbench_access.textContent = authenticated ? "Write access" : "Public read-only";
  els.workbench_access.classList.toggle("is-writer", authenticated);
  setText(els.session_login, authenticated ? state.session.login : "—");

  if (authenticated) {
    populateBranchSelectors();
    if (els.pr_list.children.length === 0) {
      loadPullRequests();
    }
    return;
  }

  if (!state.apiAvailable) {
    setStatus(els.auth_status, "The secure write API is not available on this host. Deploy the included Cloudflare Pages project to enable GitHub sign-in.");
    els.sign_in_workbench.hidden = true;
  } else if (!state.oauthConfigured) {
    setStatus(els.auth_status, "GitHub OAuth secrets are not configured yet. Add the client ID, client secret, session secret, and allowed logins in Cloudflare.");
    els.sign_in_workbench.hidden = true;
  } else {
    setStatus(els.auth_status, "Sign in to continue. Only approved repository collaborators can write.");
    els.sign_in_workbench.hidden = false;
    els.sign_in_workbench.href = `${CONFIG.apiBase}/auth/login`;
  }
}

async function loadRepository() {
  setStatus(els.repo_status, "Loading repository metadata…");
  showElement(els.repo_error, false);

  try {
    const savedBranch = new URLSearchParams(window.location.search).get("branch")
      || window.localStorage.getItem("saif-git-branch")
      || CONFIG.defaultBranch;

    const [repo, branches, tags] = await Promise.all([
      githubRead(`/repos/${repoPath()}`),
      githubRead(`/repos/${repoPath()}/branches?per_page=100`),
      githubRead(`/repos/${repoPath()}/tags?per_page=100`),
    ]);

    state.repo = repo;
    state.branches = branches;
    state.tags = tags;
    state.branch = branches.some((item) => item.name === savedBranch) ? savedBranch : repo.default_branch;

    await loadBranchData(state.branch);
    renderProjectInfo();
    renderBranches();
    populateBranchSelectors();
    updateRepositoryLinks();
    renderSession();
  } catch (error) {
    const message = readableError(error);
    setStatus(els.repo_status, "Repository data could not be loaded.");
    els.repo_error.textContent = message;
    showElement(els.repo_error, true);
    els.repo_tree_body.replaceChildren(emptyRow(3, message, true));
    throw error;
  }
}

async function refreshBranches() {
  state.branches = await githubRead(`/repos/${repoPath()}/branches?per_page=100`);
  renderBranches();
  populateBranchSelectors();
  renderProjectInfo();
}

async function loadBranchData(branch) {
  const tree = await githubRead(`/repos/${repoPath()}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  if (tree.truncated) {
    throw new Error("GitHub returned an incomplete file tree.");
  }
  const commits = await githubRead(`/repos/${repoPath()}/commits?sha=${encodeURIComponent(branch)}&per_page=30`);
  state.tree = tree.tree;
  state.treeByPath = new Map(tree.tree.map((item) => [item.path, item]));
  state.commits = commits;
  state.pathCommits.clear();
  state.branch = branch;
  window.localStorage.setItem("saif-git-branch", branch);
  syncBranchQuery();
  renderLatestCommit();
  renderCommits();
  renderTree();
  renderProjectInfo();
  updateRepositoryLinks();
}

function syncBranchQuery() {
  const url = new URL(window.location.href);
  url.searchParams.set("branch", state.branch);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function updateRepositoryLinks() {
  const clone = `https://github.com/${repoPath()}.git`;
  els.clone_url.textContent = clone;
  els.download_zip_link.href = `https://github.com/${repoPath()}/archive/refs/heads/${encodeURIComponent(state.branch)}.zip`;
  els.open_github_link.href = `https://github.com/${repoPath()}`;
  els.new_file_link.href = `https://github.com/${repoPath()}/new/${encodeURIComponent(state.branch)}`;
  els.readme_link.href = `#file/${encodeURIComponent("README.md")}`;
}

function renderProjectInfo() {
  if (!state.repo) return;
  setText(els.project_commit_count, state.commits.length >= 30 ? "30+" : String(state.commits.length));
  setText(els.project_branch_count, String(state.branches.length));
  setText(els.project_tag_count, String(state.tags.length));
  setText(els.project_language, state.repo.language || "—");
  setText(els.project_size, formatBytes((state.repo.size || 0) * 1024));
  setText(els.project_created, formatDate(state.repo.created_at));
  setText(els.repo_language, state.repo.language || "—");
  setText(els.repo_visibility, state.repo.visibility === "private" ? "Private repository" : "Public repository");
}

function renderLatestCommit() {
  const commit = state.commits[0];
  if (!commit) {
    showElement(els.latest_commit, false);
    return;
  }
  showElement(els.latest_commit, true);
  const avatar = els.latest_commit.querySelector("[data-avatar]");
  setAvatar(avatar, commit.author?.avatar_url, commit.author?.login || commit.commit.author.name);
  els.latest_commit_message.textContent = commit.commit.message.split("\n")[0];
  els.latest_commit_message.href = commitUrl(commit.sha);
  setText(els.latest_commit_author, commit.author?.login || commit.commit.author.name);
  setText(els.latest_commit_time, relativeTime(commit.commit.author.date));
  setText(els.latest_commit_sha, commit.sha.slice(0, 7));
}

function entriesForPath(path) {
  const prefix = path ? `${path}/` : "";
  const entries = new Map();
  for (const item of state.tree) {
    if (!item.path.startsWith(prefix)) continue;
    const remainder = item.path.slice(prefix.length);
    if (!remainder) continue;
    const segments = remainder.split("/");
    const name = segments[0];
    const entryPath = prefix + name;
    const isFolder = segments.length > 1 || item.type === "tree";
    if (!entries.has(entryPath)) {
      entries.set(entryPath, {
        name,
        path: entryPath,
        type: isFolder ? "tree" : "blob",
        size: isFolder ? 0 : item.size,
      });
    }
  }
  return [...entries.values()].sort((left, right) => {
    if (left.type !== right.type) return left.type === "tree" ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
}

function emptyRow(columnCount, message, isError = false) {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.colSpan = columnCount;
  cell.className = "empty-cell";
  if (isError) cell.setAttribute("role", "alert");
  cell.textContent = message;
  row.append(cell);
  return row;
}

function entryHash(entry) {
  return entry.type === "tree"
    ? `#tree/${encodeURIComponent(entry.path)}`
    : `#file/${encodeURIComponent(entry.path)}`;
}

function renderTree() {
  const entries = entriesForPath(state.path);
  const latest = state.commits[0];
  const rows = [];
  const rowRefs = new Map();

  if (state.path) {
    const parent = state.path.includes("/") ? state.path.slice(0, state.path.lastIndexOf("/")) : "";
    const row = document.createElement("tr");
    const nameCell = document.createElement("th");
    nameCell.scope = "row";
    const link = document.createElement("a");
    link.className = "entry-link is-folder";
    link.href = parent ? `#tree/${encodeURIComponent(parent)}` : "#code";
    link.append(icon("folder"));
    const label = document.createElement("span");
    label.textContent = "..";
    link.append(label);
    nameCell.append(link);
    const commitCell = document.createElement("td");
    commitCell.className = "entry-commit";
    commitCell.textContent = "Parent directory";
    const updateCell = document.createElement("td");
    updateCell.className = "entry-update";
    updateCell.textContent = "—";
    row.append(nameCell, commitCell, updateCell);
    rows.push(row);
  }

  for (const entry of entries) {
    const row = document.createElement("tr");
    const nameCell = document.createElement("th");
    nameCell.scope = "row";
    const link = document.createElement("a");
    link.className = `entry-link${entry.type === "tree" ? " is-folder" : ""}`;
    link.href = entryHash(entry);
    link.append(icon(entry.type === "tree" ? "folder" : "file"));
    const label = document.createElement("span");
    label.textContent = entry.name;
    link.append(label);
    const meta = document.createElement("span");
    meta.className = "entry-meta";
    meta.textContent = entry.type === "tree" ? "Folder" : formatBytes(entry.size);
    nameCell.append(link, meta);

    const commitCell = document.createElement("td");
    commitCell.className = "entry-commit";
    commitCell.textContent = latest ? latest.commit.message.split("\n")[0] : "—";
    const updateCell = document.createElement("td");
    updateCell.className = "entry-update";
    updateCell.textContent = latest ? relativeTime(latest.commit.author.date) : "—";

    row.append(nameCell, commitCell, updateCell);
    rows.push(row);
    rowRefs.set(entry.path, { commitCell, updateCell, meta });
  }

  if (rows.length === 0) {
    els.repo_tree_body.replaceChildren(emptyRow(3, "This folder is empty."));
  } else {
    els.repo_tree_body.replaceChildren(...rows);
  }

  const label = state.path || "Repository root";
  setText(els.current_path_label, label);
  const count = entries.length;
  setStatus(els.repo_status, `${count} ${count === 1 ? "item" : "items"} on ${state.branch}.`);
  renderBreadcrumb();
  loadPathCommits(entries, rowRefs, latest);
}

function renderBreadcrumb() {
  const fragment = document.createDocumentFragment();
  const ownerLink = document.createElement("a");
  ownerLink.href = `https://github.com/${CONFIG.owner}`;
  ownerLink.target = "_blank";
  ownerLink.rel = "noreferrer";
  ownerLink.textContent = CONFIG.owner;
  const divider = document.createElement("span");
  divider.setAttribute("aria-hidden", "true");
  divider.textContent = "/";
  const repoLink = document.createElement("a");
  repoLink.href = "#code";
  repoLink.textContent = CONFIG.repo;
  fragment.append(ownerLink, divider, repoLink);

  if (state.path) {
    let accumulated = "";
    for (const segment of state.path.split("/")) {
      accumulated = accumulated ? `${accumulated}/${segment}` : segment;
      const separator = document.createElement("span");
      separator.setAttribute("aria-hidden", "true");
      separator.textContent = "/";
      const link = document.createElement("a");
      link.href = `#tree/${encodeURIComponent(accumulated)}`;
      link.textContent = segment;
      fragment.append(separator, link);
    }
  }
  els.breadcrumb.replaceChildren(fragment);
}

async function getPathCommit(path) {
  const key = `${state.branch}:${path}`;
  if (state.pathCommits.has(key)) return state.pathCommits.get(key);
  try {
    const commits = await githubRead(`/repos/${repoPath()}/commits?sha=${encodeURIComponent(state.branch)}&path=${encodeURIComponent(path)}&per_page=1`);
    const value = commits[0] || null;
    state.pathCommits.set(key, value);
    return value;
  } catch {
    state.pathCommits.set(key, null);
    return null;
  }
}

async function loadPathCommits(entries, rowRefs, fallback) {
  const visible = entries.filter((entry) => rowRefs.has(entry.path)).slice(0, 16);
  await mapLimit(visible, 4, async (entry) => {
    const commit = await getPathCommit(entry.path);
    const refs = rowRefs.get(entry.path);
    if (!commit || !refs) return;
    refs.commitCell.textContent = commit.commit.message.split("\n")[0];
    refs.updateCell.textContent = relativeTime(commit.commit.author.date);
    if (entry.type === "blob") refs.meta.textContent = `${formatBytes(entry.size)} · ${relativeTime(commit.commit.author.date)}`;
  });
  if (visible.length > 0 && !fallback) {
    setStatus(els.repo_status, `${entries.length} items on ${state.branch}.`);
  }
}

async function mapLimit(items, limit, callback) {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await callback(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function renderCommits() {
  if (state.commits.length === 0) {
    els.commits_list.replaceChildren();
    setStatus(els.commits_status, "No commits were found on this branch.");
    return;
  }
  setStatus(els.commits_status, `${state.commits.length >= 30 ? "30+" : state.commits.length} recent commits on ${state.branch}.`);
  els.commits_list.replaceChildren(...state.commits.map((commit) => {
    const item = document.createElement("li");
    item.className = "commit-item";
    const avatar = document.createElement("span");
    avatar.className = "avatar avatar-small";
    setAvatar(avatar, commit.author?.avatar_url, commit.author?.login || commit.commit.author.name);
    const body = document.createElement("div");
    body.className = "commit-body";
    const title = document.createElement("p");
    title.className = "commit-title";
    title.textContent = commit.commit.message.split("\n")[0];
    const meta = document.createElement("p");
    meta.className = "commit-meta";
    const author = document.createElement("span");
    author.textContent = commit.author?.login || commit.commit.author.name;
    const dot = document.createElement("span");
    dot.setAttribute("aria-hidden", "true");
    dot.textContent = "·";
    const time = document.createElement("span");
    time.textContent = relativeTime(commit.commit.author.date);
    const sha = document.createElement("code");
    sha.className = "commit-sha";
    sha.textContent = commit.sha.slice(0, 7);
    meta.append(author, dot, time, sha);
    body.append(title, meta);
    const actions = document.createElement("div");
    actions.className = "commit-actions";
    const copy = document.createElement("button");
    copy.className = "btn btn-compact";
    copy.type = "button";
    copy.dataset.copySha = commit.sha;
    copy.append(icon("copy"), document.createTextNode("Copy SHA"));
    const link = document.createElement("a");
    link.className = "btn btn-compact";
    link.href = commitUrl(commit.sha);
    link.target = "_blank";
    link.rel = "noreferrer";
    link.append(icon("external"), document.createTextNode("View"));
    actions.append(copy, link);
    item.append(avatar, body, actions);
    return item;
  }));
}

function renderBranches() {
  if (state.branches.length === 0) {
    els.branches_list.replaceChildren();
    setStatus(els.branches_status, "No branches are available.");
    return;
  }
  setStatus(els.branches_status, `${state.branches.length} ${state.branches.length === 1 ? "branch" : "branches"}.`);
  els.branches_list.replaceChildren(...state.branches.map((branch) => {
    const item = document.createElement("li");
    item.className = "branch-item";
    const main = document.createElement("div");
    main.className = "branch-item-main";
    main.append(icon("branch"));
    const name = document.createElement("strong");
    name.textContent = branch.name;
    const sha = document.createElement("span");
    sha.textContent = branch.commit.sha.slice(0, 7);
    main.append(name, sha);
    const action = document.createElement("button");
    action.className = "btn btn-compact";
    action.type = "button";
    action.dataset.switchBranch = branch.name;
    action.textContent = branch.name === state.branch ? "Current" : "Switch";
    if (branch.name === state.branch) action.disabled = true;
    item.append(main, action);
    return item;
  }));
}

function populateBranchSelectors() {
  const selectors = [els.repo_branch_select, els.branch_source, els.commit_branch, els.pr_head, els.pr_base].filter(Boolean);
  for (const select of selectors) {
    const previous = select.value;
    select.replaceChildren();
    const choices = select === els.pr_head
      ? state.branches.filter((branch) => branch.name !== (state.repo?.default_branch || CONFIG.defaultBranch))
      : state.branches;
    if (choices.length === 0) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No branches available";
      select.append(option);
      continue;
    }
    for (const branch of choices) {
      const option = document.createElement("option");
      option.value = branch.name;
      option.textContent = branch.name;
      select.append(option);
    }
    if (choices.some((branch) => branch.name === previous)) {
      select.value = previous;
    } else {
      select.value = select === els.repo_branch_select || select === els.pr_base
        ? (state.repo?.default_branch || CONFIG.defaultBranch)
        : choices[0].name;
    }
  }
  if (els.repo_branch_select) els.repo_branch_select.value = state.branch;
  if (els.commit_branch) {
    const preferred = state.branches.find((branch) => branch.name === state.branch) ? state.branch : els.commit_branch.value;
    els.commit_branch.value = preferred;
  }
  if (els.branch_source) {
    els.branch_source.value = state.repo?.default_branch || CONFIG.defaultBranch;
  }
  if (els.pr_base) els.pr_base.value = state.repo?.default_branch || CONFIG.defaultBranch;
}

async function switchBranch(branch) {
  if (!branch || branch === state.branch) return;
  setStatus(els.repo_status, `Switching to ${branch}…`);
  try {
    await loadBranchData(branch);
    renderBranches();
    populateBranchSelectors();
    if (state.view === "file") {
      window.location.hash = `#file/${encodeURIComponent(state.filePath)}`;
    } else {
      window.location.hash = "#code";
    }
  } catch (error) {
    els.repo_error.textContent = readableError(error);
    showElement(els.repo_error, true);
    setStatus(els.repo_status, "The branch could not be loaded.");
  }
}

function showView(view) {
  state.view = view;
  for (const section of els.views) {
    section.hidden = section.id !== `view-${view}`;
  }
  const active = view === "file" ? "code" : view;
  for (const link of els.navLinks) {
    if (link.dataset.view === active) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  document.title = VIEW_TITLES[view] || "Saif Git";
  if (els.mobile_nav_dialog.open) els.mobile_nav_dialog.close();
}

function routeFromHash() {
  const raw = window.location.hash.replace(/^#/u, "");
  if (raw.startsWith("file/")) {
    return { view: "file", path: decodeURIComponent(raw.slice(5)) };
  }
  if (raw.startsWith("tree/")) {
    return { view: "code", path: decodeURIComponent(raw.slice(5)) };
  }
  if (["code", "commits", "branches", "workspace", "workbench"].includes(raw)) {
    return { view: raw, path: "" };
  }
  return { view: "code", path: "" };
}

function applyRoute() {
  const route = routeFromHash();
  state.path = route.path;
  showView(route.view);
  if (route.view === "code") {
    renderTree();
  } else if (route.view === "file") {
    openFile(route.path);
  } else if (route.view === "workspace") {
    loadWorkspace();
  } else if (route.view === "workbench") {
    renderWorkbench();
  }
}

async function openFile(path) {
  state.filePath = path;
  showView("file");
  const baseName = path.split("/").pop() || path;
  setText(els.file_title, baseName);
  setText(els.file_meta, `${state.branch} · ${path}`);
  els.file_github_link.href = blobUrl(path);
  els.file_download_link.href = rawUrl(path);
  els.file_error.hidden = true;
  setStatus(els.file_status, "Loading file…");
  els.file_content.replaceChildren(Object.assign(document.createElement("p"), {
    className: "empty-cell",
    textContent: "Loading file…",
  }));
  renderFileBreadcrumb(path);

  if (!state.treeByPath.has(path)) {
    els.file_error.textContent = "This file does not exist on the selected branch.";
    showElement(els.file_error, true);
    setStatus(els.file_status, "File unavailable.");
    return;
  }

  try {
    const response = await fetch(rawUrl(path), { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") || "";
    if (!/text|json|javascript|xml|svg|yaml|toml/u.test(contentType)) {
      throw new Error("This file type cannot be previewed as text.");
    }
    const text = await response.text();
    if (text.includes("\u0000")) {
      throw new Error("This file appears to be binary.");
    }
    state.fileContent = text;
    renderFileCode(text);
    setStatus(els.file_status, `${formatBytes(new TextEncoder().encode(text).byteLength)} · ${text.split("\n").length} lines`);
  } catch (error) {
    state.fileContent = "";
    els.file_content.replaceChildren(Object.assign(document.createElement("p"), {
      className: "empty-cell",
      textContent: "Preview unavailable.",
    }));
    els.file_error.textContent = readableError(error);
    showElement(els.file_error, true);
    setStatus(els.file_status, "The file could not be loaded.");
  }
}

function renderFileBreadcrumb(path) {
  const fragment = document.createDocumentFragment();
  const root = document.createElement("a");
  root.href = "#code";
  root.textContent = CONFIG.repo;
  fragment.append(root);
  let accumulated = "";
  path.split("/").forEach((segment, index, segments) => {
    accumulated = accumulated ? `${accumulated}/${segment}` : segment;
    const divider = document.createElement("span");
    divider.setAttribute("aria-hidden", "true");
    divider.textContent = "/";
    if (index === segments.length - 1) {
      const current = document.createElement("span");
      current.textContent = segment;
      fragment.append(divider, current);
    } else {
      const link = document.createElement("a");
      link.href = `#tree/${encodeURIComponent(accumulated)}`;
      link.textContent = segment;
      fragment.append(divider, link);
    }
  });
  els.file_breadcrumb.replaceChildren(fragment);
}

function renderFileCode(text) {
  const lines = text.split("\n");
  const limited = lines.slice(0, 5000);
  const fragment = document.createDocumentFragment();
  limited.forEach((line, index) => {
    const row = document.createElement("span");
    row.className = "code-line";
    const number = document.createElement("span");
    number.className = "line-number";
    number.setAttribute("aria-hidden", "true");
    number.textContent = String(index + 1);
    const code = document.createElement("code");
    code.textContent = line || " ";
    row.append(number, code);
    fragment.append(row);
  });
  if (lines.length > limited.length) {
    const note = document.createElement("p");
    note.className = "empty-cell";
    note.textContent = `Preview truncated at ${limited.length} lines. Use GitHub or Download for the complete file.`;
    fragment.append(note);
  }
  els.file_content.replaceChildren(fragment);
  els.file_content.scrollTop = 0;
}

async function loadWorkspace() {
  if (state.workspaceLoaded) return;
  state.workspaceLoaded = true;
  setStatus(els.workspace_status, "Loading workspace records…");
  els.workspace_error.hidden = true;
  els.workspace_notice.hidden = true;
  els.companies_error.hidden = true;
  els.tasks_error.hidden = true;

  let manifest = null;
  let remote = false;
  try {
    const response = await fetch(rawUrl("data/manifest.json"), { signal: AbortSignal.timeout(20_000) });
    if (response.ok) {
      manifest = await response.json();
      remote = true;
    }
  } catch {
    manifest = null;
  }

  if (!manifest) {
    try {
      manifest = await fetchJson("data/manifest.json");
      els.workspace_notice.textContent = "The GitHub repository does not contain data/manifest.json yet. Showing the records bundled with this deployment.";
      showElement(els.workspace_notice, true);
    } catch {
      manifest = { companies: [], tasks: [] };
    }
  }

  const readRecord = async (path) => {
    if (remote) {
      const response = await fetch(rawUrl(path), { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }
    return fetchJson(path);
  };

  const [companiesResult, tasksResult] = await Promise.allSettled([
    Promise.all((manifest.companies || []).map(readRecord)),
    Promise.all((manifest.tasks || []).map(readRecord)),
  ]);

  const companies = companiesResult.status === "fulfilled" ? companiesResult.value : [];
  const tasks = tasksResult.status === "fulfilled" ? tasksResult.value : [];

  if (companiesResult.status === "rejected") {
    els.companies_error.textContent = readableError(companiesResult.reason);
    showElement(els.companies_error, true);
    renderEmptyTable(els.companies_body, "Companies are unavailable.", 4);
  } else {
    renderCompanies(companies);
  }

  if (tasksResult.status === "rejected") {
    els.tasks_error.textContent = readableError(tasksResult.reason);
    showElement(els.tasks_error, true);
    renderEmptyTable(els.tasks_body, "Tasks are unavailable.", 5);
  } else {
    renderTasks(tasks);
  }

  setText(els.company_count, companiesResult.status === "fulfilled" ? String(companies.length) : "—");
  setText(els.task_count, tasksResult.status === "fulfilled" ? String(tasks.length) : "—");
  setText(els.company_section_count, companiesResult.status === "fulfilled" ? String(companies.length) : "—");
  setText(els.task_section_count, tasksResult.status === "fulfilled" ? String(tasks.length) : "—");
  setStatus(els.workspace_status, companiesResult.status === "fulfilled" && tasksResult.status === "fulfilled"
    ? `Loaded ${companies.length} companies and ${tasks.length} tasks.`
    : "Some workspace records could not be loaded.");
}

function renderEmptyTable(body, message, count) {
  body.replaceChildren(emptyRow(count, message));
}

function displayText(value) {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "—";
}

function createCell(value, className = "") {
  const cell = document.createElement("td");
  cell.textContent = displayText(value);
  if (className) cell.className = className;
  return cell;
}

function createRowHeader(value) {
  const heading = document.createElement("th");
  heading.scope = "row";
  heading.textContent = displayText(value);
  return heading;
}

function createStatusBadge(value) {
  const status = displayText(value);
  const tones = {
    Active: "tone-success",
    Done: "tone-success",
    "In Progress": "tone-progress",
    Lead: "tone-lead",
    Inactive: "tone-muted",
    Todo: "tone-muted",
  };
  const badge = document.createElement("span");
  badge.className = `status-badge ${tones[status] || "tone-muted"}`;
  badge.textContent = status;
  return badge;
}

function renderCompanies(records) {
  if (records.length === 0) {
    renderEmptyTable(els.companies_body, "No companies have been added yet.", 4);
    return;
  }
  records.sort((left, right) => String(left.name || "").localeCompare(String(right.name || "")));
  els.companies_body.replaceChildren(...records.map((record) => {
    const row = document.createElement("tr");
    const status = document.createElement("td");
    status.append(createStatusBadge(record.status));
    row.append(
      createRowHeader(record.name),
      createCell(record.industry),
      status,
      createCell(record.contact_email, "email-cell"),
    );
    return row;
  }));
}

function renderTasks(records) {
  if (records.length === 0) {
    renderEmptyTable(els.tasks_body, "No tasks have been added yet.", 5);
    return;
  }
  records.sort((left, right) => String(left.title || "").localeCompare(String(right.title || "")));
  els.tasks_body.replaceChildren(...records.map((record) => {
    const row = document.createElement("tr");
    const status = document.createElement("td");
    status.append(createStatusBadge(record.status));
    row.append(
      createRowHeader(record.title),
      createCell(record.description, "description-cell"),
      status,
      createCell(record.assignee),
      createCell(record.due_date ? formatDate(record.due_date, { dateStyle: "medium", timeStyle: "short" }) : "—"),
    );
    return row;
  }));
}

function setFormBusy(form, busy) {
  if (!form) return;
  for (const control of form.elements) {
    if ("disabled" in control) control.disabled = busy;
  }
}

async function createBranch(event) {
  event.preventDefault();
  const form = els.branch_form;
  const name = els.branch_name.value.trim();
  const from = els.branch_source.value;
  setFormBusy(form, true);
  setStatus(els.branch_status, "Creating branch…");
  try {
    const result = await apiRequest("branches", { method: "POST", body: { name, from } });
    setStatus(els.branch_status, `Created ${result.branch}.`, "success");
    toast(`Branch ${result.branch} created.`);
    els.branch_name.value = "";
    await refreshBranches();
    if (els.commit_branch) els.commit_branch.value = result.branch;
    if (els.pr_head && [...els.pr_head.options].some((option) => option.value === result.branch)) els.pr_head.value = result.branch;
  } catch (error) {
    setStatus(els.branch_status, readableError(error), "error");
  } finally {
    setFormBusy(form, false);
  }
}

async function loadEditableFile() {
  const path = els.commit_path.value.trim();
  const branch = els.commit_branch.value;
  if (!path) {
    setStatus(els.commit_file_status, "Enter a file path first.", "error");
    return;
  }
  setStatus(els.commit_file_status, "Loading file…");
  try {
    const response = await fetch(rawUrl(path, branch), { signal: AbortSignal.timeout(20_000) });
    if (response.ok) {
      els.commit_content.value = await response.text();
      setStatus(els.commit_file_status, `Loaded ${path} from ${branch}.`, "success");
    } else if (response.status === 404) {
      els.commit_content.value = "";
      setStatus(els.commit_file_status, "The file does not exist on this branch. Committing will create it.");
    } else {
      throw new Error(`HTTP ${response.status}`);
    }
  } catch (error) {
    setStatus(els.commit_file_status, readableError(error), "error");
  }
}

async function commitFile(event) {
  event.preventDefault();
  const form = els.commit_form;
  setFormBusy(form, true);
  setStatus(els.commit_status, "Committing file…");
  try {
    const result = await apiRequest("commit", {
      method: "POST",
      body: {
        branch: els.commit_branch.value,
        path: els.commit_path.value.trim(),
        content: els.commit_content.value,
        message: els.commit_message.value.trim(),
      },
    });
    const message = result.commit ? `Committed ${result.commit.slice(0, 7)}.` : "The file was committed.";
    setStatus(els.commit_status, message, "success");
    toast(message);
    els.commit_message.value = "";
    if (els.commit_branch.value === state.branch) {
      await loadBranchData(state.branch);
    }
    await refreshBranches();
  } catch (error) {
    setStatus(els.commit_status, readableError(error), "error");
  } finally {
    setFormBusy(form, false);
  }
}

async function createPullRequest(event) {
  event.preventDefault();
  const form = els.pr_form;
  setFormBusy(form, true);
  setStatus(els.pr_status, "Opening pull request…");
  try {
    const result = await apiRequest("pulls", {
      method: "POST",
      body: {
        title: els.pr_title.value.trim(),
        head: els.pr_head.value,
        base: els.pr_base.value,
        body: els.pr_body.value,
      },
    });
    els.pr_title.value = "";
    els.pr_body.value = "";
    await loadPullRequests();
    setStatus(els.pr_status, `Opened pull request #${result.pull.number}.`, "success");
    toast(`Pull request #${result.pull.number} opened.`);
  } catch (error) {
    setStatus(els.pr_status, readableError(error), "error");
  } finally {
    setFormBusy(form, false);
  }
}

async function loadPullRequests() {
  if (!state.session) return;
  setStatus(els.pr_status, "Loading open pull requests…");
  try {
    const data = await apiRequest("pulls?state=open");
    state.openPulls = data.pulls || [];
    renderPullRequests();
    setStatus(els.pr_status, `${state.openPulls.length} open pull ${state.openPulls.length === 1 ? "request" : "requests"}.`);
  } catch (error) {
    setStatus(els.pr_status, readableError(error), "error");
  }
}

function renderPullRequests() {
  if (state.openPulls.length === 0) {
    const item = document.createElement("li");
    item.className = "empty-cell";
    item.textContent = "No open pull requests.";
    els.pr_list.replaceChildren(item);
    return;
  }
  els.pr_list.replaceChildren(...state.openPulls.map((pull) => {
    const item = document.createElement("li");
    item.className = "pr-item";
    const main = document.createElement("div");
    main.className = "pr-main";
    const title = document.createElement("p");
    title.className = "pr-title";
    title.textContent = `#${pull.number} ${pull.title}`;
    const meta = document.createElement("p");
    meta.className = "pr-meta";
    meta.textContent = `${pull.author} · ${pull.head} → ${pull.base}${pull.mergeableState && pull.mergeableState !== "unknown" ? ` · ${pull.mergeableState}` : ""}`;
    main.append(title, meta);
    const actions = document.createElement("div");
    actions.className = "pr-actions";
    const link = document.createElement("a");
    link.className = "btn btn-compact";
    link.href = pull.htmlUrl;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.append(icon("external"), document.createTextNode("Review"));
    const merge = document.createElement("button");
    merge.className = "btn btn-compact btn-danger";
    merge.type = "button";
    merge.dataset.mergePull = String(pull.number);
    merge.append(icon("merge"), document.createTextNode("Merge"));
    actions.append(link, merge);
    item.append(main, actions);
    return item;
  }));
}

function openMergeDialog(number) {
  const pull = state.openPulls.find((item) => item.number === Number(number));
  if (!pull) return;
  state.pendingMerge = pull;
  setText(els.merge_title, `Merge pull request #${pull.number}?`);
  setText(els.merge_meta, `${pull.title} · ${pull.head} → ${pull.base}`);
  setStatus(els.merge_status, "");
  els.merge_dialog.showModal();
}

async function performMerge(pull) {
  if (!pull) return;
  state.pendingMerge = null;
  toast(`Merging pull request #${pull.number}…`);
  try {
    const result = await apiRequest(`pulls/${pull.number}/merge`, {
      method: "POST",
      body: { merge_method: "merge" },
    });
    if (result.merged) {
      toast(`Pull request #${pull.number} merged.`);
      await loadPullRequests();
      await refreshBranches();
      await loadBranchData(state.branch);
    } else {
      toast(result.message || `Pull request #${pull.number} was not merged.`, { error: true });
    }
  } catch (error) {
    toast(readableError(error), { error: true });
  }
}

async function signOut() {
  els.sign_out_button.disabled = true;
  setStatus(els.sign_out_status, "Signing out…");
  try {
    await apiRequest("auth/logout", { method: "POST" });
    state.session = null;
    state.openPulls = [];
    renderSession();
    renderWorkbench();
    setStatus(els.sign_out_status, "Signed out.", "success");
    toast("Signed out.");
  } catch (error) {
    setStatus(els.sign_out_status, readableError(error), "error");
  } finally {
    els.sign_out_button.disabled = false;
  }
}

function openSearch() {
  if (els.search_dialog.open) return;
  els.search_input.value = "";
  renderSearchResults("");
  els.search_dialog.showModal();
  requestAnimationFrame(() => {
    els.search_input.focus();
    els.search_input.select();
  });
}

function renderSearchResults(query) {
  const needle = query.trim().toLowerCase();
  const results = [];
  const views = [
    { label: "Code", hint: "View", icon: "code", hash: "#code" },
    { label: "Commits", hint: "View", icon: "commit", hash: "#commits" },
    { label: "Branches", hint: "View", icon: "branch", hash: "#branches" },
    { label: "Companies & tasks", hint: "View", icon: "database", hash: "#workspace" },
    { label: "Collaborate", hint: "View", icon: "pencil", hash: "#workbench" },
  ];
  for (const view of views) {
    if (!needle || view.label.toLowerCase().includes(needle)) results.push(view);
  }

  if (needle) {
    for (const item of state.tree.filter((entry) => entry.type === "blob" && entry.path.toLowerCase().includes(needle)).slice(0, 8)) {
      results.push({ label: item.path, hint: "File", icon: "file", hash: `#file/${encodeURIComponent(item.path)}` });
    }
    for (const commit of state.commits.filter((item) => `${item.commit.message} ${item.sha} ${item.author?.login || ""}`.toLowerCase().includes(needle)).slice(0, 5)) {
      results.push({ label: commit.commit.message.split("\n")[0], hint: commit.sha.slice(0, 7), icon: "commit", href: commitUrl(commit.sha) });
    }
    for (const branch of state.branches.filter((item) => item.name.toLowerCase().includes(needle)).slice(0, 5)) {
      results.push({ label: branch.name, hint: "Branch", icon: "branch", branch: branch.name });
    }
  }

  const unique = results.filter((result, index, all) => all.findIndex((item) => `${item.label}:${item.hint}` === `${result.label}:${result.hint}`) === index).slice(0, 14);
  els.search_results.replaceChildren(...unique.map((result, index) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "search-result";
    button.dataset.resultIndex = String(index);
    button.append(icon(result.icon));
    const label = document.createElement("span");
    label.textContent = result.label;
    const hint = document.createElement("small");
    hint.textContent = result.hint;
    button.append(label, hint);
    button.addEventListener("click", () => {
      els.search_dialog.close();
      if (result.href) {
        window.open(result.href, "_blank", "noopener,noreferrer");
      } else if (result.branch) {
        switchBranch(result.branch);
      } else if (result.hash) {
        window.location.hash = result.hash;
      }
    });
    item.append(button);
    return item;
  }));

  if (unique.length === 0) {
    setStatus(els.search_status, `No matches for “${query.trim()}”.`);
  } else {
    setStatus(els.search_status, `${unique.length} ${unique.length === 1 ? "result" : "results"}.`);
  }
}

function handleGlobalKeydown(event) {
  const target = event.target;
  const editing = target instanceof HTMLElement && (
    target.matches("input, textarea, select") || target.isContentEditable
  );
  if (event.key === "/" && !editing && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    openSearch();
  }
}

function bindEvents() {
  els.search_button.addEventListener("click", openSearch);
  els.find_file_button.addEventListener("click", openSearch);
  els.search_close.addEventListener("click", () => els.search_dialog.close());
  els.search_input.addEventListener("input", () => renderSearchResults(els.search_input.value));
  els.search_input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      els.search_results.querySelector("button")?.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      els.search_results.querySelector("button")?.click();
    }
  });
  els.search_results.addEventListener("keydown", (event) => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...els.search_results.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    if (buttons[next]) buttons[next].focus();
  });

  els.repo_branch_select.addEventListener("change", () => switchBranch(els.repo_branch_select.value));
  els.copy_clone_button.addEventListener("click", () => copyText(els.clone_url.textContent, "Clone URL copied."));
  els.copy_commit_button.addEventListener("click", () => {
    const sha = state.commits[0]?.sha;
    if (sha) copyText(sha, "Commit SHA copied.");
  });
  els.copy_path_button.addEventListener("click", () => {
    copyText(state.path || `${CONFIG.owner}/${CONFIG.repo}`, "Repository path copied.");
  });
  els.copy_file_button.addEventListener("click", () => {
    if (state.fileContent) copyText(state.fileContent, "File contents copied.");
  });

  els.commits_list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-copy-sha]");
    if (button) copyText(button.dataset.copySha, "Commit SHA copied.");
  });

  els.branches_list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-switch-branch]");
    if (button) switchBranch(button.dataset.switchBranch);
  });

  els.mobile_menu_button.addEventListener("click", () => {
    els.mobile_nav_dialog.showModal();
    els.mobile_menu_button.setAttribute("aria-expanded", "true");
  });
  els.mobile_nav_close.addEventListener("click", () => els.mobile_nav_dialog.close());
  els.mobile_nav_dialog.addEventListener("close", () => {
    els.mobile_menu_button.setAttribute("aria-expanded", "false");
  });

  els.sidebar_toggle.addEventListener("click", () => {
    const collapsed = els.appShell.classList.toggle("sidebar-collapsed");
    els.sidebar_toggle.setAttribute("aria-expanded", String(!collapsed));
    els.sidebar_toggle.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
    window.localStorage.setItem("saif-git-sidebar", collapsed ? "collapsed" : "expanded");
  });

  els.branch_form.addEventListener("submit", createBranch);
  els.load_file_button.addEventListener("click", loadEditableFile);
  els.commit_form.addEventListener("submit", commitFile);
  els.pr_form.addEventListener("submit", createPullRequest);
  els.refresh_prs.addEventListener("click", loadPullRequests);
  els.sign_out_button.addEventListener("click", signOut);

  els.pr_list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-merge-pull]");
    if (button) openMergeDialog(button.dataset.mergePull);
  });

  els.merge_dialog.addEventListener("close", () => {
    if (els.merge_dialog.returnValue === "merge" && state.pendingMerge) {
      const pull = state.pendingMerge;
      performMerge(pull);
    } else {
      state.pendingMerge = null;
    }
    els.merge_dialog.returnValue = "";
  });

  document.querySelector("[data-close-merge]")?.addEventListener("click", () => els.merge_dialog.close());

  document.addEventListener("keydown", handleGlobalKeydown);
  window.addEventListener("hashchange", applyRoute);

  const desktop = window.matchMedia("(min-width: 60rem)");
  desktop.addEventListener("change", (event) => {
    if (event.matches && els.mobile_nav_dialog.open) els.mobile_nav_dialog.close();
  });
}

function restoreSidebarState() {
  if (window.localStorage.getItem("saif-git-sidebar") === "collapsed") {
    els.appShell.classList.add("sidebar-collapsed");
    els.sidebar_toggle.setAttribute("aria-expanded", "false");
    els.sidebar_toggle.setAttribute("aria-label", "Expand sidebar");
  }
}

function handleAuthQuery() {
  const url = new URL(window.location.href);
  const auth = url.searchParams.get("auth");
  if (!auth) return;
  if (auth === "success") {
    toast("Signed in. Write controls are now available.");
  } else if (auth === "error") {
    toast("GitHub sign-in did not complete.", { error: true });
  }
  url.searchParams.delete("auth");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

async function bootstrap() {
  cacheElements();
  bindEvents();
  restoreSidebarState();
  handleAuthQuery();

  if (!window.location.hash) {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#code`);
  }

  showView("code");
  await loadSession();
  try {
    await loadRepository();
  } catch {
    // The repository error is rendered by loadRepository.
  }
  applyRoute();
}

bootstrap();
