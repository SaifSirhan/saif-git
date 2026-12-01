const API_BASE = (() => {
  const meta = document.querySelector('meta[name="saif-git-api"]');
  return (meta?.content || "/api").replace(/\/+$/u, "");
})();

const RECENT_LIMIT = 6;
const KEYS = {
  recent: "saif-git-recent",
  changeset: "saif-git-changeset",
  branch: "saif-git-branch",
  sidebar: "saif-git-sidebar",
};

const state = {
  session: null,
  scope: "all",
  repositories: [],
  filter: "",
  repo: null,
  branch: "",
  branches: [],
  treePath: "",
  file: null,
  changeset: new Map(),
  changesetBaseSha: "",
  selectedChange: "",
  pendingNewFile: false,
};

class ApiClientError extends Error {
  constructor(message, status = 0, code = "") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const $ = (id) => document.getElementById(id);

function el(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) {
      continue;
    }
    if (key === "class") {
      node.className = value;
    } else if (key === "text") {
      node.textContent = String(value);
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2), value);
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of [].concat(children)) {
    if (child !== null && child !== undefined) {
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
  }
  return node;
}

function icon(name, extraClass) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (extraClass) {
    svg.setAttribute("class", extraClass);
  }
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

function withIcon(name, label, iconName = name) {
  return [icon(iconName), el("span", { text: label })];
}

function readStore(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: persistence is optional */
  }
}

function removeStore(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function toast(message, tone = "lead") {
  const node = el("p", { class: `toast tone-${tone}`, text: message });
  $("toast-region").append(node);
  setTimeout(() => node.remove(), 6000);
}

function setStatus(id, message) {
  const node = $(id);
  if (node) {
    node.textContent = message || "";
  }
}

function setError(id, error) {
  const node = $(id);
  if (!node) {
    return;
  }
  node.textContent = error ? (error instanceof Error ? error.message : String(error)) : "";
  node.hidden = !error;
}

async function api(path, options = {}) {
  const headers = { Accept: "application/json" };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["X-Saif-Git-Action"] = "1";
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: options.method || "GET",
      credentials: "include",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiClientError("The API could not be reached. Check that the Worker is running and reachable.", 0, "NETWORK");
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiClientError(data?.error || `The request failed with HTTP ${response.status}.`, response.status, data?.errorCode || "");
  }
  return data;
}

function repoKey(repo) {
  return `${repo.owner}/${repo.name}`;
}

function githubUrl(repo, suffix = "") {
  return `${repo.githubUrl || `https://github.com/${repoKey(repo)}`}${suffix}`;
}

function currentBranch() {
  return state.branch || state.repo?.defaultBranch || "main";
}

function commitsApiPath(repo) {
  return `/repositories/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/commits?branch=${encodeURIComponent(currentBranch())}`;
}

function fileApiPath(repo, kind, path, branch = currentBranch()) {
  return `/repositories/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/${kind}/${encodeURIComponent(branch)}${path ? `/${encodeURI(path)}` : ""}`;
}

const VIEWS = ["landing", "projects", "dashboard", "code", "file", "commits", "editor"];
const REPO_VIEWS = new Set(["code", "tree", "file", "commits", "editor"]);
const LEGACY_VIEWS = { workbench: "editor", workspace: "dashboard", branches: "code", search: "projects" };

function parseRoute() {
  const parts = window.location.hash.replace(/^#/u, "").split("/").filter(Boolean).map(decodeURIComponent);

  if (parts[0] === "repo" && parts[1] && parts[2]) {
    const repo = `${parts[1]}/${parts[2]}`;
    const view = parts[3] || "code";
    if (view === "tree" || view === "file") {
      return { repo, view, path: parts.slice(4).join("/") };
    }
    return { repo, view: REPO_VIEWS.has(view) ? view : "code", path: "" };
  }

  return { repo: "", view: LEGACY_VIEWS[parts[0]] || parts[0] || "landing", path: "" };
}

function showView(name) {
  const active = name === "tree" ? "code" : name;
  for (const view of VIEWS) {
    const node = $(`view-${view}`);
    if (node) {
      node.hidden = view !== active;
    }
  }
  for (const link of document.querySelectorAll(".sidebar [data-view]")) {
    if (link.dataset.view === active) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
}

function renderSessionArea() {
  const area = $("session-area");
  area.textContent = "";

  if (state.session?.authenticated) {
    const login = state.session.login || "?";
    area.append(
      el("span", { class: "user-chip" }, [
        el("span", { class: "avatar avatar-small", "aria-hidden": "true", text: login.slice(0, 2).toUpperCase() }),
        el("span", { class: "user-name", text: login }),
      ]),
      el("button", { class: "btn btn-compact", type: "button", onclick: signOut }, withIcon("logout", "Sign out")),
    );
    return;
  }

  area.append(el("a", { class: "btn btn-compact sign-in-link", href: `${API_BASE}/auth/login` }, withIcon("github", "Sign in with GitHub")));
}

async function signOut() {
  try {
    await api("/auth/logout", { method: "POST", body: {} });
  } catch (error) {
    toast(error.message, "muted");
  }
  state.session = { authenticated: false, oauthConfigured: state.session?.oauthConfigured };
  state.repositories = [];
  renderSessionArea();
  window.location.hash = "#landing";
  renderLanding();
  toast("Signed out of this workspace.", "lead");
}

function requireSignIn(error) {
  if (error.status !== 401) {
    return false;
  }
  state.session = { ...state.session, authenticated: false };
  renderSessionArea();
  setStatus("landing-status", `${error.message} Sign in again if your session expired.`);
  showView("landing");
  return true;
}

function renderLanding() {
  const status = $("landing-status");
  const button = $("landing-sign-in");

  if (!state.session?.oauthConfigured) {
    status.textContent = "GitHub sign-in is not configured on this Worker yet, so records cannot be loaded.";
    button.hidden = true;
    return;
  }

  button.hidden = Boolean(state.session?.authenticated);
  status.textContent = state.session?.authenticated
    ? "Signed in. Open the dashboard for records or pick a project."
    : "Sign in with an approved GitHub account to read records and stage commits.";
}

function rememberRecent(key) {
  const recent = (readStore(KEYS.recent) || []).filter((item) => item !== key);
  recent.unshift(key);
  writeStore(KEYS.recent, recent.slice(0, RECENT_LIMIT));
}

function relativeTime(value) {
  if (!value) {
    return "unknown";
  }
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) {
    return String(value);
  }
  const minutes = Math.round((Date.now() - then) / 60000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.round(hours / 24);
  return days < 31 ? `${days} d ago` : new Date(then).toLocaleDateString();
}

function formatBytes(size) {
  const bytes = Number(size) || 0;
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parentPath(path) {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

function renderRepositoryContext() {
  $("repository-context").textContent = state.repo ? repoKey(state.repo) : "";

  const links = $("github-links");
  links.textContent = "";
  if (!state.repo) {
    links.append(el("p", { class: "muted", text: "Choose a project to see GitHub links." }));
    return;
  }

  const targets = [
    ["Repository", githubUrl(state.repo), "github"],
    ["Branches", githubUrl(state.repo, "/branches"), "branch"],
    ["Issues", githubUrl(state.repo, "/issues"), "alert"],
    ["Pull requests", githubUrl(state.repo, "/pulls"), "commit"],
    ["Actions", githubUrl(state.repo, "/actions"), "settings"],
    ["Settings", githubUrl(state.repo, "/settings"), "settings"],
  ];
  for (const [label, href, iconName] of targets) {
    links.append(
      el("a", { class: "nav-item", href, target: "_blank", rel: "noreferrer" }, [
        icon(iconName),
        el("span", { text: label }),
        icon("external", "nav-external-icon"),
      ]),
    );
  }
}

async function loadRepositoryContext() {
  try {
    state.repo = await api(`/repositories/${encodeURIComponent(state.repo.owner)}/${encodeURIComponent(state.repo.name)}`);
    renderRepositoryContext();
    renderEditor();
    $("stage-new-file").hidden = !state.repo.permissions?.push;
    paintBranchControls();
    await loadBranches();
  } catch (error) {
    if (!requireSignIn(error)) {
      setError("repo-error", error);
    }
  }
}

function branchStorageKey(repo) {
  return repo ? `${KEYS.branch}:${repoKey(repo)}` : "";
}

function paintBranchControls() {
  const canWrite = Boolean(state.repo?.permissions?.push);
  $("new-branch").hidden = !canWrite;
  if (!canWrite) {
    $("new-branch-form").hidden = true;
  }
}

function paintBranchSelect() {
  const select = $("repo-branch");
  if (!select) {
    return;
  }
  const names = state.branches.map((branch) => branch.name);
  const active = currentBranch();
  if (!names.includes(active)) {
    names.unshift(active);
  }
  select.textContent = "";
  for (const name of names) {
    select.append(el("option", { value: name, text: name }));
  }
  select.value = active;
  const source = $("new-branch-source");
  if (source) {
    source.textContent = active;
  }
}

async function loadBranches() {
  const repo = state.repo;
  if (!repo) {
    return;
  }
  let resolved = repo.defaultBranch || "main";
  try {
    const data = await api(`/repositories/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/branches`);
    state.branches = data.branches || [];
    const wanted = state.branch || readStore(branchStorageKey(repo));
    resolved = state.branches.some((branch) => branch.name === wanted)
      ? wanted
      : data.defaultBranch || repo.defaultBranch || "main";
  } catch (error) {
    if (requireSignIn(error)) {
      return;
    }
    state.branches = [];
  }
  if (resolved !== state.branch) {
    state.branch = resolved;
    state.changesetBaseSha = "";
    restoreChangeset();
    renderEditor();
  }
  paintBranchSelect();
}

function setBranch(name) {
  if (!state.repo || !name || name === state.branch) {
    return;
  }
  state.branch = name;
  writeStore(branchStorageKey(state.repo), name);
  state.changesetBaseSha = "";
  restoreChangeset();
  paintBranchSelect();
  renderEditor();
  void render();
}

async function createBranch(name, from) {
  const repo = state.repo;
  setStatus("repo-status", `Creating branch ${name}…`);
  setError("repo-error", null);
  try {
    await api(`/repositories/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/branches`, {
      method: "POST",
      body: { name, from },
    });
    await loadBranches();
    setBranch(name);
    toast(`Created ${name} from ${from}.`, "success");
    return true;
  } catch (error) {
    if (!requireSignIn(error)) {
      setError("repo-error", error);
    }
    setStatus("repo-status", "");
    return false;
  }
}

async function renderProjects() {
  const grid = $("projects-grid");
  setStatus("projects-status", "Loading repositories…");
  setError("projects-error", null);

  try {
    const data = await api(`/projects?scope=${encodeURIComponent(state.scope)}`);
    state.repositories = data.repositories || [];
    setStatus("projects-status", `${state.repositories.length} repositories in the ${data.scope} scope.`);
    paintProjectCards();
  } catch (error) {
    grid.textContent = "";
    setStatus("projects-status", "");
    if (!requireSignIn(error)) {
      setError("projects-error", error);
    }
  }
}

function paintProjectCards() {
  const grid = $("projects-grid");
  const term = state.filter.trim().toLowerCase();
  const matches = state.repositories.filter((repo) => repoKey(repo).toLowerCase().includes(term));

  grid.textContent = "";
  if (!matches.length) {
    grid.append(el("p", { class: "empty-cell", text: term ? `No repository matches “${term}”.` : "No repositories in this scope." }));
    return;
  }

  if (!term) {
    const recent = (readStore(KEYS.recent) || []).filter((key) => key.includes("/"));
    if (recent.length) {
      const row = el("div", { class: "recent-row" }, [el("span", { class: "muted", text: "Recent" })]);
      for (const key of recent) {
        row.append(el("a", { class: "chip", href: `#repo/${key}/code`, text: key }));
      }
      grid.append(row);
    }
  }

  for (const repo of matches) {
    const key = repoKey(repo);
    grid.append(
      el("article", { class: "repo-card" }, [
        el("div", { class: "repo-card-head" }, [
          el("a", { class: "repo-card-title", href: `#repo/${key}/code`, text: repo.name }),
          el("span", { class: `status-badge ${repo.private ? "tone-muted" : "tone-lead"}`, text: repo.private ? "Private" : "Public" }),
        ]),
        el("p", { class: "repo-card-description", text: repo.description || "No description" }),
        el("p", { class: "repo-card-meta", text: `${key} · ${repo.defaultBranch} · updated ${relativeTime(repo.updatedAt)}` }),
        el("div", { class: "repo-card-actions" }, [
          el("a", { class: "btn btn-compact", href: `#repo/${key}/code` }, withIcon("code", "Code")),
          el("a", { class: "btn btn-compact", href: `#repo/${key}/commits` }, withIcon("commit", "Commits")),
          repo.permissions?.push ? el("a", { class: "btn btn-compact", href: `#repo/${key}/editor` }, withIcon("pencil", "Changes")) : null,
          el("a", { class: "btn btn-compact", href: githubUrl(repo), target: "_blank", rel: "noreferrer" }, withIcon("external", "GitHub")),
        ]),
      ]),
    );
  }
}

function paintBreadcrumb(containerId, repo, segments) {
  const node = $(containerId);
  node.textContent = "";
  node.append(el("a", { href: "#projects", text: "Projects" }));
  node.append(el("span", { class: "crumb-sep", "aria-hidden": "true", text: "/" }));
  node.append(el("a", { href: `#repo/${repoKey(repo)}/code`, text: repo.name }));
  for (const segment of segments) {
    node.append(el("span", { class: "crumb-sep", "aria-hidden": "true", text: "/" }));
    node.append(segment.href ? el("a", { href: segment.href, text: segment.label }) : el("span", { text: segment.label }));
  }
}

async function renderTree(path) {
  const repo = state.repo;
  const body = $("repo-tree-body");
  body.textContent = "";
  $("current-path-label").textContent = path ? `/${path}` : "/";
  paintBreadcrumb(
    "repo-crumb",
    repo,
    path
      ? path.split("/").map((label, index, list) => ({
          label,
          href: index === list.length - 1 ? "" : `#repo/${repoKey(repo)}/tree/${encodeURI(list.slice(0, index + 1).join("/"))}`,
        }))
      : [],
  );
  setStatus("repo-status", "Loading files…");
  setError("repo-error", null);

  try {
    const data = await api(fileApiPath(repo, "tree", path));
    $("repo-title").textContent = repo.name;
    $("repo-visibility").textContent = repo.private ? "Private repository" : "Public repository";
    $("repo-github-link").href = githubUrl(repo);
    setStatus("repo-status", `${data.entries.length} entries on ${data.branch} in /${data.path}`);

    if (path) {
      body.append(el("tr", {}, [el("td", { colspan: "3" }, [el("a", { class: "entry-link", href: `#repo/${repoKey(repo)}/tree/${encodeURI(parentPath(path))}`, text: ".." })])]));
    }
    for (const entry of data.entries) {
      const href = entry.type === "tree" ? `#repo/${repoKey(repo)}/tree/${encodeURI(entry.path)}` : `#repo/${repoKey(repo)}/file/${encodeURI(entry.path)}`;
      body.append(
        el("tr", {}, [
          el("td", {}, [el("a", { class: "entry-link", href }, [icon(entry.type === "tree" ? "folder" : "file"), el("span", { text: entry.name })])]),
          el("td", { text: { tree: "Folder", link: "Link", blob: "File" }[entry.type] }),
          el("td", { text: entry.type === "tree" ? "—" : formatBytes(entry.size) }),
        ]),
      );
    }
    if (!data.entries.length) {
      body.append(el("tr", {}, [el("td", { colspan: "3", class: "empty-cell", text: "This folder is empty." })]));
    }
  } catch (error) {
    setStatus("repo-status", "");
    body.append(el("tr", {}, [el("td", { colspan: "3", class: "empty-cell", text: "The file list could not be loaded." })]));
    if (!requireSignIn(error)) {
      setError("repo-error", error);
    }
  }
}

async function renderFile(path) {
  const repo = state.repo;
  const panel = $("file-content");
  panel.textContent = "";
  state.file = null;
  paintBreadcrumb("file-crumb", repo, [
    ...path.split("/").map((label, index, list) => ({
      label,
      href: index === list.length - 1 ? "" : `#repo/${repoKey(repo)}/tree/${encodeURI(list.slice(0, index + 1).join("/"))}`,
    })),
  ]);
  $("file-title").textContent = path.split("/").pop();
  $("file-meta").textContent = "";
  $("stage-this-file").hidden = true;
  setStatus("file-status", "Loading file…");
  setError("file-error", null);

  try {
    const data = await api(fileApiPath(repo, "file", path));
    state.file = data;
    $("file-meta").textContent = `${data.path} · ${formatBytes(data.size)} · ${data.branch}`;
    $("file-github-link").href = data.githubUrl || githubUrl(repo, `/blob/${data.branch}/${encodeURI(data.path)}`);
    $("stage-this-file").hidden = !data.editable;
    setStatus("file-status", data.truncated ? "This file is larger than 1 MB, so it is only editable on GitHub." : "");

    if (!data.editable) {
      panel.append(el("p", { class: "empty-cell", text: "Contents are too large to show in the browser. Open the file on GitHub." }));
      return;
    }
    panel.append(
      ...data.content.split("\n").map((line, index) =>
        el("div", { class: "code-line" }, [el("span", { class: "line-number", text: String(index + 1) }), el("span", { text: line })]),
      ),
    );
  } catch (error) {
    setStatus("file-status", "");
    panel.append(el("p", { class: "empty-cell", text: "The file could not be loaded." }));
    if (!requireSignIn(error)) {
      setError("file-error", error);
    }
  }
}

async function renderCommits() {
  const repo = state.repo;
  const list = $("commits-list");
  list.textContent = "";
  $("commits-github-link").href = githubUrl(repo, `/commits/${encodeURIComponent(currentBranch())}`);
  setStatus("commits-status", "Loading commits…");
  setError("commits-error", null);

  try {
    const data = await api(commitsApiPath(repo));
    setStatus("commits-status", `${data.commits.length} recent commits on ${data.branch}.`);
    for (const commit of data.commits) {
      list.append(
        el("li", { class: "commit-item" }, [
          el("div", { class: "commit-body" }, [
            el("a", { class: "commit-title", href: commit.htmlUrl || githubUrl(repo, `/commit/${commit.sha}`), target: "_blank", rel: "noreferrer", text: commit.message.split("\n")[0] }),
            el("p", { class: "commit-meta", text: `${commit.author} · ${relativeTime(commit.authoredAt)}` }),
          ]),
          el("code", { class: "commit-sha", text: (commit.sha || "").slice(0, 7) }),
        ]),
      );
    }
    if (!data.commits.length) {
      list.append(el("li", { class: "empty-cell", text: "GitHub returned no commits for this branch." }));
    }
  } catch (error) {
    setStatus("commits-status", "");
    if (!requireSignIn(error)) {
      setError("commits-error", error);
    }
  }
}

async function renderDashboard() {
  setStatus("dashboard-status", "Loading records…");
  setError("dashboard-error", null);
  $("dashboard-notice").hidden = true;

  try {
    const data = await api("/dashboard");
    const companies = data.companies || [];
    const tasks = data.tasks || [];
    const sources = data.sources || [];

    $("company-count").textContent = companies.length;
    $("task-count").textContent = tasks.length;
    $("source-count").textContent = sources.length;
    $("company-section-count").textContent = companies.length;
    $("task-section-count").textContent = tasks.length;
    setStatus("dashboard-status", sources.length ? `Collected from ${sources.map((source) => `${source.owner}/${source.name}@${source.branch || "the default branch"}`).join(", ")}. Branch edits appear here only after they are merged.` : "No dashboard sources are configured on this Worker.");

    if (data.failures?.length) {
      const notice = $("dashboard-notice");
      notice.append(el("strong", { text: `${data.failures.length} source problem(s). ` }));
      notice.append(data.failures.map((failure) => `${failure.owner}/${failure.name}: ${failure.reason}`).join(" "));
      notice.hidden = false;
    }

    const branchByRepo = new Map(sources.map((source) => [`${source.owner}/${source.name}`, source.branch || ""]));
    paintRecords("companies-body", companies, [["Name", "name"], ["Industry", "industry"], ["Status", "status"], ["Contact", "contact_email"]], branchByRepo);
    paintRecords("tasks-body", tasks, [["Title", "title"], ["Description", "description"], ["Status", "status"], ["Assignee", "assignee"], ["Due", "due_date"]], branchByRepo);
  } catch (error) {
    for (const id of ["company-count", "task-count", "source-count"]) {
      $(id).textContent = "—";
    }
    setStatus("dashboard-status", "");
    if (!requireSignIn(error)) {
      setError("dashboard-error", error);
    }
  }
}

function paintRecords(bodyId, records, columns, branchByRepo) {
  const body = $(bodyId);
  body.textContent = "";
  if (!records.length) {
    body.append(el("tr", {}, [el("td", { colspan: String(columns.length + 1), class: "empty-cell", text: "No records were returned." })]));
    return;
  }

  for (const item of records) {
    const cells = columns.map(([label, field]) => {
      const value = field === "due_date" ? formatDate(item.record?.[field]) : displayValue(item.record?.[field]);
      if (label === "Status") {
        return el("td", {}, [el("span", { class: "status-badge tone-lead", text: value })]);
      }
      return el("td", { text: value });
    });
    const branch = branchByRepo?.get(`${item.source.owner}/${item.source.name}`);
    cells.push(
      el("td", { class: "source-cell" }, [
        el("a", { class: "entry-link", href: `#repo/${item.source.owner}/${item.source.name}/file/${encodeURI(item.source.path)}`, text: shortName(item.source.path) }),
        el("span", { class: "source-branch", text: branch || "default branch" }),
        el("button", { class: "link-button", type: "button", onclick: () => stageRecord(item.source) }, withIcon("pencil", "Edit")),
      ]),
    );
    body.append(el("tr", {}, cells));
  }
}

function shortName(path) {
  return path.split("/").pop();
}

function displayValue(value) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function formatDate(value) {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString();
}

async function stageRecord(source) {
  try {
    const repo = await api(`/repositories/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.name)}`);
    const file = await api(fileApiPath(repo, "file", source.path, repo.defaultBranch || "main"));
    if (!file.editable) {
      toast("That record is larger than 1 MB and must be edited on GitHub.", "muted");
      return;
    }
    state.repo = repo;
    state.branch = repo.defaultBranch || "main";
    state.branches = [];
    restoreChangeset();
    stageExisting(file);
    renderRepositoryContext();
    void loadBranches();
    window.location.hash = `#repo/${repoKey(repo)}/editor`;
  } catch (error) {
    toast(error.message, "muted");
  }
}

function changeKey(change) {
  return change.to || change.path;
}

function changesetStorageKey() {
  return state.repo ? `${KEYS.changeset}:${repoKey(state.repo)}:${currentBranch()}` : "";
}

function persistChangeset() {
  const key = changesetStorageKey();
  if (!key) {
    return;
  }
  if (!state.changeset.size) {
    removeStore(key);
    return;
  }
  writeStore(key, { baseSha: state.changesetBaseSha, changes: [...state.changeset.values()] });
}

function restoreChangeset() {
  state.changeset = new Map();
  state.changesetBaseSha = "";
  state.selectedChange = "";
  const saved = readStore(changesetStorageKey());
  for (const change of saved?.changes || []) {
    if (change && changeKey(change)) {
      state.changeset.set(changeKey(change), change);
    }
  }
  state.changesetBaseSha = saved?.baseSha || "";
}

function ensureChangesetBase() {
  if (state.changesetBaseSha || !state.repo) {
    return Promise.resolve(state.changesetBaseSha);
  }
  return api(commitsApiPath(state.repo))
    .then((data) => {
      const head = data.commits?.[0]?.sha;
      if (!head) {
        throw new ApiClientError("The branch has no commits to base the changeset on.", 409);
      }
      state.changesetBaseSha = head;
      persistChangeset();
      return head;
    })
    .catch((error) => {
      if (!state.changeset.size) {
        throw error;
      }
      return "";
    });
}

function stageChange(change) {
  state.changeset.set(changeKey(change), change);
  state.selectedChange = changeKey(change);
  void ensureChangesetBase();
  persistChangeset();
  renderEditor();
}

function stageExisting(file) {
  const existing = state.changeset.get(file.path);
  if (existing) {
    state.selectedChange = file.path;
    renderEditor();
    toast(`${file.path} is already staged. Your edits continue on the staged version.`, "lead");
    return;
  }
  stageChange({ operation: "update", path: file.path, baseSha: file.sha, content: file.content, original: file.content });
  toast(`${file.path} staged for commit.`, "success");
}

function unstageChange(key) {
  state.changeset.delete(key);
  if (state.selectedChange === key) {
    state.selectedChange = "";
  }
  if (!state.changeset.size) {
    state.changesetBaseSha = "";
  }
  persistChangeset();
  renderEditor();
}

function startRename(key) {
  const change = state.changeset.get(key);
  if (!change) {
    return;
  }
  const from = change.from || change.path;
  const next = window.prompt("New repository path for this file", from);
  if (!next || next === from) {
    return;
  }
  const sameFolder = parentPath(from) === parentPath(next);
  state.changeset.delete(key);
  stageChange({ ...change, operation: sameFolder ? "rename" : "move", from, to: next, path: next });
  toast(`${from} staged as ${sameFolder ? "rename" : "move"} to ${next}.`, "lead");
}

function stageDelete(key) {
  const change = state.changeset.get(key);
  if (!change) {
    return;
  }
  const path = change.from || change.path;
  state.changeset.delete(key);
  stageChange({ operation: "delete", path, baseSha: change.baseSha || "", content: null });
  toast(`${path} staged for deletion.`, "muted");
}

function operationLabel(change) {
  return { create: "new", update: "edited", delete: "deleted", rename: "renamed", move: "moved" }[change.operation] || change.operation;
}

function renderEditor() {
  const list = $("changeset-list");
  const changes = [...state.changeset.values()];
  const badge = $("nav-change-count");

  $("changeset-count").textContent = changes.length;
  badge.textContent = changes.length;
  badge.hidden = changes.length === 0;
  $("changeset-empty").hidden = changes.length > 0;
  $("editor-target").textContent = state.repo
    ? `${repoKey(state.repo)} · ${currentBranch()}${state.repo.permissions?.push === false ? " · read-only" : ""}`
    : "No repository selected";

  if (!state.selectedChange || !state.changeset.has(state.selectedChange)) {
    state.selectedChange = changes.length ? changeKey(changes[0]) : "";
  }

  list.textContent = "";
  for (const change of changes) {
    const key = changeKey(change);
    const isDelete = change.operation === "delete";
    list.append(
      el("li", { class: `changeset-item${key === state.selectedChange ? " is-selected" : ""}` }, [
        el(
          "button",
          {
            class: "changeset-select",
            type: "button",
            disabled: isDelete,
            onclick: () => {
              state.selectedChange = key;
              renderEditor();
            },
          },
          [
            el("span", { class: `changeset-flag flag-${change.operation}`, text: operationLabel(change) }),
            el("span", { class: "changeset-path", text: change.from && change.to ? `${change.from} → ${change.to}` : change.path }),
          ],
        ),
        el("div", { class: "changeset-actions" }, [
          isDelete ? null : el("button", { class: "link-button", type: "button", onclick: () => startRename(key) }, el("span", { text: "Rename" })),
          isDelete ? null : el("button", { class: "link-button", type: "button", onclick: () => stageDelete(key) }, el("span", { text: "Delete" })),
          el("button", { class: "link-button", type: "button", onclick: () => unstageChange(key) }, withIcon("trash", "Remove")),
        ]),
      ]),
    );
  }

  const current = state.changeset.get(state.selectedChange);
  const textarea = $("editor-content");
  $("editor-path").textContent = current ? current.path : "Select a staged file";
  textarea.value = current && current.operation !== "delete" ? current.content : "";
  textarea.disabled = !current || current.operation === "delete";
  $("new-file-form").hidden = !state.pendingNewFile;
  $("editor-commit").disabled = !changes.length || !state.repo?.permissions?.push;
}

function buildPayload(message) {
  return {
    branch: currentBranch(),
    expectedHeadSha: state.changesetBaseSha,
    message,
    changes: [...state.changeset.values()].map((change) => {
      if (change.operation === "rename" || change.operation === "move") {
        return { operation: change.operation, from: change.from, to: change.to, content: change.content };
      }
      if (change.operation === "delete") {
        return { operation: "delete", path: change.path };
      }
      return { operation: change.operation, path: change.path, content: change.content };
    }),
  };
}

async function commitChangeset() {
  const message = $("editor-message").value.trim();
  if (!state.changeset.size) {
    toast("Nothing is staged to commit.", "muted");
    return;
  }
  if (!message) {
    setError("editor-error", new ApiClientError("Write a commit message before committing."));
    return;
  }
  if (!state.changesetBaseSha) {
    await ensureChangesetBase();
  }
  if (!state.changesetBaseSha) {
    setError("editor-error", new ApiClientError("The branch head could not be read. Refresh the repository and try again."));
    return;
  }

  setError("editor-error", null);
  $("editor-conflict").hidden = true;
  setStatus("editor-status", "Committing…");

  try {
    const result = await api(`/repositories/${encodeURIComponent(state.repo.owner)}/${encodeURIComponent(state.repo.name)}/changesets`, {
      method: "POST",
      body: buildPayload(message),
    });
    state.changeset = new Map();
    state.changesetBaseSha = "";
    state.selectedChange = "";
    persistChangeset();
    $("editor-message").value = "";
    setStatus("editor-status", `Committed ${result.commit.sha.slice(0, 7)} on ${currentBranch()}.`);
    toast(`Commit created on ${currentBranch()}.`, "success");
    if (result.commit.htmlUrl) {
      window.open(result.commit.htmlUrl, "_blank", "noopener");
    }
    renderEditor();
  } catch (error) {
    setStatus("editor-status", "");
    if (error.code === "NON_FAST_FORWARD" || error.status === 409) {
      $("conflict-github-link").href = githubUrl(state.repo, `/commits/${encodeURIComponent(currentBranch())}`);
      $("editor-conflict").hidden = false;
      toast("The branch moved while you were editing. Staged changes are kept.", "muted");
      return;
    }
    if (!requireSignIn(error)) {
      setError("editor-error", error);
    }
  }
}

async function rebaseAfterConflict() {
  try {
    const data = await api(commitsApiPath(state.repo));
    state.changesetBaseSha = data.commits?.[0]?.sha || "";
    persistChangeset();
    $("editor-conflict").hidden = true;
    toast(`Based the changeset on the newest ${data.branch} commit. Commit again when ready.`, "lead");
  } catch (error) {
    setError("editor-error", error);
  }
}

function wireEvents() {
  const shell = document.querySelector(".app-shell");
  const toggle = $("sidebar-toggle");
  if (readStore(KEYS.sidebar) === "collapsed") {
    shell.classList.add("sidebar-collapsed");
    toggle.setAttribute("aria-expanded", "false");
  }
  toggle.addEventListener("click", () => {
    const collapsed = shell.classList.toggle("sidebar-collapsed");
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
    writeStore(KEYS.sidebar, collapsed ? "collapsed" : "expanded");
  });

  const dialog = $("mobile-nav-dialog");
  $("mobile-menu-button").addEventListener("click", () => dialog.showModal());
  $("mobile-nav-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
  for (const link of dialog.querySelectorAll("a[href^='#']")) {
    link.addEventListener("click", () => dialog.close());
  }

  $("landing-sign-in").addEventListener("click", () => {
    window.location.href = `${API_BASE}/auth/login`;
  });

  for (const tab of document.querySelectorAll(".view-tabs .tab")) {
    tab.addEventListener("click", () => {
      for (const other of document.querySelectorAll(".view-tabs .tab")) {
        other.setAttribute("aria-selected", String(other === tab));
      }
      state.scope = tab.dataset.scope;
      renderProjects();
    });
  }

  $("projects-filter").addEventListener("input", (event) => {
    state.filter = event.target.value;
    paintProjectCards();
  });
  $("projects-refresh").addEventListener("click", renderProjects);
  $("dashboard-refresh").addEventListener("click", renderDashboard);

  $("copy-path-button").addEventListener("click", async () => {
    const path = state.treePath || "";
    try {
      await navigator.clipboard.writeText(path);
      toast("Path copied to the clipboard.", "success");
    } catch {
      toast("The clipboard is not available in this browser.", "muted");
    }
  });

  $("stage-new-file").addEventListener("click", () => {
    state.pendingNewFile = true;
    window.location.hash = `#repo/${repoKey(state.repo)}/editor`;
  });
  $("new-file-cancel").addEventListener("click", () => {
    state.pendingNewFile = false;
    $("new-file-form").hidden = true;
    $("new-file-path").value = "";
  });
  $("new-file-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const path = $("new-file-path").value.trim();
    if (!path) {
      return;
    }
    if (state.changeset.has(path)) {
      toast(`${path} is already staged.`, "muted");
      return;
    }
    state.pendingNewFile = false;
    $("new-file-path").value = "";
    stageChange({ operation: "create", path, baseSha: "", content: "{\n  \n}\n", original: "" });
    toast(`${path} staged as a new file on ${currentBranch()}.`, "success");
  });

  $("repo-branch").addEventListener("change", (event) => setBranch(event.target.value));
  $("new-branch").addEventListener("click", () => {
    const form = $("new-branch-form");
    form.hidden = !form.hidden;
    if (!form.hidden) {
      $("new-branch-source").textContent = currentBranch();
      $("new-branch-name").focus();
    }
  });
  $("new-branch-cancel").addEventListener("click", () => {
    $("new-branch-form").hidden = true;
    $("new-branch-name").value = "";
  });
  $("new-branch-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("new-branch-name").value.trim();
    const from = currentBranch();
    if (!name) {
      return;
    }
    if (state.branches.some((branch) => branch.name === name)) {
      toast(`A branch named ${name} already exists.`, "muted");
      return;
    }
    if (await createBranch(name, from)) {
      $("new-branch-form").hidden = true;
      $("new-branch-name").value = "";
    }
  });

  $("stage-this-file").addEventListener("click", () => {
    if (!state.file?.editable) {
      return;
    }
    stageExisting(state.file);
    window.location.hash = `#repo/${repoKey(state.repo)}/editor`;
  });

  $("editor-content").addEventListener("input", (event) => {
    const change = state.changeset.get(state.selectedChange);
    if (!change || change.operation === "delete") {
      return;
    }
    change.content = event.target.value;
    persistChangeset();
  });

  $("editor-commit").addEventListener("click", commitChangeset);
  $("editor-discard").addEventListener("click", () => {
    if (state.changeset.size && !window.confirm("Discard every staged change in this repository?")) {
      return;
    }
    state.changeset = new Map();
    state.changesetBaseSha = "";
    state.selectedChange = "";
    state.pendingNewFile = false;
    persistChangeset();
    renderEditor();
    toast("Staged changes discarded.", "muted");
  });
  $("conflict-reload").addEventListener("click", rebaseAfterConflict);
}

async function render() {
  const route = parseRoute();

  if (!REPO_VIEWS.has(route.view)) {
    const view = VIEWS.includes(route.view) ? route.view : "landing";
    showView(view);
    if (view === "landing") {
      renderLanding();
    } else if (view === "projects") {
      await renderProjects();
    } else {
      await renderDashboard();
    }
    return;
  }

  if (route.repo && (!state.repo || repoKey(state.repo) !== route.repo)) {
    const [owner, name] = route.repo.split("/");
    state.repo = { owner, name, defaultBranch: "main", githubUrl: `https://github.com/${owner}/${name}`, permissions: {} };
    state.branch = readStore(branchStorageKey(state.repo)) || "";
    state.branches = [];
    state.treePath = "";
    rememberRecent(route.repo);
    restoreChangeset();
    renderRepositoryContext();
    renderEditor();
    await loadRepositoryContext();
  }

  if (!state.repo) {
    window.location.hash = "#projects";
    return;
  }

  if (route.view === "code" || route.view === "tree") {
    showView("code");
    state.treePath = route.path;
    await renderTree(route.path);
    return;
  }

  if (route.view === "file") {
    showView("file");
    await renderFile(route.path);
    return;
  }

  if (route.view === "commits") {
    showView("commits");
    await renderCommits();
    return;
  }

  showView("editor");
  renderEditor();
  state.pendingNewFile = false;
}

async function boot() {
  wireEvents();

  try {
    state.session = await api("/session");
  } catch (error) {
    state.session = { authenticated: false, oauthConfigured: false };
    setStatus("landing-status", error.message);
  }

  renderSessionArea();
  renderRepositoryContext();

  if (!window.location.hash) {
    window.location.hash = state.session.authenticated ? "#dashboard" : "#landing";
  }

  await render();
}

window.addEventListener("hashchange", () => {
  render().catch((error) => setError("repo-error", error));
});

boot().catch((error) => toast(error.message, "muted"));
