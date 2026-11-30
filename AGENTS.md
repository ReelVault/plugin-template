# ReelVault Plugin Template — Agent Guide

This repo is a forkable starting point for one ReelVault plugin. Keep changes
small, typed and in the style of the existing files.

## Commands

Run from the repo root:

```bash
bun install          # installs backend + ui dependencies
bun run check        # local preflight: manifest, version sync, forbidden APIs
bun run test         # behavior tests (bun test)
bun run check-types  # TypeScript, backend and ui
bun run lint         # Biome + oxlint
bun run build        # dist/<id>-<version>.zip
```

Use the workflow **check → test → build**: run `bun run check`, `bun run test`
and `bun run build` before calling a change done. `check` is a format/preflight
only helper (no quota or consent enforcement); the full author checker lives in
the plugins workspace — <https://reelvault.org/cookbook/testing-plugin>.

## The three concepts

1. **Manifest declaration** — `plugin.json` is read before any plugin code loads.
   It declares identity, `apiVersion: 2`, `minServerVersion`, capabilities, one
   permission with a reason per capability, and `contributes` (routes and UI).
   Keep `contributes` in sync with what `setup` registers.
2. **Host API** — `definePlugin(config, { setup(host) })` hands the plugin a
   capability-scoped `host`. All work goes through it: `host.routes`,
   `host.storage`, `host.events`, `host.jobs`, `host.http.fetch`, `host.logger`,
   and so on. Tests use `createPluginTestHost` from `@reelvault/sdk/testing`.
3. **Operations** — the concrete things a plugin adds: routes, event handlers,
   hooks, jobs, access policies and UI contributions. Each operation needs its
   capability, its permission reason, a matching `contributes` entry where the
   manifest has one, and a test that observes the behavior it produces.

## Capabilities

Capability map: <https://reelvault.org/reference/plugin/generated/capabilities>

Declare the **narrowest** capability that supports the operation. Every host
method asserts its capability at runtime, so a call without a declaration fails
to load; declaring more than you use grants access you do not need. A v2
manifest needs a permission with a non-empty reason for every declared
capability.

## Rules

- Use `host.http.fetch` for outbound HTTP. Never call global `fetch`.
- No `process.env` in plugin code (`index.ts`, `config.ts`); configuration comes
  from `defineConfig`/`field` and is read from `host.config`.
- No `node:fs` in plugin code; use `host.storage` for plugin data.
- No `any`, no suppression comments, no skipped tests.
- Add or update a behavior test for every operation you change.
- Run `bun run check`, `bun run test` and `bun run build` before done.

## How to add an operation

- **Route**: add `httpRoute` to `capabilities` + `permissions` if absent; add the
  method/path/access to `contributes.routes`; register it with
  `host.routes.register(route({ method, path, access, handler }))`; test the
  handler's response with `createPluginTestHost`.
- **Event**: add `eventHandler` to `capabilities` + `permissions`; add the event
  id to `contributes.events`; subscribe with `host.events.on(name, handler)`;
  test by emitting through `host.emit(name, payload)`.
- **Job**: add `jobs` to `capabilities` + `permissions`; add the job id to
  `contributes.jobs`; register with `host.jobs.register(...)`; test that the
  handler produces the expected result.
- **UI page**: add a page to `ui.json` with a `schemaRef` to a compiled
  `ui/schema*.ts` or a custom element under `ui/src/`; keep `contributes.ui` as
  `"./ui.json"`; run `bun run build` so the referenced assets exist in the zip.
