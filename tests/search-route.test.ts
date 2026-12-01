/**
 * POST /api/search — the Settings "Test connection" seam. These tests drive
 * the real route with the configured endpoint only and an injected transport,
 * covering sanitized fetch/stream failures and the no-endpoint refusal.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-search-route-"));
process.env.LH_DATA_DIR = path.join(dir, "data");
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");

const { writeSettings } = await import("../src/store/settings.ts");
const { POST } = await import("../app/api/search/route.ts");
const realFetch = globalThis.fetch;
const endpoint = "https://searxng.example.org";
const secret = "route-secret-token-789";

beforeEach(() => {
	globalThis.fetch = async () => { throw new Error("unexpected external request"); };
	writeSettings({ version: 1, agent: { search: { engine: "searxng", endpoint } } });
});
after(() => {
	globalThis.fetch = realFetch;
	fs.rmSync(dir, { recursive: true, force: true });
});

async function postJson(): Promise<{ status: number; body: { ok?: boolean; error?: string } }> {
	const response = await POST();
	return { status: response.status, body: await response.json() as { ok?: boolean; error?: string } };
}

describe("POST /api/search (SearXNG connection test)", () => {
	it("returns ok for a successful configured-endpoint test", async () => {
		globalThis.fetch = async (input) => {
			assert.equal(new URL(String(input)).origin, endpoint);
			return Response.json({ results: [] });
		};
		assert.deepEqual(await postJson(), { status: 200, body: { ok: true } });
	});

	it("sanitizes a secret-bearing fetch exception and never returns it", async () => {
		globalThis.fetch = async () => { throw new Error(`fetch failed ${secret}`); };
		const { status, body } = await postJson();
		assert.equal(status, 502);
		assert.deepEqual(body, { ok: false, error: "SearXNG search API request failed" });
		assert.ok(!JSON.stringify(body).includes(secret));
	});

	it("sanitizes a secret-bearing stream exception and never returns it", async () => {
		globalThis.fetch = async () => new Response(new ReadableStream({
			start(controller) { controller.error(new Error(`stream failed ${secret}`)); },
		}));
		const { status, body } = await postJson();
		assert.equal(status, 502);
		assert.deepEqual(body, { ok: false, error: "SearXNG search API response could not be read" });
		assert.ok(!JSON.stringify(body).includes(secret));
	});

	it("never echoes a non-OK response body", async () => {
		globalThis.fetch = async () => new Response(`provider said ${secret}`, { status: 403 });
		const { status, body } = await postJson();
		assert.equal(status, 502);
		assert.deepEqual(body, { ok: false, error: "SearXNG search API 403" });
		assert.ok(!JSON.stringify(body).includes(secret));
	});

	it("asks for configuration before contacting any endpoint", async () => {
		writeSettings({ version: 1, agent: { search: { engine: "searxng" } } });
		let calls = 0;
		globalThis.fetch = async () => { calls += 1; return Response.json({ results: [] }); };
		assert.deepEqual(await postJson(), { status: 400, body: { ok: false, error: "Set a SearXNG endpoint URL first." } });
		assert.equal(calls, 0);
	});
});
