/**
 * GET /api/search — the search engines' status (search wave, 2026-09-20):
 * the honest availability signal the settings UI explains from (the
 * gray-out affordance) and any client surface can read.
 *
 * { available, engine, reason } — never a key, never a secret: `engine` is
 * the ACTIVE engine when live (auto-detection or the explicit pin), and
 * `reason` is the one-line state explanation (missing search API key or
 * pinned-engine-key-missing case).
 */

import { effectiveSettings, searchStatus, testSearxngConnection } from "@/src/server";
import { normalizeSearchEndpoint } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json(searchStatus());
}

/**
 * POST /api/search — test the stored SearXNG endpoint.
 *
 * The endpoint is ADMIN configuration from the settings record, never a
 * request body or model-supplied URL. The response is sanitized and never
 * includes the response body or a raw fetch/stream exception.
 *
 * Guard feasibility: the shared browser-only proxy already refuses
 * cross-site writes and DNS-rebinding Hosts, but it does not authenticate a
 * same-origin client. A route-local Origin/header guard cannot close that
 * gap — a non-browser client controls those headers, and same-origin is not
 * identity. If this server is reachable beyond loopback, untrusted clients
 * can change settings and ask it to contact private/tailnet endpoints; that
 * needs independent access restriction (firewall, reverse-proxy auth, or a
 * loopback-only bind), not an unrelated auth scheme added here.
 */
export async function POST() {
	const endpoint = normalizeSearchEndpoint(effectiveSettings().agent.search?.endpoint ?? "");
	if (!endpoint) {
		return Response.json({ ok: false, error: "Set a SearXNG endpoint URL first." }, { status: 400 });
	}
	try {
		const result = await testSearxngConnection(endpoint);
		return Response.json(result, { status: result.ok ? 200 : 502 });
	} catch {
		return Response.json({ ok: false, error: "SearXNG connection test failed." }, { status: 502 });
	}
}
