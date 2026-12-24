# Diagram Studio

Diagram Studio is a standalone, browser-local editor. It is not an AI model, a connected research-data view, or part of the GC–MS workflow. Its templates are demonstrations.

From `frontend` (after `pnpm install --frozen-lockfile` with pnpm 11), run `pnpm run dev --host 127.0.0.1 --port 5197 --strictPort` and open `http://127.0.0.1:5197/FlavorInsightAI/diagram-studio.html`. The normal app and its existing paths are unchanged. `pnpm run build` also emits the standalone entry.

- Choose from eight templates (flowchart, sequence, state, Gantt, mind map, class, ER and timeline), then edit the fields supported by that diagram type.
- The editor keeps a validated Diagram Spec v1 and a separate text draft. Supported canonical flowcharts can be synchronized back to the structural editor. Unsynchronized source remains editable and saveable, but structural edits and Spec JSON export stay disabled until it is synchronized or discarded.
- Save up to 40 diagrams in the current browser. Export SVG, PNG, Mermaid source or synchronized Spec JSON. Export relevant diagrams before switching browsers or computers; there is no account sync or server-side saving.
- Mermaid is loaded on demand for this entry only. Source and SVG output are validated; errors leave the draft intact. No output is sent to platform APIs.

## Check and review

From `frontend`:

```sh
pnpm run test:diagram
pnpm run test:e2e:diagram
pnpm run test:platform
pnpm run test:static-routes
pnpm run lint
pnpm run build
pnpm audit --prod
```

The browser checks require Chromium/Chrome. Set `DIAGRAM_CHROME_PATH` to an installed Chrome/Chromium binary, or install the repository's Playwright Chromium. The test harness is only used in development and is not built as an application entry. If the PR is not accepted, close it; if merged later, revert its commit/merge rather than changing any stored documents or service configuration.
