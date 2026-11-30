import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkSource, type Diagnostic, runCheck } from "./check";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "rv-check-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function write(file: string, content: string): void {
	const path = join(dir, file);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

const PLUGIN_V2 = `{
	"id": "com.acme.demo",
	"name": "Demo",
	"version": "1.0.0",
	"entry": "./index.ts",
	"description": "Literal preflight fixture.",
	"apiVersion": 2,
	"minServerVersion": "1.4.0",
	"capabilities": ["httpRoute", "storage", "jobs", "eventHandler"],
	"permissions": [
		{ "name": "httpRoute", "reason": "Serve the demo route." },
		{ "name": "storage", "reason": "Persist the demo counter." },
		{ "name": "jobs", "reason": "Run the demo job." },
		{ "name": "eventHandler", "reason": "React to demo events." }
	],
	"contributes": {
		"routes": [{ "method": "GET", "path": "/hello", "access": "user" }],
		"ui": "./ui.json",
		"jobs": ["demo-tick"],
		"events": ["demo-event"]
	}
}
`;

const PLUGIN_MISSING_PERMISSION = `{
	"id": "com.acme.demo",
	"name": "Demo",
	"version": "1.0.0",
	"entry": "./index.ts",
	"apiVersion": 2,
	"capabilities": ["httpRoute", "storage"],
	"permissions": [{ "name": "httpRoute", "reason": "Serve the demo route." }],
	"contributes": { "routes": [{ "method": "GET", "path": "/hello", "access": "user" }] }
}
`;

const UI_V100 = `{
	"name": "Demo",
	"version": "1.0.0",
	"entry": "./dist/ui/index.js",
	"pages": [{ "id": "home", "path": "home", "name": "Home", "tag": "rv-demo-page", "nav": "user" }]
}
`;

const UI_V200 = `{
	"name": "Demo",
	"version": "2.0.0",
	"entry": "./dist/ui/index.js"
}
`;

const PACKAGE_V100 = `{
	"name": "demo-plugin",
	"version": "1.0.0"
}
`;

const PACKAGE_V999 = `{
	"name": "demo-plugin",
	"version": "9.9.9"
}
`;

const CHANGELOG = `# v1.0.0

Initial release.
`;

const INDEX_CLEAN = `import { ok, route } from "@reelvault/sdk/plugin";

export const hello = route({ method: "GET", path: "/hello", access: "user", handler: () => ok({ value: 1 }) });
`;

const CONFIG_CLEAN = `import { defineConfig, field } from "@reelvault/sdk/plugin";

export const config = defineConfig({ greeting: field.string({ default: "Hello" }) });
`;

const UI_SOURCE_CLEAN = `import { definePluginElement } from "@reelvault/sdk/ui";

definePluginElement("rv-demo-page", () => () => undefined);
`;

function writeValidFixture(): void {
	write("plugin.json", PLUGIN_V2);
	write("ui.json", UI_V100);
	write("package.json", PACKAGE_V100);
	write("changelog.md", CHANGELOG);
	write("index.ts", INDEX_CLEAN);
	write("config.ts", CONFIG_CLEAN);
	write("ui/src/index.ts", UI_SOURCE_CLEAN);
}

function summary(report: { readonly diagnostics: readonly Diagnostic[] }): Array<[string, string]> {
	return report.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]);
}

async function runCli(): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
	const proc = Bun.spawn(["bun", join(import.meta.dir, "check.ts"), dir], { stdout: "pipe", stderr: "pipe" });
	const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
	return { code, stdout, stderr };
}

describe("local plugin preflight", () => {
	test("valid v2 manifest with synced versions and clean sources passes", async () => {
		writeValidFixture();

		const report = await runCheck(dir);

		expect(report.ok).toBe(true);
		expect(report.diagnostics).toEqual([]);
	});

	test("missing v2 permission for a declared capability is an error", async () => {
		writeValidFixture();
		write("plugin.json", PLUGIN_MISSING_PERMISSION);

		const report = await runCheck(dir);

		expect(report.ok).toBe(false);
		expect(summary(report)).toEqual([["MANIFEST_PERMISSION_MISSING", "apiVersion 2 is missing a permission for 'storage'"]]);
	});

	test("version mismatch in ui.json and package.json is reported with file and line", async () => {
		writeValidFixture();
		write("ui.json", UI_V200);
		write("package.json", PACKAGE_V999);

		const report = await runCheck(dir);

		expect(report.ok).toBe(false);
		expect(summary(report)).toEqual([
			["VERSION_MISMATCH", "package.json version '9.9.9' does not match plugin.json version '1.0.0'"],
			["VERSION_MISMATCH", "ui.json version '2.0.0' does not match plugin.json version '1.0.0'"],
		]);
		expect(report.diagnostics.map((diagnostic) => diagnostic.line)).toEqual([3, 3]);
	});

	test("bare fetch( is reported with file:line and a host API suggestion", async () => {
		writeValidFixture();
		write(
			"index.ts",
			`import { ok } from "@reelvault/sdk/plugin";\nconst response = await fetch("https://example.com");\nexport default response ?? ok({});\n`,
		);

		const report = await runCheck(dir);

		expect(report.ok).toBe(false);
		expect(report.diagnostics).toEqual([
			{
				file: "index.ts",
				line: 2,
				code: "FORBIDDEN_API",
				message: "bare fetch( is not allowed; use host.http.fetch (declare httpFetch)",
			},
		]);
	});

	test("CLI prints actionable file:line errors and exits 1, success exits 0", async () => {
		writeValidFixture();
		const success = await runCli();
		expect(success.code).toBe(0);
		expect(success.stdout).toContain("check: OK");

		write("index.ts", 'const response = await fetch("https://example.com");\nexport default response;\n');
		const failed = await runCli();
		expect(failed.code).toBe(1);
		expect(failed.stderr).toContain("index.ts:1 FORBIDDEN_API: bare fetch(");
		expect(failed.stderr).toContain("host.http.fetch");
		expect(failed.stderr).toContain("check: 1 error(s)");
	});

	test("forbidden words in comments and string literals are ignored", async () => {
		writeValidFixture();
		write(
			"ui/vite.config.ts",
			`import { defineConfig } from "vite";\n\n// fetch( and eval( in a comment are not plugin calls.\nexport default defineConfig({ define: { "process.env.NODE_ENV": JSON.stringify("production") } });\n`,
		);

		const report = await runCheck(dir);

		expect(report.ok).toBe(true);
		expect(report.diagnostics).toEqual([]);
	});

	test("checkSource flags every forbidden API with a line and a suggestion", () => {
		const source = [
			'import { readFile } from "node:fs/promises";',
			'const value = await fetch("https://example.com");',
			'const fn = new Function("return 1");',
			'eval("1 + 1");',
			'const command = Bun.spawn(["echo", "hi"]);',
			"const mode = process.env.NODE_ENV;",
			'import { exec } from "node:child_process";',
		].join("\n");

		const found: Diagnostic[] = [];
		checkSource(source, "index.ts", (file, line, code, message) => found.push({ file, line, code, message }));

		expect(found.map((diagnostic) => diagnostic.line).toSorted((left, right) => left - right)).toEqual([1, 2, 3, 4, 5, 6, 7]);
		expect(found.every((diagnostic) => diagnostic.file === "index.ts" && diagnostic.code === "FORBIDDEN_API")).toBe(true);
		expect(found.every((diagnostic) => diagnostic.message.length > 0)).toBe(true);
		expect(found.some((diagnostic) => diagnostic.message.includes("host.http.fetch"))).toBe(true);
		expect(found.some((diagnostic) => diagnostic.message.includes("host.storage"))).toBe(true);
		expect(found.some((diagnostic) => diagnostic.message.includes("host.ffmpeg"))).toBe(true);
		expect(found.some((diagnostic) => diagnostic.message.includes("host.config"))).toBe(true);
		expect(found.some((diagnostic) => diagnostic.message.includes("declarative schema nodes"))).toBe(true);
	});
});
