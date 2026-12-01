# Saif Git

Saif Git is a repository workspace for `SaifSirhan/saif-git`. It provides a public GitHub repository view and a signed-in collaboration area for creating branches, committing files, opening pull requests, and merging them.

The site is plain HTML, CSS, and JavaScript. A small Cloudflare Worker serves the static files and handles GitHub OAuth and write operations.

## Access model

- **Public reading:** anyone with the site URL can browse the public repository, files, commits, branches, and bundled JSON workspace.
- **Secure writes:** branch, commit, pull-request, and merge actions require GitHub sign-in.
- **No shared password:** each person signs in with their own GitHub account.
- **Two approvals:** the GitHub login must be in `ALLOWED_LOGINS`, and that GitHub account must have write access to the repository.
- **Not private content:** because the GitHub repository is public, a website password would not hide it. The controls protect changes, not reading.

## Architecture

```text
Browser ──public read──> GitHub REST API / raw.githubusercontent.com
   │
   └──same-origin /api──> Cloudflare Worker
                              ├── GitHub OAuth
                              ├── encrypted HttpOnly session
                              └── GitHub write API
```

The Worker stores the GitHub access token inside an encrypted, `HttpOnly`, `Secure`, `SameSite=Lax` cookie. The token is never returned to page JavaScript.

## Files

```text
saif-git/
├── admin/
│   ├── config.yml
│   └── index.html
├── data/
│   ├── companies/
│   ├── tasks/
│   └── manifest.json
├── worker/
│   ├── index.js
│   └── lib/
│       ├── api.js
│       └── core.js
├── tests/
│   ├── api.test.js
│   └── core.test.js
├── index.html
├── style.css
├── script.js
├── wrangler.jsonc
├── package.json
├── .dev.vars.example
├── .assetsignore
├── README.md
├── .gitignore
└── .nojekyll
```

## Local preview

Run the Worker locally:

```powershell
cd C:\Users\USER\Downloads\saif-git
Copy-Item .dev.vars.example .dev.vars
npm run dev
```

Open `http://127.0.0.1:8787/`.

The repository view still reads the public GitHub API. The Companies and Tasks view uses the bundled sample records while the GitHub repository does not yet contain `data/manifest.json`.

Run the tests:

```powershell
npm test
```

The tests cover session encryption and tampering, login allowlisting, branch and file-path validation, OAuth failure behavior, anti-CSRF checks, branch creation, and pull-request merging.

## Cloudflare setup

You need a Cloudflare account, Wrangler authentication, a GitHub OAuth App, and four Worker secrets.

### 1. Sign in to Cloudflare

```powershell
npx wrangler login
```

### 2. Deploy once to obtain the Worker URL

```powershell
cd C:\Users\USER\Downloads\saif-git
npm run deploy
```

Wrangler prints a URL similar to:

```text
https://saif-git.<your-subdomain>.workers.dev
```

The public repository view works immediately. Sign-in remains disabled until the OAuth secrets are configured.

### 3. Create a GitHub OAuth App

Open GitHub **Settings → Developer settings → OAuth Apps → New OAuth App** and set:

- **Application name:** `Saif Git Workspace`
- **Homepage URL:** the Worker URL, for example `https://saif-git.<your-subdomain>.workers.dev/`
- **Authorization callback URL:** the same URL followed by `/api/auth/callback`

Copy the **Client ID** and generate a **Client secret**.

### 4. Add the Worker secrets

Run each command and paste the value when Wrangler prompts. Do not put secrets in `wrangler.jsonc`, `script.js`, or Git.

```powershell
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ALLOWED_LOGINS
```

`ALLOWED_LOGINS` is a comma-separated list of GitHub usernames, for example:

```text
SaifSirhan,your-partner-github-login
```

Generate `SESSION_SECRET` with at least 32 random characters. On Windows PowerShell:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes)
```

If the OAuth callback is not exactly the URL derived from the request, also set:

```powershell
npx wrangler secret put OAUTH_REDIRECT_URI
```

The value must be the exact callback URL registered in GitHub, for example:

```text
https://saif-git.<your-subdomain>.workers.dev/api/auth/callback
```

### 5. Redeploy and test

```powershell
npm run deploy
```

Open the Worker URL, choose **Sign in with GitHub**, and complete authorization. A successful sign-in redirects to the Collaborate view with a **Write access** badge.

### 6. Add your business partner

1. Add the partner as a repository collaborator with **Write** permission:
   `https://github.com/SaifSirhan/saif-git/settings/access`
2. Add their GitHub username to `ALLOWED_LOGINS` by running `npx wrangler secret put ALLOWED_LOGINS` again.
3. Have them sign in with their own GitHub account.

Both checks must pass: the username must be allowlisted, and GitHub must report repository push permission.

## Collaboration workflow

After signing in:

1. **Create a branch** from `main` or another branch.
2. **Commit a file** to that branch. Existing files are loaded before editing; a new path creates a new file.
3. **Open a pull request** from the collaboration branch to the base branch.
4. **Merge the pull request** through the confirmation dialog.

All write actions go through the Worker and are recorded under the signed-in GitHub account's permissions.

## Public read-only fallback

GitHub Pages can still serve the static interface, but `/api` does not exist there. In that case:

- Repository browsing remains available.
- The Collaborate view explains that secure writes require the Cloudflare deployment.
- No sign-in or write buttons are active.

## Repository data

The public repository view always reads `SaifSirhan/saif-git` from GitHub. Deploying this folder to Cloudflare does not copy these UI files into the GitHub repository.

The Companies and Tasks view reads `data/manifest.json` from the selected GitHub branch. If the repository does not contain it yet, the site falls back to the manifest bundled with the deployment and shows a notice.

Decap CMS remains under `admin/`. Its production authentication is still a separate setup from the Worker collaboration area.

## GitHub API limit

The public repository view uses GitHub's unauthenticated REST API, which allows about 60 requests per hour per IP address. The site shows a clear error if the limit is reached. This is separate from signed-in write permissions.

## Security notes

- OAuth state is checked against an `HttpOnly` state cookie.
- Session cookies are encrypted with AES-GCM and signed by authenticated encryption.
- The GitHub token never reaches `script.js`.
- Write requests require a same-origin check and the `X-Saif-Git-Action: 1` header in addition to the session cookie.
- Branch names and file paths are validated before reaching GitHub.
- File commits are limited to 1 MB.
- No GitHub client secret or access token belongs in the static files.

If the repository content itself must be private, this architecture is not sufficient. That requires a private repository and fully authenticated hosting of the content.

## Troubleshooting

- **Sign-in says OAuth is not configured:** set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`, and `ALLOWED_LOGINS`.
- **Sign-in returns 403:** check the GitHub callback URL, the allowlist, and repository write permission.
- **Merge is rejected:** GitHub branch protection or mergeability rules may block it. Review the pull request on GitHub.
- **Public repository shows a rate-limit error:** wait for the GitHub anonymous API limit to reset.
- **Changes do not appear:** confirm the commit or merge reached the branch and refresh the repository view.

## References

- [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
- [Cloudflare Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [GitHub OAuth Apps](https://docs.github.com/en/apps/oauth-apps)
- [GitHub REST API](https://docs.github.com/en/rest)
- [Decap CMS Git Gateway](https://decapcms.org/docs/git-gateway-backend/)
