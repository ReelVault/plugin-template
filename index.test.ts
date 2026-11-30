import { describe, expect, test } from "bun:test";
import type { PluginHttpRequest, PluginHttpRoute, ReelVaultPlugin } from "@reelvault/sdk/plugin";
import { createPluginTestHost } from "@reelvault/sdk/testing";
import plugin from "./index";

type TestHost = ReturnType<typeof createPluginTestHost>;

const USER = { id: "user-1", role: "user" } as const;

function request(query: Readonly<Record<string, string>> = {}): PluginHttpRequest {
	return { params: {}, query, body: {}, user: USER };
}

function findRoute(host: TestHost, method: string, path: string): PluginHttpRoute {
	const found = host.registeredRoutes.find((route) => route.method === method && route.path === path);
	if (!found) throw new Error(`Missing route ${method} ${path}`);

	return found;
}

async function setup(): Promise<TestHost> {
	const host = createPluginTestHost(plugin.config.parse({}));
	const template: ReelVaultPlugin = plugin;
	await template.setup(host);

	return host;
}

describe("Plugin Template", () => {
	test("registers the two user routes declared in the manifest", async () => {
		const host = await setup();

		expect(host.registeredRoutes.map(({ method, path, access }) => ({ method, path, access }))).toEqual([
			{ method: "GET", path: "/hello", access: "user" },
			{ method: "POST", path: "/visits", access: "user" },
		]);
	});

	test("greets with the configured default when no name is given", async () => {
		const host = await setup();
		const hello = findRoute(host, "GET", "/hello");

		expect(await hello.handler(request())).toEqual({ status: 200, body: { message: "Hello, world!" } });
		expect(await hello.handler(request({ name: "Ada" }))).toEqual({ status: 200, body: { message: "Hello, Ada!" } });
	});

	test("increments the stored visit count on each call", async () => {
		const host = await setup();
		const visits = findRoute(host, "POST", "/visits");

		expect(await visits.handler(request())).toEqual({ status: 200, body: { value: 1 } });
		expect(await visits.handler(request())).toEqual({ status: 200, body: { value: 2 } });
		expect(await host.storage.get("visits")).toEqual({ value: 2 });
	});
});
