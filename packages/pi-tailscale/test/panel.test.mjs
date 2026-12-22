import assert from "node:assert/strict";
import { test } from "node:test";
import { completions, deviceRows, homeRows, prefKeys } from "../src/panel.ts";

test("command completions include help without inserting the description", () => {
	for (const prefix of ["", "core ", "settings ", "settings shields-up "]) {
		const rows = completions(prefix);
		assert.ok(rows.length > 1);
		for (const { label, value, description } of rows) {
			assert.equal(value, label);
			assert.ok(value.startsWith(prefix) && description.length > 8);
		}
	}
	assert.deepEqual(completions("settings accept-dns o").map(r => r.value), ["settings accept-dns on", "settings accept-dns off"]);
});

test("dashboard shows only supported actions, including off when a core is missing", () => {
	assert.deepEqual(homeRows(undefined, false).map(r => r.id), ["core install", "core"]);
	assert.equal(homeRows(undefined, true)[0].id, "off");
	const legacy = { state: "Running", exits: [], ready: false };
	assert.ok(!homeRows(legacy, true).some(r => prefKeys.includes(r.id) || r.id === "devices"));
	const s = { ...legacy, online: 2, settings: { "accept-dns": true, "shields-up": true, "exit-node-allow-lan-access": false } };
	const rows = homeRows(s, true);
	assert.match(rows[0].value, /Blocked/);
	assert.match(rows.find(r => r.id === "devices").value, /2/);
	assert.deepEqual(rows.filter(r => prefKeys.includes(r.id)).map(r => r.value), ["● On", "● On", "○ Off"]);
});

test("peer labels cannot inject terminal controls and unavailable exits stay visible", () => {
	const rows = deviceRows([
		{ id: "b", name: "backup", online: false, exit: true },
		{ id: "a", name: "\x1b[31moffice\r\n", ip: "100.64.0.2", os: "linux\u202e", online: true, exit: true },
	], "a");
	assert.equal(rows[0].label, "✓ office");
	assert.equal(rows[0].value, "100.64.0.2 · linux");
	assert.doesNotMatch(rows[0].help, /[\p{Cc}\p{Cf}]/u);
	assert.ok(rows[1].inactive);
});
