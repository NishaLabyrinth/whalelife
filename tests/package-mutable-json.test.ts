/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_MUTABLE_JSON_BYTES, mergeMutableJson, mutableJsonPaths, validateMutableJson } from "../core/package-mutable-json.ts";

const path = "prefs/options.json";
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
function merge(old: unknown, local: unknown, next: unknown) {
  return JSON.parse(mergeMutableJson(bytes(old), bytes(local), bytes(next), path).toString("utf8"));
}

test("mutable JSON paths are optional, bounded, exact relative names", () => {
  assert.deepEqual(mutableJsonPaths(undefined), []);
  assert.deepEqual(mutableJsonPaths([]), []);
  const names = ["gm-settings.json", "game-settings.json", "prefs/A_1.extra.json"];
  assert.deepEqual(mutableJsonPaths(names), names);
  assert.notEqual(mutableJsonPaths(names), names);
  const longest = "prefs/" + "x".repeat(245) + ".json";
  const many = Array.from({length: 32}, (_, i) => i + ".json");
  assert.deepEqual(mutableJsonPaths([longest]), [longest]);
  assert.deepEqual(mutableJsonPaths(many), many);
  for (const invalid of [null, false, 1, path, {}, [null], [1], new Array(1), [...many, path], [longest + "x.json"],
    [path, path], [path, "prefs/Options.json"], [path, "Prefs/b.json"], [path, path + "/child.json"]])
    assert.throws(() => mutableJsonPaths(invalid), /mutableJson/);
});

test("mutable JSON cannot target ambiguous names, persistent data, children, manifests or executables", () => {
  for (const name of ["", ".", ".json", "a..b.json", "a.json.", "a .json", "/prefs.json", "a//a.json",
    "../a.json", "a/./a.json", "a/../a.json", "a\\a.json", "C:/a.json", "https://host/file.json",
    "a:stream.json", "a*.json", "a?.json", "[ab].json", "a\0.json", "%2e%2e/a.json", "prefs./a.json",
    "NUL.json", "com1/a.json", "tmp~1/a.json", ".env.json", "prefs/.git/prefs.json", ".prefs.json",
    "SUB/game/a.json", "lib/node_modules/a.json", "data/a.json", "config/a.json", "Settings.json", "CONFIG.JSON",
    "package.json", "lib/Package-Lock.json", "npm-shrinkwrap.json", "plugin.json", "tsconfig.build.json",
    "jsconfig.json", "manifest.json", "BUILD.json", "index.json", "index.ts", "main.js.json", "app.cmd.json",
    "plugins/worker.exe", "app.json.mjs", "plugin.yaml", "other.jsonl"])
    assert.throws(() => mutableJsonPaths([name]), /mutableJson/, name);
});

test("three-way merge adopts new defaults, keeps edits and fills in nested fields", () => {
  const old = { choice: "first", hint: true, detail: 2, behavior: 1, clock: { phase: "night", weather: "rain" } };
  const local = { ...old, hint: false, detail: 1, clock: { weather: "snow", phase: "night" }, custom: 0 };
  const next = { ...old, choice: "second", behavior: 2, detail: 3,
    clock: { phase: "day", weather: "wind", zone: "local" }, world: "new", picks: { new: "second" } };
  assert.deepEqual(merge(old, local, next), { ...next, hint: false, detail: 1, custom: 0, clock: { ...next.clock, weather: "snow" } });
  assert.deepEqual(merge({}, { nested: { enabled: false } }, { nested: { enabled: true, size: 10 } }),
    { nested: { enabled: false, size: 10 } });
});

test("a locally added field survives its first appearance in the defaults", () => {
  const old = { scenario: "first" };
  const local = { ...old, world: "village", worldPicks: { village: "local" } };
  const next = { scenario: "second", world: "station", worldPicks: { station: "second" } };
  assert.deepEqual(merge(old, local, next), {
    scenario: "second", world: "village", worldPicks: { station: "second", village: "local" },
  });
});

test("user keys shadowing object properties remain own JSON fields", () => {
  const custom = JSON.parse('{"__proto__":{"user":true},"toString":0,"constructor":{"prototype":"text"}}');
  const result = merge({}, custom, { extra: true });
  assert.deepEqual(result, { ...custom, extra: true });
  assert.equal(result.user, undefined);
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
});

test("arrays are atomic, null is a value, and deleted fields stay absent", () => {
  const old = { unchanged: [{ a: 1, b: 2 }], edited: [1], clear: true, removed: 1, gone: {}, nil: null };
  const local = { ...old, unchanged: [{ b: 2, a: 1 }], edited: [2], clear: undefined, nil: undefined, extra: null };
  const next = { unchanged: [], edited: [1, 3], clear: false, nil: null };
  assert.deepEqual(merge(old, local, next), { unchanged: [], edited: [2], extra: null });
  assert.deepEqual(merge({ count: 2 }, { count: 2 }, { count: { limit: 10 } }), { count: { limit: 10 } });
});

test("unchanged results retain exact source bytes, including numeric spelling and formatting", () => {
  const old = Buffer.from('{"v":1.0, "label":"x:y"}'), local = Buffer.from('{"label":"x:y", "v":1e0}');
  const next = Buffer.from('{ "v": 2 }\r\n');
  assert.deepEqual(mergeMutableJson(old, local, next, path), next);
  const edited = Buffer.from('{ "v": 0.0010, "label": "💡" }\n');
  assert.deepEqual(mergeMutableJson(old, edited, old, path), edited);
  validateMutableJson(bytes({ label: '"sentinel": 1e999', number: 0.1, small: 1e-20 }), path);
});

function safeFailure(error: Error) {
  assert.ok(error.message.includes(path));
  assert.doesNotMatch(error.message, /PRIVATE/);
  return true;
}

test("upstream removal of edited values and incompatible types stop the merge without exposing keys or values", () => {
  const old = { nested: { PRIVATE_KEY: "default" } }, local = { nested: { PRIVATE_KEY: "PRIVATE_VALUE" } };
  for (const next of [{}, { nested: {} }, { nested: [] }, { nested: { PRIVATE_KEY: 1 } }, { nested: { PRIVATE_KEY: null } }])
    assert.throws(() => merge(old, local, next), safeFailure);
  assert.throws(() => merge({}, { new: [] }, { new: {} }), safeFailure);
});

test("invalid input cannot bypass validation in any position or disclose JSON contents", () => {
  const bad = ["", "[]", "null", "false", '"PRIVATE_VALUE"', '{"a":"PRIVATE_VALUE",}', '{"PRIVATE_KEY":',
    '{"a":{"b":1,"\\u0062":2}}', '{"a":1e999}', '{"a":9007199254740993}', '{"a":0.10000000000000001}',
    '{"a":1e-500}', '{"a":-0}', '{"a":' + "[".repeat(100) + "]".repeat(100) + "}"].map(v => Buffer.from(v));
  bad.push(Buffer.concat([Buffer.from('{"PRIVATE_KEY":"'), Buffer.from([0xff]), Buffer.from('"}')]));
  const good = bytes({});
  for (const invalid of bad) {
    assert.throws(() => validateMutableJson(invalid, path), safeFailure);
    assert.throws(() => mergeMutableJson(invalid, good, good, path), safeFailure);
    assert.throws(() => mergeMutableJson(good, invalid, good, path), safeFailure);
    assert.throws(() => mergeMutableJson(good, good, invalid, path), safeFailure);
  }
});

test("input and combined output limits apply to UTF-8 bytes", () => {
  const full = bytes({ a: "é".repeat((MAX_MUTABLE_JSON_BYTES - 8) / 2) });
  assert.equal(full.length, MAX_MUTABLE_JSON_BYTES);
  validateMutableJson(full, path);
  assert.throws(() => validateMutableJson(Buffer.concat([full, Buffer.from(" ")]), path), safeFailure);
  assert.throws(() => mergeMutableJson(bytes({}), full, bytes({ extra: 1 }), path), safeFailure);
});
