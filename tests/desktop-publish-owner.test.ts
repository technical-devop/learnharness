/** Desktop updater must point at the fork, never upstream. Offline regression. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml") as { load(source: string): Record<string, any> };
const config = yaml.load(readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8"));

describe("desktop publish owner", () => {
	it("points the GitHub update feed at the technical-devop fork", () => {
		assert.equal(config.publish?.[0]?.provider, "github");
		assert.equal(config.publish?.[0]?.owner, "technical-devop");
		assert.equal(config.publish?.[0]?.repo, "learnharness");
	});
});
