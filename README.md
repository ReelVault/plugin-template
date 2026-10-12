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
3. Set `capabilities` in `plugin.json` to only what the plugin actually uses.
   A plugin that uses a capability it did not declare fails to load.
4. Edit `ui.json`, or for a backend-only plugin, delete the `ui/` folder **and** `ui.json`.
5. Build and publish a release (see below).

## Layout

```
plugin.json        identity + capabilities (read before your code loads)
index.ts           backend entry: definePlugin(config, { setup })
config.ts          typed configuration (defineConfig) shown in the admin panel
catalog.json       optional catalog metadata (category, homepage, changelog)
tsconfig.json      backend TypeScript config
ui.json            frontend contributions (pages, dialogs, tabs, slots)
ui/schema.ts       declarative UI (host-rendered; no JS shipped)
ui/src/            optional custom element (React here; any framework works)
ui/package.json    frontend build (Vite)
scripts/build.ts   bundles and zips the plugin
```

## Develop

`@reelvault/sdk` is a **devDependency**. It provides the types and the UI
schema helpers that your build uses. Keep it external in the backend bundle:
the host swaps in its own copy at runtime, so your plugin always matches the
server's SDK version.

```bash
bun install          # installs backend + ui dependencies (skips ui/ when absent)
bun run lint         # lint backend and ui with Biome and oxlint
bun run check-types  # type-check backend and ui
bun run build        # → dist/<id>-<version>.zip
```

`bun run build` bundles `index.ts`, builds `ui/` (schema-only plugins skip the
JS bundle automatically), compiles `ui/schema*.ts` to JSON and packs everything
into a zip.

During development you can instead point the server's `plugins/` directory at
this checkout (symlink or copy) and reload with
`POST /v1/admin/plugins/reload`. Gotchas when reloading:

- the host reads `schemaRef` schemas from `ui/dist/` and the custom element
  from `ui/dist/index.js`. Run `bun run build` (or at least the Vite build)
  **before** reloading, or the UI silently shows stale or missing assets;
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

- Plugin authoring: <https://reelvault.org/plugins/getting-started>
- Manifest and capabilities: <https://reelvault.org/plugins/manifest>
- Host API: <https://reelvault.org/plugins/host-api>
- Frontend (`ui.json`): <https://reelvault.org/plugins/ui>
