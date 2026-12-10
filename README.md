# ReelVault Plugin Template

A minimal, fork-able starting point for a **single** ReelVault plugin. Fork it,
rename it, build a zip, install it from the admin panel. No catalog repository
required.

> Plugins run **inside the server process** with full server access. Only
> install plugins you trust.

## Fork it

1. Create a repository for your plugin from this template.
2. Pick an `id`, your reverse-domain identifier (e.g. `com.acme.my-plugin`),
   matching `[A-Za-z0-9._-]`, and use it consistently:
   - `plugin.json` → `id`, `name`, `description`, `version`;
   - `package.json` and `ui/package.json` → `name`, `version`;
   - `catalog.json` → `homepage` (your repository URL), if you publish a catalog.
3. In `plugin.json`, keep `apiVersion: 2`, set `minServerVersion` to the oldest
   server you support, and set `capabilities` to only what the plugin uses.
   Every capability needs a `permissions` entry with a reason (v2 requires
   consent for each one), and `contributes` must match the routes and UI you
   register. A capability used without a declaration fails to load.
4. Edit `ui.json`, or for a backend-only plugin, delete the `ui/` folder **and** `ui.json`.
5. Build and publish a release (see below).

## Layout

```
plugin.json        identity, v2 manifest, permissions and contributions
index.ts           backend entry: definePlugin(config, { setup })
index.test.ts      behavior tests using createPluginTestHost
config.ts          typed configuration (defineConfig) shown in the admin panel
AGENTS.md          guidance for AI coding agents
changelog.md       release notes
catalog.json       optional catalog metadata (category, homepage, changelog)
tsconfig.json      backend TypeScript config
ui.json            frontend contributions (pages, dialogs, tabs, slots)
ui/schema.ts       declarative UI (host-rendered; no JS shipped)
ui/src/            optional custom element (React here; any framework works)
ui/package.json    frontend build (Vite)
scripts/build.ts   bundles and zips the plugin
scripts/check.ts   local preflight (manifest, versions, forbidden APIs)
```

## Develop

`@reelvault/sdk` is a **devDependency**, pinned at `^1.4.0` in `package.json`.
It provides the types, the test host and the UI schema helpers that your build
uses. Keep it external in the backend bundle: the host swaps in its own copy at
runtime, so your plugin always matches the server's SDK version. This template
requires ReelVault 1.4.0 or newer (`minServerVersion` in `plugin.json`).

```bash
bun install          # installs backend + ui dependencies (skips ui/ when absent)
bun run check        # local preflight: manifest format, version sync, forbidden APIs
bun run test         # behavior tests (bun test)
bun run lint         # lint backend and ui with Biome and oxlint
bun run check-types  # type-check backend and ui
bun run build        # → dist/<id>-<version>.zip
```

The intended workflow is **check → test → build**. `check` is a small, local
preflight: it validates manifest format (including v2 permission coverage),
keeps `plugin.json`/`ui.json`/`package.json`/`changelog.md` in sync, and flags
bare `fetch(`, `node:fs`, `node:child_process`, `process.env`, `Bun.spawn`,
`eval(` and `new Function(` in plugin source with a `file:line` suggestion.
It does **not** enforce server-side manifest quotas or consent — for the full
author checker see the [plugin testing cookbook](https://reelvault.org/cookbook/testing-plugin).

`bun run build` bundles `index.ts`, builds `ui/` (schema-only plugins skip the
JS bundle automatically), compiles `ui/schema*.ts` to JSON and packs everything
into a zip. In a source checkout `ui.json` points at `./ui/dist/...`; the build
rewrites `entry` and every `schemaRef` to `./dist/ui/...` in the zip only — the
source `ui.json` is never changed.

During development you can instead point the server's `plugins/` directory at
this checkout (symlink or copy) and reload with
`POST /v1/admin/plugins/reload`. Gotchas when reloading:

- the host reads the paths in `ui.json`: `./ui/dist/` for schemas and
  `./ui/dist/index.js` for the custom element in a checkout (`./dist/ui/...`
  inside a zip). Run `bun run build` **before** reloading so both assets are
  current, or the UI silently shows stale or missing assets;
- a backend-only plugin must delete `ui.json` **in addition to** the `ui/`
  folder. A leftover `ui.json` makes the host advertise frontend
  contributions it cannot render.

## Install

Build the zip, then open **Admin → Plugins** and choose the file in the install
dialog (**Install plugins from files**). The server verifies it, unpacks it into
`ROOT_DIR/plugins/` and hot-loads it, with no restart. Every release this repo's
CI attaches the zip to a GitHub Release, and you can also install straight from
that `.zip`.

Configuration (from `config.ts`) appears under the plugin's settings in the
admin panel. Secrets are stored server-side and never shipped to the browser.

## Optional: publish a catalog

If you want one-click installs for many users, host a `reelvault-catalog.json`
(any static URL, e.g. a GitHub Release asset) listing entries with
`downloadUrl` and `checksum`. The checksum is printed by `bun run build`.
Servers add the catalog with the **Repositories** button on **Admin → Plugins**.
See the [plugin docs](https://reelvault.org/plugins/publishing) for the manifest
format. A catalog is not required for a single plugin.

## Learn more

- Agent guide for this template: [AGENTS.md](./AGENTS.md)
- Plugin authoring: <https://reelvault.org/plugins/getting-started>
- Manifest and capabilities: <https://reelvault.org/plugins/manifest>
- Host API: <https://reelvault.org/plugins/host-api>
- Frontend (`ui.json`): <https://reelvault.org/plugins/ui>
