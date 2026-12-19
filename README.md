# BYTE Python Playground

A static Python practice editor for BYTE Learning Initiative.

## Features

- CodeMirror 6 editor with Python syntax highlighting and a dark theme.
- Pyodide 314.0.8 runs Python in a module Web Worker in the student's browser.
- Interactive `input()` using a terminal input field backed by `SharedArrayBuffer`.
- Captured stdout and stderr, Stop button, and a 10-second execution limit.
- Download source as `main.py`.
- Arabic RTL interface with an LTR code editor and terminal.

## Important limitations

This is a practice playground, not a trusted grading environment. Code runs on the student's device. Do not use it to award official grades or execute untrusted code on a server. Pyodide is not a full native CPython installation; packages requiring native operating-system features may not work.

The app requires cross-origin isolation for interactive stdin and interrupt support. The `_headers` file sets:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

## Local development

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite. The development server sends the isolation headers defined in `vite.config.js`.

## Production build

```bash
npm run build
npm run preview
```

Deploy to Cloudflare Pages with:

- Framework preset: `Vite`
- Build command: `npm run build`
- Build output directory: `dist`
- Root directory: the folder that contains `package.json`. Leave it blank if the project files are at the repository root; use `byte-python-playground` if the project remains in that subfolder.

Keep `package-lock.json` in the repository so Cloudflare can install the same dependency versions on each deployment. Vite copies `public/_headers` into `dist/_headers` during the build.

## Cloudflare Pages headers

The `_headers` file is already inside `public/`. Cloudflare Pages publishes it at the site root. The two COOP/COEP headers enable `SharedArrayBuffer`, which this playground uses for interactive standard input and Python interrupts.

## Embedding in Moodle:

After deployment, add a Moodle URL resource pointing to the Pages URL. Enable display in a new window for the most reliable editor space. The page itself is responsive and supports desktop and mobile browsers.

For step-by-step Cloudflare Pages deployment and Moodle linking, see `CLOUDFLARE_DEPLOY.md`.
