# Mermaid Local Editor

Standalone local editor for Mermaid diagrams.
Runs entirely from `dist/` with no external dependencies.

---

## Usage

```sh
pnpm build:mermaid:full
```

---

## Build Pipeline

The `build:mermaid:full` command performs the following steps:

1. **Clean**

   Removes the existing build output:

   ```sh
   pnpm clean
   ```

2. **Build Mermaid**

   Compiles Mermaid using the repository build pipeline:

   ```sh
   pnpm build:mermaid
   ```

3. **Copy Editor**

   Copies the local editor sources into the distribution directory:

   ```sh
   pnpm copy:editor
   ```

4. **Bundle Dependencies**

   Copies required runtime dependencies into the editor bundle:

   ```sh
   pnpm build:editor-sentry
   pnpm copy:mermaid
   pnpm copy:dompurify
   ```

5. **Serve**

   Starts a local static server:

   ```sh
   pnpm serve:dist
   ```

---

## Output

After build, the editor is available at [`packages/mermaid/dist/mermaid-local-editor/`](../mermaid/dist/mermaid-local-editor):

---

## Sentry

By default, the editor sends nothing. To report to Sentry whether edits get saved, set these when you
build:

| Variable                                             | Value                                                                |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| `MERMAID_EDITOR_SENTRY_DSN`                          | DSN of the Sentry project                                            |
| `MERMAID_EDITOR_SENTRY_TRACES_SAMPLE_RATE`           | Share of runs that send spans, 0 to 1. Default 1                     |
| `MERMAID_EDITOR_SENTRY_REPLAYS_SESSION_SAMPLE_RATE`  | Share of sessions recorded by Session Replay, 0 to 1. Default 1      |
| `MERMAID_EDITOR_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE` | Share of sessions with an error that get recorded, 0 to 1. Default 1 |

`MERMAID_SENTRY_DSN` and `MERMAID_SENTRY_TRACES_SAMPLE_RATE` do the same for the mermaid library itself:
rendering, validation and external diagram registration.

Diagram text and names are never sent. Session Replay records the editor only, with every text and
input masked except the toolbar buttons, and not for `?graph=` URLs.

### Synthetic traffic

`synthetic/` drives the instrumented journeys (render, validate, external, editor) through a
weighted mix of completed, rejected and failed runs, to fill Sentry with sample data. Build with a
DSN, then:

```sh
pnpm copy:synthetic
pnpm serve:dist
```

Open `http://localhost:8081/synthetic/?sessions=40&concurrency=4` (add `&scale=2` for more runs
per session). The traffic carries no marker that sets it apart from real runs.

The build scripts also read these from a `.env` file at the root of the repository, which git
ignores. With `SENTRY_AUTH_TOKEN` set, builds upload their source maps to the project that
`SENTRY_ORG` and `SENTRY_PROJECT` name, `team-se/ido-mermaid` by default. See
[`.env.example`](../../.env.example).

---

## Notes

- No external CDN dependencies are used
- DOMPurify is bundled locally
- The editor is fully offline-capable
- Designed to run directly from the `dist/` directory
