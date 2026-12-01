/**
 * The search engines' server composition (search port + model slots wave,
 * 2026-09-20): search adapters behind the core port
 * (core/search.ts) + the live-engine resolution the settings UI and the
 * agent-layer tool both read.
 *
 * Owner decisions (2026-09-20) baked in:
 *  - NO default engine: an engine is live iff its key is present (auth
 *    store or env — env wins, keyed via server/keys.ts keyValue).
 *  - Setting a key is ALL the user does — auto-detection: explicit
 *    agent.search.engine pins the preference (when several keys are
 *    present the order is Tavily → Brave → Exa → Firecrawl → Ollama);
 *    without a pin, the first keyed engine wins.
 *  - An explicit choice does NOT silently fall back to another engine:
 *    engine pinned but its key missing = honestly unavailable (reason
 *    says so) — no guessing what the user meant.
 *
 * The adapters are injected dependencies (fetch-shaped) so the agent-layer
 * tool depends on the PORT only and tests never touch the network.
 */

import { SEARCH_ENGINES, normalizeSearchEndpoint, type SearchEngineId, type SearchHit, type SearchProvider, type SearchStatus } from "../core/search.ts";
import { keyValue } from "./keys.ts";
import { effectiveSettings } from "./stores.ts";

/** The wire-callable shape the adapters close over (tests inject a stub). */
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const SEARXNG_TIMEOUT_MS = 30_000;
/** Bound the JSON body before parsing: a search page should never be huge,
 *  and an untrusted/private instance must not be able to exhaust memory. */
const MAX_SEARXNG_RESPONSE_BYTES = 2 * 1024 * 1024;
/** Bound the result rows the adapter maps, regardless of `count`. */
const MAX_SEARXNG_RESULTS = 20;
/** Bound one mapped row so a hostile instance cannot turn a title or URL into
 *  an unbounded tool result. Overlong URLs are dropped rather than truncated
 *  (a truncated URL is not a usable source); titles are clipped. */
const MAX_SEARCH_TITLE_CHARS = 300;
const MAX_SEARCH_URL_CHARS = 2_048;
/** Bound the whole SearXNG payload after per-row limits are applied. */
const MAX_SEARXNG_AGGREGATE_CHARS = 32 * 1024;

/** A SearXNG failure whose message is already safe to show. Raw fetch/stream
 *  exceptions are replaced so response bodies, credentials or injected error
 *  text cannot reach the agent or the settings route. */
class SearxngError extends Error {}

/** Release a response body we will not read (early non-OK, redirect, declared
 *  oversize). Cancellation is initiated but never awaited: a broken body must
 *  not keep the error path pending, and attaching the catch keeps a rejecting
 *  cancel from becoming an unhandled rejection. */
function cancelResponseBody(response: Response): void {
	try {
		const cancellation = response.body?.cancel();
		void cancellation?.catch(() => {});
	} catch {
		/* already consumed or closed */
	}
}

/** Read a response body with a hard byte ceiling. */
async function readBoundedText(response: Response, maxBytes: number, label: string): Promise<string> {
	const declared = Number(response.headers.get("content-length") ?? 0);
	if (declared > maxBytes) {
		cancelResponseBody(response);
		throw new SearxngError(`${label} search API response is too large`);
	}
	const reader = response.body?.getReader();
	if (!reader) return "";
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		total += value.byteLength;
		if (total > maxBytes) {
			// Fire-and-forget: a nonresolving/rejecting cancel must not delay
			// the oversize error or create an unhandled rejection.
			try {
				const cancellation = reader.cancel();
				void cancellation.catch(() => {});
			} catch {
				/* already closed */
			}
			throw new SearxngError(`${label} search API response is too large`);
		}
		chunks.push(value);
	}
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(merged);
}

/** A SearXNG instance's base URL plus the JSON search route. The endpoint was
 *  validated/normalized at the settings seam; this function still refuses to
 *  emit anything but http(s) to keep a stale record from degrading. */
function searxngSearchUrl(endpoint: string, query: string, count: number): string {
	const normalized = normalizeSearchEndpoint(endpoint);
	if (!normalized) throw new SearxngError("SearXNG search API has an invalid endpoint");
	const base = new URL(normalized);
	const basePath = base.pathname.replace(/\/+$/, "");
	const url = new URL(`${base.origin}${basePath}/search`);
	url.searchParams.set("q", query);
	url.searchParams.set("format", "json");
	url.searchParams.set("pageno", "1");
	// Deliberately no `safesearch` parameter: an instance's own default wins.
	// The adapter must not weaken or guess a policy on the admin's behalf.
	// SearXNG has no result-count parameter; the caller's count is enforced
	// after parsing so the request stays a normal instance query.
	void count;
	return url.toString();
}

/** SearXNG: GET <configured endpoint>/search?q=…&format=json. The endpoint is
 *  explicit admin configuration (private/tailnet hosts allowed by choice),
 *  never model-supplied. Redirects are refused (and their bodies released),
 *  URL credentials are rejected at the settings seam, and response bytes,
 *  result rows, titles, URLs, snippets, aggregate size and time are bounded.
 *  The instance's own safesearch default is left untouched. Errors never echo
 *  the response body, the endpoint, or a raw fetch/stream exception. */
export function searxngProvider(endpoint: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "searxng",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = searxngSearchUrl(endpoint, query, count);
			let resp: Response;
			try {
				resp = await fetchFn(url, {
					headers: { accept: "application/json" },
					redirect: "manual",
					signal: AbortSignal.timeout(SEARXNG_TIMEOUT_MS),
				});
			} catch {
				throw new SearxngError("SearXNG search API request failed");
			}
			if (!resp.ok) {
				cancelResponseBody(resp);
				if (resp.status >= 300 && resp.status < 400) {
					throw new SearxngError(`SearXNG search API ${resp.status}: redirects are not followed`);
				}
				throw new SearxngError(`SearXNG search API ${resp.status}`);
			}
			let text: string;
			try {
				text = await readBoundedText(resp, MAX_SEARXNG_RESPONSE_BYTES, "SearXNG");
			} catch (err) {
				if (err instanceof SearxngError) throw err;
				throw new SearxngError("SearXNG search API response could not be read");
			}
			let data: unknown;
			try {
				data = JSON.parse(text);
			} catch {
				throw new SearxngError("SearXNG search API returned an invalid response");
			}
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new SearxngError("SearXNG search API returned an invalid response");
			}
			const limit = Math.min(MAX_SEARXNG_RESULTS, Math.max(1, Math.floor(count)));
			const hits: SearchHit[] = [];
			let aggregate = 0;
			for (const result of (data as { results: unknown[] }).results) {
				if (hits.length >= limit) break;
				if (!result || typeof result !== "object") continue;
				const row = result as { title?: unknown; url?: unknown; content?: unknown };
				const [hit] = searxngHit(row.title, row.url, row.content);
				if (!hit) continue;
				const size = hit.title.length + hit.url.length + hit.snippet.length;
				if (aggregate + size > MAX_SEARXNG_AGGREGATE_CHARS) break;
				aggregate += size;
				hits.push(hit);
			}
			return hits;
		},
	};
}

/** The settings/UI connection test: one tiny query through the exact adapter
 *  path. Returns a sanitized result; never throws into the route. */
export async function testSearxngConnection(
	endpoint: string,
	fetchFn: FetchLike = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		await searxngProvider(endpoint, fetchFn).search("connection test", 1);
		return { ok: true };
	} catch (err) {
		return { ok: false, error: err instanceof SearxngError ? err.message : "SearXNG connection test failed" };
	}
}

/** Tavily: POST https://api.tavily.com/search — Bearer auth in the
 *  Authorization header (the current documented scheme; the legacy
 *  api_key-in-body form is retired), query + max_results (0–20) in the
 *  JSON body. VERIFIED against docs.tavily.com's OpenAPI, 2026-09-20:
 *  response {results: [{title, url, content, score, …}]}, errors
 *  {detail: {error}}. */
export function tavilyProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "tavily",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.tavily.com/search", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${apiKey}`,
				},
				body: JSON.stringify({ query, max_results: Math.min(count, 20) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) {
				const body = await resp.text();
				// Their error body is {detail: {error: "…"}} — surface the
				// message when present, else the raw slice.
				let detail = body.slice(0, 200);
				try {
					const parsed = JSON.parse(body) as { detail?: { error?: string } };
					if (parsed.detail?.error) detail = parsed.detail.error.slice(0, 200);
				} catch {
					/* keep the raw slice */
				}
				throw new Error(`Tavily search API ${resp.status}: ${detail}`);
			}
			const data = (await resp.json()) as {
				results?: Array<{ title?: string; url?: string; content?: string }>;
			};
			return (data.results ?? [])
				.filter((r) => typeof r.url === "string" && r.url)
				.map((r) => ({
					title: r.title ?? r.url ?? "",
					url: r.url ?? "",
					snippet: (r.content ?? "").replace(/\n/g, " ").slice(0, 500),
				}));
		},
	};
}

/** Brave: GET https://api.search.brave.com/res/v1/web/search with the
 *  key in the X-Subscription-Token header. VERIFIED against Brave's
 *  dashboard docs, 2026-09-20: count max 20; response
 *  {web: {results: [{title, url, description, …}]}}. */
export function braveProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "brave",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = new URL("https://api.search.brave.com/res/v1/web/search");
			url.searchParams.set("q", query);
			url.searchParams.set("count", String(Math.min(count, 20)));
			const resp = await fetchFn(url.toString(), {
				headers: {
					accept: "application/json",
					"x-subscription-token": apiKey,
				},
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) {
				const body = await resp.text();
				throw new Error(`Brave search API ${resp.status}: ${body.slice(0, 200)}`);
			}
			const data = (await resp.json()) as {
				web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
			};
			return (data.web?.results ?? [])
				.filter((r) => typeof r.url === "string" && r.url)
				.map((r) => ({
					title: r.title ?? r.url ?? "",
					url: r.url ?? "",
					snippet: (r.description ?? "").replace(/\n/g, " ").slice(0, 500),
				}));
		},
	};
}

/** Invalid JSON must not echo provider response bodies into tool results. */
async function searchJson(response: Response, label: string): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		throw new Error(`${label} search API returned an invalid response`);
	}
}

/** Exa's Search API returns highlights when requested. Its result snippets
 * are normalized to the same bounded, provider-neutral shape as the other
 * adapters. Do not expose error bodies, which may contain credentials. */
export function exaProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "exa",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.exa.ai/search", {
				method: "POST",
				headers: { "content-type": "application/json", "x-api-key": apiKey },
				body: JSON.stringify({ query, type: "auto", numResults: Math.min(100, Math.max(1, Math.floor(count))), contents: { highlights: true } }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Exa search API ${resp.status}`);
			const data = await searchJson(resp, "Exa");
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new Error("Exa search API returned an invalid response");
			}
			return (data as { results: unknown[] }).results.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; highlights?: unknown; text?: unknown };
				if (typeof row.url !== "string" || !row.url.trim()) return [];
				try {
					const protocol = new URL(row.url).protocol;
					if (protocol !== "http:" && protocol !== "https:") return [];
				} catch { return []; }
				const highlights = Array.isArray(row.highlights) ? row.highlights.filter((v): v is string => typeof v === "string").join(" ") : "";
				const snippet = highlights || (typeof row.text === "string" ? row.text : "");
				return [{ title: typeof row.title === "string" && row.title ? row.title : row.url, url: row.url, snippet: snippet.replace(/\s+/g, " ").trim().slice(0, 500) }];
			});
		},
	};
}

/** Firecrawl's v2 search API: no scrapeOptions, so web_fetch still owns
 *  page bodies. Wire shape checked against the official 2026-11-03 snapshot;
 *  live account access and pricing are not inferred from configuration. */
export function firecrawlProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "firecrawl",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://api.firecrawl.dev/v2/search", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${apiKey}`,
				},
				body: JSON.stringify({ query, limit: Math.min(100, Math.max(1, Math.floor(count))) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Firecrawl search API ${resp.status}`);
			const data = await searchJson(resp, "Firecrawl");
			if (!data || typeof data !== "object" || (data as { success?: unknown }).success !== true) {
				throw new Error("Firecrawl search API returned an invalid response");
			}
			const payload = (data as { data?: unknown }).data;
			if (!payload || typeof payload !== "object" || !Array.isArray((payload as { web?: unknown }).web)) {
				throw new Error("Firecrawl search API returned an invalid response");
			}
			return (payload as { web: unknown[] }).web.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; description?: unknown };
				return searchHit(row.title, row.url, row.description);
			});
		},
	};
}

/** Hosted search only, adapted from chiranjivsethi's PR #81 (a216fa8).
 *  No local model URL, model registration, or provider-backed page fetch. */
export function ollamaProvider(apiKey: string, fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "ollama",
		async search(query: string, count: number): Promise<SearchHit[]> {
			const resp = await fetchFn("https://ollama.com/api/web_search", {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
				body: JSON.stringify({ query, max_results: Math.min(10, Math.max(1, Math.floor(count))) }),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`Ollama search API ${resp.status}`);
			const data = await searchJson(resp, "Ollama");
			if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
				throw new Error("Ollama search API returned an invalid response");
			}
			return (data as { results: unknown[] }).results.flatMap((result): SearchHit[] => {
				if (!result || typeof result !== "object") return [];
				const row = result as { title?: unknown; url?: unknown; content?: unknown };
				return searchHit(row.title, row.url, row.content);
			});
		},
	};
}

/** Match Exa's bounded result contract for the other new adapters. */
function searchHit(title: unknown, url: unknown, snippet: unknown): SearchHit[] {
	if (typeof url !== "string" || !url.trim()) return [];
	try {
		const protocol = new URL(url).protocol;
		if (protocol !== "http:" && protocol !== "https:") return [];
	} catch { return []; }
	return [{
		title: typeof title === "string" && title ? title : url,
		url,
		snippet: typeof snippet === "string" ? snippet.replace(/\s+/g, " ").trim().slice(0, 500) : "",
	}];
}

/** The SearXNG mapping adds its own row bounds on top of the shared contract.
 *  Other engines keep their prior behavior: only this adapter clips titles and
 *  drops overlong URLs (a truncated URL is not a usable source). */
function searxngHit(title: unknown, url: unknown, snippet: unknown): SearchHit[] {
	if (typeof url !== "string" || url.length > MAX_SEARCH_URL_CHARS) return [];
	const [hit] = searchHit(title, url, snippet);
	if (!hit) return [];
	return [{ ...hit, title: hit.title.slice(0, MAX_SEARCH_TITLE_CHARS) }];
}

/** The engine's key (env-or-file; env wins) — null when the engine is
 *  not keyed, which by owner decision means NOT LIVE. SearXNG has no key. */
function engineKey(id: SearchEngineId): string | null {
	const envVar = SEARCH_ENGINES.find((e) => e.id === id)?.envVar;
	const value = envVar ? keyValue(envVar) : undefined;
	return value ? value : null;
}

/** Whether an engine is configured. Keyed engines need their key; SearXNG
 *  needs its explicit endpoint URL. */
function engineConfigured(id: SearchEngineId, keys: Partial<Record<SearchEngineId, string | undefined>>, endpoint: string | null | undefined): boolean {
	if (id === "searxng") return Boolean(normalizeSearchEndpoint(endpoint ?? ""));
	return Boolean(keys[id]);
}

/** Every engine's live key, read fresh (the resolver's input). */
function engineKeys(): Partial<Record<SearchEngineId, string>> {
	const keys: Partial<Record<SearchEngineId, string>> = {};
	for (const { id } of SEARCH_ENGINES) {
		const key = engineKey(id);
		if (key) keys[id] = key;
	}
	return keys;
}

/** Resolve the search state PURELY from the given pins (testable): the
 *  explicit engine (if pinned) wins but must be configured; absent pin →
 *  first configured engine in preference order. Never throws. SearXNG is
 *  keyless and configured by `endpoint`; it stays last so adding it does not
 *  change existing precedence. */
export function resolveSearchEngineFor(
	pinned: SearchEngineId | undefined,
	/** Per-engine live keys (absent engine = absent property is fine). */
	keys: Partial<Record<SearchEngineId, string | undefined>>,
	/** The explicit SearXNG base URL, when configured. */
	endpoint?: string | null,
): SearchStatus & { key: string | null } {
	if (pinned) {
		if (!engineConfigured(pinned, keys, endpoint)) {
			const reason = pinned === "searxng"
				? `search engine is set to "searxng" but its endpoint URL is missing — set the SearXNG URL`
				: `search engine is set to "${pinned}" but its API key is missing — set the ${SEARCH_ENGINES.find((e) => e.id === pinned)?.envVar} key`;
			return { available: false, engine: null, reason, key: null };
		}
		const key = pinned === "searxng" ? null : keys[pinned] ?? null;
		return {
			available: true,
			engine: pinned,
			reason: pinned === "searxng" ? "search engine: searxng (chosen, configured endpoint)" : `search engine: ${pinned} (chosen)`,
			key,
		};
	}
	for (const { id } of SEARCH_ENGINES) {
		if (!engineConfigured(id, keys, endpoint)) continue;
		const key = id === "searxng" ? null : keys[id] ?? null;
		return {
			available: true,
			engine: id,
			reason: id === "searxng" ? "search engine: searxng (auto, configured endpoint)" : `search engine: ${id} (auto)`,
			key,
		};
	}
	return {
		available: false,
		engine: null,
		reason: "no search engine configured — set a Tavily, Brave, Exa, Firecrawl, or Ollama search API key, or a SearXNG endpoint URL",
		key: null,
	};
}

/** The live SearXNG endpoint (normalized settings value, or null). */
function searchEndpoint(): string | null {
	return normalizeSearchEndpoint(effectiveSettings().agent.search?.endpoint ?? "");
}

/** The live search state (the honest availability signal): reads the
 *  settings record's pin/endpoint + the auth store fresh each call, so a key
 *  or endpoint saved mid-session activates on the next check (no restart). */
export function searchStatus(): SearchStatus {
	const { available, engine, reason } = resolveSearchEngineFor(
		effectiveSettings().agent.search?.engine,
		engineKeys(),
		searchEndpoint(),
	);
	return { available, engine, reason };
}

/** Search status only — research itself remains available without a key. */
export function searchAvailable(): boolean {
	return searchStatus().available;
}

/** The LIVE adapter, or null when unavailable. Composed fresh each call —
 *  the tool layer (Teacher stream) calls this once per search, so key
 *  rotations take effect immediately. */
export function searchProvider(): SearchProvider | null {
	const endpoint = searchEndpoint();
	const resolved = resolveSearchEngineFor(effectiveSettings().agent.search?.engine, engineKeys(), endpoint);
	if (!resolved.available) return null;
	if (resolved.engine === "searxng") return endpoint ? searxngProvider(endpoint) : null;
	if (!resolved.key) return null;
	switch (resolved.engine) {
		case "tavily":
			return tavilyProvider(resolved.key);
		case "brave":
			return braveProvider(resolved.key);
		case "exa":
			return exaProvider(resolved.key);
		case "firecrawl":
			return firecrawlProvider(resolved.key);
		case "ollama":
			return ollamaProvider(resolved.key);
		default:
			return null;
	}
}
