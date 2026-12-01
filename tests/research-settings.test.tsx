import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AgentSection, composeSearchEndpoint, composeSearchEngine } from "../components/settings/agent-section.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { AgentSettings } from "../src/core/index.ts";
import { SEARCH_ENGINES } from "../src/core/search.ts";
import { installModalDom } from "./modal-dom.ts";

it("composeSearchEngine keeps the SearXNG endpoint on every engine switch", () => {
	const endpoint = "https://searxng.example.org/base";
	const searx = { search: { engine: "searxng" as const, endpoint } };
	assert.deepEqual(composeSearchEngine(searx, "brave").search, { engine: "brave", endpoint });
	assert.deepEqual(composeSearchEngine(searx, null).search, { endpoint }, "Automatic clears the pin but not the endpoint");
	assert.deepEqual(composeSearchEngine({ search: { engine: "brave" } }, null).search, undefined, "no endpoint = no stray search section");
	assert.deepEqual(composeSearchEndpoint(searx, "https://searxng.example.org/next/").search, {
		engine: "searxng",
		endpoint: "https://searxng.example.org/next",
	});
	assert.deepEqual(composeSearchEndpoint(searx, "").search, { engine: "searxng" }, "empty endpoint clears only the URL");
});

it("keyless settings keep Research interactive while search-engine setup retains its own disabled state", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const reason = "No search engine is configured.";
	const bodies: Record<string, unknown> = {
		"/api/search": { available: false, engine: null, reason },
		"/api/keys": { keys: SEARCH_ENGINES.filter(({ envVar }) => envVar !== null).map(({ envVar }) => ({ id: envVar!, present: false })) },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [], practice: [] },
	};
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => {
			assert.ok(url in bodies, `unexpected request: ${url}`);
			return new Response(JSON.stringify(bodies[url]));
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let written: AgentSettings | undefined;
	try {
		await act(async () => {
			root.render(<InteractionLayersProvider><AgentSection
				agent={{ tools: { research: true } }}
				models={undefined}
				graph={undefined}
				compaction={undefined}
				onSectionChange={(next) => { written = next; return true; }}
				onModelsChange={() => {}}
				onCompactionChange={() => true}
			/></InteractionLayersProvider>);
		});
		const row = document.querySelector<HTMLElement>('[data-testid="tool-row-research"]')!;
		const toggle = row.querySelector<HTMLButtonElement>('[data-testid="toggle-tool-research"]')!;
		assert.ok(toggle);
		assert.equal(toggle.hasAttribute("disabled"), false);
		assert.equal(toggle.getAttribute("aria-checked"), "true");
		assert.ok(!row.className.includes("opacity-40"));
		assert.ok(!row.textContent?.includes(reason), "search setup hint is no longer a research-disable hint");
		act(() => { toggle.click(); });
		assert.equal(written?.tools?.research, false, "the keyless toggle emits the same stored boolean");
		const engine = document.querySelector<HTMLButtonElement>('[data-testid="search-engine-trigger"]')!;
		assert.equal(engine.hasAttribute("disabled"), false, "the keyless SearXNG option must remain reachable");
		const engineRow = document.querySelector<HTMLElement>('[data-testid="search-engine-row"]')!;
		assert.ok(engineRow.className.includes("opacity-40"), "an unconfigured search row still reads as dimmed");
		assert.ok(engineRow.textContent?.includes(reason));
	} finally {
		act(() => { root.unmount(); });
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});

for (const { id, label, envVar } of SEARCH_ENGINES.filter((engine) => engine.envVar !== null)) {
it(`a ${label}-only key enables the engine menu and selecting ${label} saves the pin`, async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const bodies: Record<string, unknown> = {
		"/api/search": { available: true, engine: id, reason: `search engine: ${id} (auto)` },
		"/api/keys": { keys: [{ id: envVar!, present: true }] },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [], practice: [] },
	};
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		CustomEvent: dom.window.CustomEvent,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string) => new Response(JSON.stringify(bodies[url])),
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	let written: AgentSettings | undefined;
	try {
		await act(async () => root.render(<InteractionLayersProvider><AgentSection agent={undefined} models={undefined} graph={undefined} compaction={undefined}
			onSectionChange={(next) => { written = next; return true; }} onModelsChange={() => {}} onCompactionChange={() => true} /></InteractionLayersProvider>));
		const trigger = document.querySelector<HTMLButtonElement>('[data-testid="search-engine-trigger"]')!;
		assert.ok(!trigger.hasAttribute("disabled"));
		await act(async () => trigger.click());
		const optionIds = [...document.querySelectorAll('[data-testid^="engine-option-"]')].map((row) => row.getAttribute("data-testid"));
		assert.deepEqual(optionIds, ["engine-option-auto", ...SEARCH_ENGINES.map(({ id }) => `engine-option-${id}`)]);
		const option = document.querySelector<HTMLButtonElement>(`[data-testid="engine-option-${id}"]`);
		assert.ok(option);
		assert.ok(option.textContent?.includes(label));
		assert.match(option.textContent ?? "", /key/);
		act(() => option.click());
		assert.deepEqual(written?.search, { engine: id });
		await act(async () => trigger.click());
		const auto = document.querySelector<HTMLButtonElement>('[data-testid="engine-option-auto"]')!;
		assert.ok(auto);
		act(() => auto.click());
		assert.equal(written?.search, undefined, "Automatic clears the explicit pin");
	} finally {
		act(() => root.unmount());
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});
}

it("SearXNG is configured by an explicit endpoint and its connection test reports a clear status", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const endpoint = "https://searxng.example.org";
	const reason = "search engine: searxng (chosen, configured endpoint)";
	const bodies: Record<string, unknown> = {
		"/api/search": { available: true, engine: "searxng", reason },
		"/api/keys": { keys: SEARCH_ENGINES.map(({ envVar }) => ({ id: envVar ?? "searxng", present: false })) },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [], practice: [] },
	};
	let posted = 0;
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		CustomEvent: dom.window.CustomEvent,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/search" && init?.method === "POST") {
				posted++;
				return new Response(JSON.stringify({ ok: true }));
			}
			return new Response(JSON.stringify(bodies[url] ?? {}));
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	let written: AgentSettings | undefined;
	try {
		await act(async () => root.render(<InteractionLayersProvider><AgentSection
			agent={{ search: { engine: "searxng", endpoint } }} models={undefined} graph={undefined} compaction={undefined}
			onSectionChange={(next) => { written = next; return true; }} onModelsChange={() => {}} onCompactionChange={() => true}
		/></InteractionLayersProvider>));
		const row = document.querySelector<HTMLElement>('[data-testid="search-engine-row"]')!;
		assert.ok(!row.className.includes("opacity-40"), "a configured endpoint keeps the row active without a key");
		assert.ok(row.textContent?.includes(reason));
		const input = document.querySelector<HTMLInputElement>('[data-testid="search-endpoint-input"]')!;
		assert.equal(input.value, endpoint);
		const controls = document.querySelector<HTMLElement>('[data-testid="search-endpoint-controls"]')!;
		assert.ok(controls.className.includes("flex-wrap"), "the endpoint row wraps instead of forcing horizontal overflow");
		assert.ok(input.className.includes("min-w-0") && input.className.includes("flex-1"), "the endpoint input shrinks inside the narrow settings column");
		const testButton = document.querySelector<HTMLButtonElement>('[data-testid="search-endpoint-test"]')!;
		assert.equal(testButton.hasAttribute("disabled"), false);
		await act(async () => testButton.click());
		assert.equal(posted, 1);
		assert.match(document.querySelector('[data-testid="search-endpoint-status"]')?.textContent ?? "", /Connection OK/);

		const trigger = document.querySelector<HTMLButtonElement>('[data-testid="search-engine-trigger"]')!;
		await act(async () => trigger.click());
		const searxngOption = document.querySelector<HTMLButtonElement>('[data-testid="engine-option-searxng"]');
		assert.ok(searxngOption);
		assert.match(searxngOption.textContent ?? "", /URL/);
		const braveOption = document.querySelector<HTMLButtonElement>('[data-testid="engine-option-brave"]');
		assert.ok(braveOption);
		act(() => braveOption.click());
		assert.deepEqual(written?.search, { engine: "brave", endpoint }, "switching to Brave preserves the SearXNG endpoint");
	} finally {
		act(() => root.unmount());
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});

it("fences SearXNG connection-test results by request identity, endpoint/engine changes and unmount", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 1280, innerHeight: 800 });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const bodies: Record<string, unknown> = {
		"/api/search": { available: true, engine: "searxng", reason: "search engine: searxng (chosen, configured endpoint)" },
		"/api/keys": { keys: SEARCH_ENGINES.map(({ envVar }) => ({ id: envVar ?? "searxng", present: false })) },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [], practice: [] },
	};
	type Pending = { resolve: (response: Response) => void; signal?: AbortSignal };
	const pending: Pending[] = [];
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		CustomEvent: dom.window.CustomEvent,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: (url: string, init?: RequestInit) => {
			if (url === "/api/search" && init?.method === "POST") {
				return new Promise<Response>((resolve) => pending.push({ resolve, signal: init.signal ?? undefined }));
			}
			return Promise.resolve(new Response(JSON.stringify(bodies[url] ?? {})));
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	const render = (search: { engine: "searxng" | "brave"; endpoint: string }) => (
		<InteractionLayersProvider><AgentSection
			agent={{ search }} models={undefined} graph={undefined} compaction={undefined}
			onSectionChange={() => true} onModelsChange={() => {}} onCompactionChange={() => true}
		/></InteractionLayersProvider>
	);
	const status = () => document.querySelector('[data-testid="search-endpoint-status"]')?.textContent ?? "";
	const button = () => document.querySelector<HTMLButtonElement>('[data-testid="search-endpoint-test"]')!;
	const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
	const one = "https://searxng.example.org/one";
	const two = "https://searxng.example.org/two";
	let unmounted = false;
	try {
		await act(async () => root.render(render({ engine: "searxng", endpoint: one })));
		act(() => { button().click(); });
		assert.equal(pending.length, 1);
		assert.equal(button().textContent, "Testing…");

		await act(async () => root.render(render({ engine: "searxng", endpoint: two })));
		assert.equal(pending[0]!.signal?.aborted, true, "an endpoint change aborts the in-flight test");

		act(() => { button().click(); });
		assert.equal(pending.length, 2, "a second test starts while the first is still unsettled");
		pending[0]!.resolve(new Response(JSON.stringify({ ok: true })));
		await flush();
		assert.equal(status(), "", "a stale success after an endpoint change is ignored");

		pending[1]!.resolve(new Response(JSON.stringify({ ok: false, error: "Connection test failed." }), { status: 502 }));
		await flush();
		assert.match(status(), /Connection test failed/, "only the current request's deferred failure is shown");

		act(() => { button().click(); });
		const enginePending = pending[pending.length - 1]!;
		await act(async () => root.render(render({ engine: "brave", endpoint: two })));
		assert.equal(enginePending.signal?.aborted, true, "an engine change aborts the in-flight test");
		enginePending.resolve(new Response(JSON.stringify({ ok: true })));
		await flush();
		assert.equal(document.querySelector('[data-testid="search-endpoint-status"]'), null, "a stale result is hidden with the SearXNG row");

		await act(async () => root.render(render({ engine: "searxng", endpoint: two })));
		act(() => { button().click(); });
		const unmountPending = pending[pending.length - 1]!;
		assert.equal(unmountPending.signal?.aborted, false);
		await act(async () => root.unmount());
		unmounted = true;
		assert.equal(unmountPending.signal?.aborted, true, "unmount aborts the in-flight test");
		unmountPending.resolve(new Response(JSON.stringify({ ok: true })));
		await flush();
	} finally {
		if (!unmounted) act(() => root.unmount());
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
});

type SearchTestPending = { resolve: (response: Response) => void; signal?: AbortSignal };

/** One AgentSection mount with a controllable POST /api/search, so the
 *  connection-test request identity can be observed across edits. */
async function withSearchTestFixture(
	post: (init?: RequestInit) => Promise<Response>,
	engine: "searxng" | "brave",
	run: (fixture: {
		render: (endpoint: string) => Promise<void>;
		input: () => HTMLInputElement;
		button: () => HTMLButtonElement;
		status: () => string | null;
		endpointError: () => string | null;
		clickTest: () => Promise<void>;
		edit: (value: string) => Promise<void>;
		blur: (value: string) => Promise<void>;
		flush: () => Promise<void>;
		writes: AgentSettings[];
	}) => Promise<void>,
	commit: (next: AgentSettings) => boolean | Promise<boolean> = () => true,
) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.assign(dom.window, { innerWidth: 375, innerHeight: 720 });
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const globals = globalThis as Record<string, unknown>;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const bodies: Record<string, unknown> = {
		"/api/search": { available: true, engine, reason: `search engine: ${engine} (chosen, configured endpoint)` },
		"/api/keys": { keys: SEARCH_ENGINES.map(({ envVar }) => ({ id: envVar ?? "searxng", present: false })) },
		"/api/models": { models: [], slots: { strong: null, cheap: null, vision: null } },
		"/api/settings/prompts": { prober: [], teacher: [], practice: [] },
	};
	for (const [key, value] of Object.entries({
		window: dom.window,
		document: dom.document,
		navigator: globals.navigator ?? { userAgent: "", platform: "" },
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		CustomEvent: dom.window.CustomEvent,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
		cancelAnimationFrame: (id: number) => clearTimeout(id),
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: (url: string, init?: RequestInit) => {
			if (url === "/api/search" && init?.method === "POST") return post(init);
			return Promise.resolve(new Response(JSON.stringify(bodies[url] ?? {})));
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const restoreModalDom = installModalDom(dom);
	const root = createRoot(document.getElementById("root")!);
	const writes: AgentSettings[] = [];
	const render = async (endpoint: string) => {
		await act(async () => root.render(
			<InteractionLayersProvider><AgentSection
				agent={{ search: { engine, endpoint } }} models={undefined} graph={undefined} compaction={undefined}
				onSectionChange={(next) => { writes.push(next); return commit(next); }}
				onModelsChange={() => {}} onCompactionChange={() => true}
			/></InteractionLayersProvider>,
		));
	};
	const input = () => document.querySelector<HTMLInputElement>('[data-testid="search-endpoint-input"]')!;
	const button = () => document.querySelector<HTMLButtonElement>('[data-testid="search-endpoint-test"]')!;
	const status = () => document.querySelector('[data-testid="search-endpoint-status"]')?.textContent ?? null;
	const endpointError = () => document.querySelector('[data-testid="search-endpoint-error"]')?.textContent ?? null;
	const clickTest = async () => act(async () => { button().click(); });
	const edit = async (value: string) => act(async () => {
		const field = input();
		field.focus();
		field.value = value;
		field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	const blur = async (value: string) => {
		await edit(value);
		await act(async () => { input().dispatchEvent(new dom.window.Event("focusout", { bubbles: true })); });
	};
	const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
	try {
		await run({ render, input, button, status, endpointError, clickTest, edit, blur, flush, writes });
	} finally {
		await act(async () => { root.unmount(); });
		restoreModalDom();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete globals[key];
		}
	}
}

it("editing the SearXNG endpoint clears a stale 503 immediately and fences the pending result", async () => {
	const pending: SearchTestPending[] = [];
	await withSearchTestFixture(
		(init) => new Promise<Response>((resolve) => pending.push({ resolve, signal: init?.signal ?? undefined })),
		"searxng",
		async (f) => {
			await f.render("https://searxng.example.org/one");
			await f.clickTest();
			assert.equal(pending.length, 1);
			assert.equal(f.button().textContent, "Testing…");
			pending[0]!.resolve(new Response(JSON.stringify({ error: "Search endpoint returned HTTP 503." }), { status: 503 }));
			await f.flush();
			assert.match(f.status() ?? "", /503/, "the failure is shown while the endpoint is unchanged");

			await f.edit("https://searxng.example.org/two");
			assert.equal(f.status(), null, "editing hides the stale 503 before it is committed");
			assert.equal(f.button().textContent, "Test connection", "the idle button returns immediately");
			assert.equal(f.button().hasAttribute("disabled"), true, "a dirty draft cannot test the old stored endpoint");

			await f.render("https://searxng.example.org/two");
			assert.equal(f.button().hasAttribute("disabled"), false, "the committed endpoint re-enables the test");
			await f.clickTest();
			assert.equal(pending.length, 2, "a fresh request starts after the save");
			await f.edit("https://searxng.example.org/three");
			assert.equal(pending[1]!.signal?.aborted, true, "editing again aborts the in-flight request");
			assert.equal(f.status(), null);
			assert.equal(f.button().hasAttribute("disabled"), true);
			pending[1]!.resolve(new Response(JSON.stringify({ ok: true })));
			await f.flush();
			assert.equal(f.status(), null, "a stale completion cannot repaint the row");

			await f.render("https://searxng.example.org/three");
			assert.equal(f.button().hasAttribute("disabled"), false);
			await f.clickTest();
			assert.equal(pending.length, 3);
			pending[2]!.resolve(new Response(JSON.stringify({ ok: true })));
			await f.flush();
			assert.equal(f.status(), "Connection OK.", "the newer request still reports its own result");
		},
	);
});

it("rejecting a credentialed endpoint URL clears the previous test result and never writes it", async () => {
	const pending: SearchTestPending[] = [];
	await withSearchTestFixture(
		(init) => new Promise<Response>((resolve) => pending.push({ resolve, signal: init?.signal ?? undefined })),
		"searxng",
		async (f) => {
			await f.render("https://searxng.example.org");
			await f.clickTest();
			pending[0]!.resolve(new Response(JSON.stringify({ ok: true })));
			await f.flush();
			assert.equal(f.status(), "Connection OK.");
			const before = f.writes.length;

			await f.blur("https://user:secret@searxng.example.org");
			assert.equal(f.status(), null, "the stale success is cleared on edit/rejection");
			assert.equal(f.button().hasAttribute("disabled"), true, "an invalid draft cannot test the stored endpoint");
			assert.match(f.endpointError() ?? "", /credentials/);
			assert.equal(f.writes.length, before, "a credentialed URL is rejected without an endpoint write");
			assert.equal(f.input().value, "https://user:secret@searxng.example.org", "the rejected draft stays for correction");
		},
	);
});

it("the connection test follows the visible draft: dirty disables it, reverts re-enable it, and a failed save keeps it fenced", async () => {
	const pending: SearchTestPending[] = [];
	const base = "https://searxng.example.org/base";
	const next = "https://searxng.example.org/next";
	await withSearchTestFixture(
		(init) => new Promise<Response>((resolve) => pending.push({ resolve, signal: init?.signal ?? undefined })),
		"searxng",
		async (f) => {
			await f.render(base);
			assert.equal(f.button().hasAttribute("disabled"), false);

			await f.edit(next);
			assert.equal(f.button().hasAttribute("disabled"), true, "an uncommitted valid draft is not testable");
			await f.edit(` ${base} `);
			assert.equal(f.button().hasAttribute("disabled"), false, "reverting to the stored value re-enables the test");

			await f.blur(next);
			assert.equal(f.writes.length, 1, "the draft commit was attempted");
			assert.equal(f.button().hasAttribute("disabled"), true, "a failed save leaves the visible draft non-testable");

			await f.render(next);
			assert.equal(f.button().hasAttribute("disabled"), false, "the successfully committed value re-enables the test");

			await f.clickTest();
			assert.equal(pending.length, 1);
			await f.edit("https://searxng.example.org/other");
			assert.equal(pending[0]!.signal?.aborted, true, "a dirty edit aborts the in-flight request");
			assert.equal(f.button().hasAttribute("disabled"), true);
			await f.edit(next);
			assert.equal(f.button().hasAttribute("disabled"), false, "reverting after an aborted request re-enables the test");
			pending[0]!.resolve(new Response(JSON.stringify({ ok: true })));
			await f.flush();
			assert.equal(f.status(), null, "the aborted request cannot repaint the row");

			await f.clickTest();
			assert.equal(pending.length, 2);
			pending[1]!.resolve(new Response(JSON.stringify({ ok: true })));
			await f.flush();
			assert.equal(f.status(), "Connection OK.");
		},
		() => false,
	);
});
