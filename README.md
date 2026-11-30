# Saif Git

Saif Git is a simple static website built with plain HTML, CSS, and JavaScript. It is ready to host on GitHub Pages without a framework, build step, or external dependency.

## Files

- `index.html` — page structure and content
- `style.css` — responsive styling and accessible focus states
- `script.js` — show/hide interaction for the project note
- `README.md` — project and deployment instructions
- `.gitignore` — common local files to exclude from Git
- `.nojekyll` — tells GitHub Pages to serve the files directly

## Local preview

Open `index.html` directly in a browser. The page and its JavaScript interaction work without a local server.

## GitHub Pages deployment

1. Create a public GitHub repository with the slug `saif-git`.
2. Push the `main` branch to that repository.
3. In the repository, open **Settings → Pages → Source: Deploy from a branch → Branch: main → Folder: / (root)**.
4. Save the setting and wait for GitHub Pages to finish deploying.

After deployment, the site will be available at:

```text
https://<your-username>.github.io/saif-git/
```

## Git commands

This project already has its first commit on the `main` branch. To reproduce the same setup in a fresh folder, run:

```bash
git init
git branch -M main
git add .
git commit -m "Initial Saif Git website"
```

Create the GitHub repository yourself, then connect it using the remote URL GitHub provides. The URL should look like:

```text
https://github.com/<your-username>/saif-git.git
```

Add the remote and push:

```bash
git remote add origin https://github.com/<your-username>/saif-git.git
git push -u origin main
```

After enabling GitHub Pages, open the URL shown in **Settings → Pages**, or use:

```text
https://<your-username>.github.io/saif-git/
```
