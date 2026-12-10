#!/usr/bin/env bun
/**
 * Local preflight for this plugin template: `bun run check`.
 *
 * Scope: manifest/version/changelog format, v2 permission coverage, basic
 * `contributes` shape and forbidden APIs in plugin source. It is deliberately
 * small: it does NOT enforce server-side quotas, consent flows, host-call
 * capability gaps or the full manifest schema. For the complete author checker
 * see https://reelvault.org/cookbook/testing-plugin
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { PLUGIN_CAPABILITY_SET } from "@reelvault/sdk/plugin";

/** Every diagnostic is an error: a preflight failure must stop the workflow. */
export interface Diagnostic {
	readonly file: string;
	readonly line: number;
	readonly code: string;
	readonly message: string;
}

export interface CheckReport {
	readonly ok: boolean;
	readonly diagnostics: readonly Diagnostic[];
}

/** Small collector shared by the CLI and `runCheck`. */
export type Add = (file: string, line: number, code: string, message: string) => void;

interface JsonDoc {
	readonly value: Record<string, unknown>;
	readonly text: string;
}

type ScanState = "code" | "line" | "block" | "single" | "double" | "template";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
const ROUTE_ACCESS: ReadonlySet<string> = new Set(["public", "user", "admin"]);
const SKIP_DIRS: ReadonlySet<string> = new Set(["dist", "node_modules", "build", "coverage", ".git"]);
const SOURCE_FILE_PATTERN = /\.tsx?$/;
const PATH_SEPARATOR_PATTERN = /[\\/]/;
const LINE_SPLIT_PATTERN = /\r?\n/;
const ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/g;
const QUOTE_STATES: Readonly<Record<string, ScanState>> = { "'": "single", '"': "double", "`": "template" };
const QUOTE_CHARS: Readonly<Record<"single" | "double" | "template", string>> = { single: "'", double: '"', template: "`" };

/** Code-only patterns; string literals and comments are blanked before matching. */
const FORBIDDEN_CODE: ReadonlyArray<readonly [RegExp, string]> = [
	[/(?<![\w.$])fetch\s*\(/g, "bare fetch( is not allowed; use host.http.fetch (declare httpFetch)"],
	[/(?<![\w.$])eval\s*\(/g, "eval( is not allowed; use declarative schema nodes"],
	[/\bnew\s+Function\s*\(/g, "new Function( is not allowed; use declarative schema nodes"],
	[/\bBun\s*\.\s*spawn\s*\(/g, "Bun.spawn is not allowed; use host.ffmpeg (declare ffmpegRun) or host.http.fetch (declare httpFetch)"],
	[/\bprocess\s*\.\s*env\b/g, "process.env is not allowed; use host.config"],
];

/** Module specifiers live inside strings, so these match the raw source. */
const FORBIDDEN_MODULES: ReadonlyArray<readonly [string, string]> = [
	["node:fs", "node:fs imports are not allowed; use host.storage"],
	["node:child_process", "node:child_process imports are not allowed; use host.ffmpeg (declare ffmpegRun)"],
];
const MODULE_IMPORT_PATTERN = /(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;

	const items: readonly unknown[] = value;
	const result: string[] = [];
	for (const item of items) {
		if (typeof item !== "string" || item.trim().length === 0) return undefined;
		result.push(item);
	}
	return result;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function display(value: unknown): string {
	if (typeof value === "string") return value;
	if (value === undefined) return "undefined";
	if (value === null) return "null";

	const json: unknown = JSON.stringify(value);
	return typeof json === "string" ? json : `<${typeof value}>`;
}

function compareText(left: string, right: string): -1 | 0 | 1 {
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

/** Locates the first line declaring a JSON field, falling back to line 1. */
function lineOf(text: string, field: string): number {
	const pattern = new RegExp(`"${field.replace(ESCAPE_PATTERN, "\\$&")}"\\s*:`);
	const found = text.split(LINE_SPLIT_PATTERN).findIndex((line) => pattern.test(line));
	return found < 0 ? 1 : found + 1;
}

function lineAt(text: string, index: number): number {
	let line = 1;
	for (let position = 0; position < index; position += 1) {
		if (text[position] === "\n") line += 1;
	}
	return line;
}

async function readJson(path: string, file: string, required: boolean, add: Add): Promise<JsonDoc | undefined> {
	const handle = Bun.file(path);
	if (!(await handle.exists())) {
		if (required) add(file, 1, "FILE_MISSING", `${file} is missing`);
		return undefined;
	}

	const text = await handle.text();
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		add(file, 1, "JSON_INVALID", `${file} is not valid JSON: ${errorMessage(error)}`);
		return undefined;
	}
	if (!isRecord(parsed)) {
		add(file, 1, "JSON_NOT_OBJECT", `${file} must contain a JSON object`);
		return undefined;
	}

	return { value: parsed, text };
}

function checkVersion(doc: JsonDoc, file: string, expected: string, add: Add): void {
	const version = doc.value.version;
	const line = lineOf(doc.text, "version");
	if (typeof version !== "string" || version.length === 0) {
		add(file, line, "VERSION_MISMATCH", `${file} version must be a non-empty string`);
		return;
	}
	if (version !== expected) {
		add(file, line, "VERSION_MISMATCH", `${file} version '${version}' does not match plugin.json version '${expected}'`);
	}
}

function checkManifest(doc: JsonDoc, add: Add): string | undefined {
	const { value, text } = doc;
	const line = (field: string): number => lineOf(text, field);

	const requireString = (field: string): string | undefined => {
		const raw = value[field];
		if (raw === undefined) {
			add("plugin.json", 1, "MANIFEST_FIELD_REQUIRED", `plugin.json requires field '${field}'`);
			return undefined;
		}
		if (typeof raw !== "string" || raw.trim().length === 0) {
			add("plugin.json", line(field), "MANIFEST_FIELD_INVALID", `plugin.json field '${field}' must be a non-empty string`);
			return undefined;
		}
		return raw;
	};

	const id = requireString("id");
	requireString("name");
	const version = requireString("version");
	const entry = requireString("entry");

	if (id !== undefined && !ID_PATTERN.test(id)) {
		add("plugin.json", line("id"), "MANIFEST_ID_INVALID", `plugin.json id '${id}' must match ${ID_PATTERN.source}`);
	}
	if (version !== undefined && !SEMVER_PATTERN.test(version)) {
		add("plugin.json", line("version"), "MANIFEST_VERSION_INVALID", `plugin.json version '${version}' must be a semantic version`);
	}
	if (entry !== undefined && !(entry.startsWith("./") && !entry.split(PATH_SEPARATOR_PATTERN).includes(".."))) {
		add("plugin.json", line("entry"), "MANIFEST_ENTRY_INVALID", "plugin.json entry must start with './' and contain no '..' segment");
	}

	const apiVersion = value.apiVersion;
	if (apiVersion !== undefined && apiVersion !== 1 && apiVersion !== 2) {
		add(
			"plugin.json",
			line("apiVersion"),
			"MANIFEST_API_VERSION_INVALID",
			`plugin.json apiVersion must be 1 or 2 (found ${display(apiVersion)})`,
		);
	}

	const capabilities = stringList(value.capabilities);
	if (capabilities === undefined || capabilities.length === 0) {
		add(
			"plugin.json",
			line("capabilities"),
			"MANIFEST_CAPABILITIES_INVALID",
			"plugin.json capabilities must be a non-empty array of strings",
		);
	}
	const declared = capabilities ?? [];
	const seen = new Set<string>();
	for (const capability of declared) {
		if (!PLUGIN_CAPABILITY_SET.has(capability)) {
			add("plugin.json", line("capabilities"), "MANIFEST_CAPABILITY_UNKNOWN", `capability '${capability}' is not in PLUGIN_CAPABILITY_SET`);
		}
		if (seen.has(capability)) {
			add("plugin.json", line("capabilities"), "MANIFEST_CAPABILITY_DUPLICATE", `capability '${capability}' is declared more than once`);
		}
		seen.add(capability);
	}

	checkPermissions(value, text, declared, apiVersion === 2, add);
	checkContributes(value.contributes, text, add);
	return version;
}

function checkPermissions(value: Record<string, unknown>, text: string, capabilities: readonly string[], v2: boolean, add: Add): void {
	const permissions = value.permissions;
	const line = lineOf(text, "permissions");
	if (permissions === undefined) {
		if (v2)
			add("plugin.json", line, "MANIFEST_PERMISSIONS_REQUIRED", "apiVersion 2 requires a permission with a reason for every capability");
		return;
	}
	if (!Array.isArray(permissions)) {
		add("plugin.json", line, "MANIFEST_PERMISSIONS_INVALID", "plugin.json permissions must be an array");
		if (v2)
			add("plugin.json", line, "MANIFEST_PERMISSIONS_REQUIRED", "apiVersion 2 requires a permission with a reason for every capability");
		return;
	}

	const entries: readonly unknown[] = permissions;
	const granted = new Set<string>();
	entries.forEach((entry, index) => {
		const field = `permissions[${index}]`;
		if (!isRecord(entry)) {
			add("plugin.json", line, "MANIFEST_PERMISSION_INVALID", `${field} must be an object`);
			return;
		}
		const name = entry.name;
		if (typeof name !== "string" || name.length === 0 || !PLUGIN_CAPABILITY_SET.has(name)) {
			add("plugin.json", line, "MANIFEST_PERMISSION_UNKNOWN", `${field}.name must be a capability from PLUGIN_CAPABILITY_SET`);
			return;
		}
		if (granted.has(name)) add("plugin.json", line, "MANIFEST_PERMISSION_DUPLICATE", `permission '${name}' is declared more than once`);
		if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) {
			add("plugin.json", line, "MANIFEST_PERMISSION_REASON_MISSING", `permission '${name}' needs a non-empty reason`);
		}
		granted.add(name);
	});

	if (v2) {
		for (const capability of capabilities) {
			if (!granted.has(capability)) {
				add("plugin.json", line, "MANIFEST_PERMISSION_MISSING", `apiVersion 2 is missing a permission for '${capability}'`);
			}
		}
	}
}

function checkContributes(value: unknown, text: string, add: Add): void {
	if (value === undefined) return;
	const line = lineOf(text, "contributes");
	if (!isRecord(value)) {
		add("plugin.json", line, "CONTRIBUTES_INVALID", "plugin.json contributes must be an object");
		return;
	}

	const routes = value.routes;
	if (routes !== undefined) {
		if (!Array.isArray(routes)) {
			add("plugin.json", line, "CONTRIBUTES_INVALID", "contributes.routes must be an array");
		} else {
			const items: readonly unknown[] = routes;
			items.forEach((route, index) => {
				const field = `contributes.routes[${index}]`;
				if (!isRecord(route)) {
					add("plugin.json", line, "CONTRIBUTES_INVALID", `${field} must be an object`);
					return;
				}
				if (typeof route.method !== "string" || route.method.trim().length === 0) {
					add("plugin.json", line, "CONTRIBUTES_INVALID", `${field}.method must be a non-empty string`);
				}
				if (typeof route.path !== "string" || !route.path.startsWith("/")) {
					add("plugin.json", line, "CONTRIBUTES_INVALID", `${field}.path must start with '/'`);
				}
				if (typeof route.access !== "string" || !ROUTE_ACCESS.has(route.access)) {
					add("plugin.json", line, "CONTRIBUTES_INVALID", `${field}.access must be public, user or admin`);
				}
			});
		}
	}

	if (
		value.ui !== undefined &&
		!(typeof value.ui === "string" && value.ui.startsWith("./") && !value.ui.split(PATH_SEPARATOR_PATTERN).includes(".."))
	) {
		add("plugin.json", line, "CONTRIBUTES_INVALID", "contributes.ui must start with './' and contain no '..' segment");
	}
	for (const field of ["jobs", "events"] as const) {
		const items = value[field];
		if (items !== undefined && stringList(items) === undefined) {
			add("plugin.json", line, "CONTRIBUTES_INVALID", `contributes.${field} must be an array of non-empty strings`);
		}
	}
}

async function checkChangelog(pluginDir: string, version: string | undefined, add: Add): Promise<void> {
	if (version === undefined) return;
	const handle = Bun.file(join(pluginDir, "changelog.md"));
	if (!(await handle.exists())) {
		add("changelog.md", 1, "FILE_MISSING", "changelog.md is missing");
		return;
	}

	const firstLine = (await handle.text()).split(LINE_SPLIT_PATTERN)[0] ?? "";
	const expected = `# v${version}`;
	if (firstLine !== expected) {
		add("changelog.md", 1, "CHANGELOG_VERSION_MISMATCH", `changelog.md first line must be '${expected}' (found '${firstLine}')`);
	}
}

/** Blanks comments and string literals while preserving every character and newline. */
function stripNonCode(text: string): string {
	let result = "";
	let state: ScanState = "code";

	for (let index = 0; index < text.length; index += 1) {
		const char = text[index] ?? "";
		const next = text[index + 1] ?? "";

		if (char === "\n" || char === "\r") {
			result += char;
			if (state === "line") state = "code";
			continue;
		}

		if (state === "code") {
			if (char === "/" && next === "/") {
				result += "  ";
				index += 1;
				state = "line";
			} else if (char === "/" && next === "*") {
				result += "  ";
				index += 1;
				state = "block";
			} else if (char === "'" || char === '"' || char === "`") {
				result += " ";
				state = QUOTE_STATES[char] ?? "code";
			} else {
				result += char;
			}
			continue;
		}

		if (state === "line") {
			result += " ";
			continue;
		}

		if (state === "block") {
			if (char === "*" && next === "/") {
				result += "  ";
				index += 1;
				state = "code";
			} else {
				result += " ";
			}
			continue;
		}

		if (char === "\\") {
			result += "  ";
			index += 1;
			continue;
		}
		result += " ";
		if (char === QUOTE_CHARS[state]) state = "code";
	}

	return result;
}

/** Pure source check, exported so tests can exercise it without fixtures on disk. */
export function checkSource(text: string, file: string, add: Add): void {
	const code = stripNonCode(text);
	for (const [pattern, message] of FORBIDDEN_CODE) {
		for (const match of code.matchAll(pattern)) {
			add(file, lineAt(code, match.index), "FORBIDDEN_API", message);
		}
	}
	for (const match of text.matchAll(MODULE_IMPORT_PATTERN)) {
		const specifier = match[1];
		for (const [moduleName, message] of FORBIDDEN_MODULES) {
			if (specifier === moduleName || specifier.startsWith(`${moduleName}/`)) {
				add(file, lineAt(text, match.index), "FORBIDDEN_API", `${message} (${specifier})`);
			}
		}
	}
}

async function collectUiSources(directory: string, files: string[]): Promise<void> {
	const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) await collectUiSources(path, files);
			continue;
		}
		if (entry.isFile() && SOURCE_FILE_PATTERN.test(entry.name) && !entry.name.endsWith(".d.ts")) files.push(path);
	}
}

async function checkSources(pluginDir: string, add: Add): Promise<void> {
	const files: string[] = [];
	for (const name of ["index.ts", "config.ts"]) {
		const path = join(pluginDir, name);
		if (await Bun.file(path).exists()) files.push(path);
	}
	await collectUiSources(join(pluginDir, "ui"), files);

	for (const path of files.toSorted()) {
		const file = relative(pluginDir, path).split(sep).join("/");
		checkSource(await readFile(path, "utf8"), file, add);
	}
}

/** Checks one plugin directory. No network access; all reads are local files. */
export async function runCheck(pluginDir: string): Promise<CheckReport> {
	const diagnostics: Diagnostic[] = [];
	const add: Add = (file, line, code, message) => {
		diagnostics.push({ file, line, code, message });
	};

	const manifest = await readJson(join(pluginDir, "plugin.json"), "plugin.json", true, add);
	if (manifest !== undefined) {
		const version = checkManifest(manifest, add);
		if (version !== undefined) {
			const ui = await readJson(join(pluginDir, "ui.json"), "ui.json", false, add);
			if (ui !== undefined) checkVersion(ui, "ui.json", version, add);

			const pkg = await readJson(join(pluginDir, "package.json"), "package.json", true, add);
			if (pkg !== undefined) checkVersion(pkg, "package.json", version, add);

			await checkChangelog(pluginDir, version, add);
		}
	}
	await checkSources(pluginDir, add);

	return {
		ok: diagnostics.length === 0,
		diagnostics: diagnostics.toSorted((left, right) => {
			if (left.file !== right.file) return compareText(left.file, right.file);
			if (left.line !== right.line) return left.line - right.line;
			if (left.code !== right.code) return compareText(left.code, right.code);
			return compareText(left.message, right.message);
		}),
	};
}

if (import.meta.main) {
	const dir = resolve(process.cwd(), process.argv.length > 2 ? process.argv[2] : ".");
	const report = await runCheck(dir);

	for (const diagnostic of report.diagnostics) {
		console.error(`${diagnostic.file}:${diagnostic.line} ${diagnostic.code}: ${diagnostic.message}`);
	}
	if (report.ok) {
		console.log("check: OK (format/preflight only; full checker: https://reelvault.org/cookbook/testing-plugin)");
		process.exit(0);
	}
	console.error(`check: ${report.diagnostics.length} error(s)`);
	process.exit(1);
}
