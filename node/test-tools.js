"use strict";
// Runs on a small invented database, so no Aspire and no real data are needed.
const test = require("node:test"), assert = require("node:assert"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "aspire-test-")), dir = path.join(root, "ToolDatabase"), file = path.join(dir, "tools.vtdb");
fs.mkdirSync(dir);
const db = new DatabaseSync(file); // only the columns the server uses
db.exec(`CREATE TABLE tool_geometry (id TEXT PRIMARY KEY, name_format TEXT NOT NULL, tool_type INTEGER, units INTEGER, diameter REAL,
    included_angle REAL, flat_diameter REAL, tip_radius REAL, num_flutes INTEGER, flute_length REAL, notes TEXT);
  CREATE TABLE tool_cutting_data (id TEXT PRIMARY KEY, tool_number INTEGER, feed_rate REAL, plunge_rate REAL, rate_units INTEGER,
    spindle_speed INTEGER, stepdown REAL, stepover REAL, length_units INTEGER);
  CREATE TABLE machine (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE material (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE tool_entity (id TEXT PRIMARY KEY, material_id TEXT, machine_id TEXT, tool_geometry_id TEXT, tool_cutting_data_id TEXT);
  CREATE TABLE tool_tree_entry (id TEXT PRIMARY KEY, parent_group_id TEXT, sibling_order INTEGER, tool_geometry_id TEXT, name TEXT, notes TEXT, expanded INTEGER);
  INSERT INTO machine VALUES ('m', 'Test Router'); INSERT INTO material VALUES ('s', 'Stone');
  INSERT INTO tool_tree_entry VALUES ('g', NULL, 0, NULL, 'Stone Tools', '', 1), ('g1', 'g', 0, NULL, 'Mills', '', 1), ('g2', 'g', 1, NULL, 'V-Bits', '', 1);`);
[["a", 1, 3, null], ["b", 1, 6, null], ["c", 1, 12, null], ["d", 3, 10, 30], ["e", 3, 10, 60], ["f", 3, 10, 90]].forEach(([id, type, dia, angle], i) => {
  db.prepare("INSERT INTO tool_geometry VALUES (?, ?, ?, 0, ?, ?, NULL, NULL, 2, 20, '')").run(id, "Tool {Diameter} " + id, type, dia, angle);
  db.prepare("INSERT INTO tool_cutting_data VALUES (?, 1, 200, 200, 1, 6000, 1, 0.5, 0)").run("c" + id);
  db.prepare("INSERT INTO tool_entity VALUES (?, 's', 'm', ?, ?)").run("e" + id, id, "c" + id);
  db.prepare("INSERT INTO tool_tree_entry VALUES (?, ?, ?, ?, '', '', 0)").run("t" + id, i < 3 ? "g1" : "g2", i % 3, id);
});
db.close();
process.env.ASPIRE_DATA_DIR = root; // before files.js reads it
const files = require("./files.js"), { editTool, renameTools, organizeTools, aspireRunning } = require("./toolwrite.js");
const orig = fs.readFileSync(file);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const t = files.listTools("Stone Tools").find((x) => x.included_angle === 30 && x.tool_type === 3);
const base = { file, tool_id: t.tool_id, machine: "Test Router", material: "Stone", isRunning: () => false };
const same = () => fs.readFileSync(file).equals(orig);

test("preview changes nothing", () => {
  const r = editTool({ ...base, changes: { spindle_speed: 1234 } });
  assert.equal(r.applied, false); assert.equal(r.changes.spindle_speed.to, 1234); assert.ok(same());
});
test("refusals leave the file alone", () => {
  for (const o of [{ changes: { diameter: 3 } }, { changes: {} }, { changes: { feed_rate: -1 } }, { changes: { spindle_speed: 1.5 } },
    { changes: { feed_rate: 1 }, material: "Nope" }, { changes: { feed_rate: 1 }, isRunning: () => true }])
    assert.throws(() => editTool({ ...base, apply: true, ...o }));
  assert.ok(same()); assert.deepEqual(fs.readdirSync(dir), ["tools.vtdb"]);
});
test("apply, backup, restore", () => {
  const r = editTool({ ...base, changes: { spindle_speed: 1234, feed_rate: 210.5 }, apply: true });
  assert.ok(r.applied); assert.ok(fs.readFileSync(r.backup).equals(orig));
  const again = editTool({ ...base, changes: { spindle_speed: 1 } });
  assert.equal(again.changes.spindle_speed.from, 1234);
  assert.equal(fs.readdirSync(dir).length, 2);
  fs.copyFileSync(r.backup, file); assert.ok(same());
});
test("rename", () => {
  const opt = { file, isRunning: () => false };
  assert.throws(() => renameTools({ ...opt, apply: true, renames: [{ tool_id: t.tool_id, name: "V{30}" }] }));
  assert.throws(() => renameTools({ ...opt, apply: true, renames: [{ tool_id: t.tool_id, name: "ok" }, { tool_id: "nope", name: "x" }] }));
  assert.ok(same());
  const r = renameTools({ ...opt, apply: true, renames: [{ tool_id: t.tool_id, name: "V30" }] });
  assert.equal(r.changes[0].from, t.name_format);
  fs.copyFileSync(r.backup, file); assert.ok(same());
});
test("organize", () => {
  const mine = files.listTools("Stone Tools").filter((x) => x.group.startsWith("Stone Tools")).map((x, i) => ({ tool_id: x.tool_id, name: "T" + i }));
  const opt = { file, isRunning: () => false, apply: true, group: "Stone Tools" };
  assert.throws(() => organizeTools({ ...opt, layout: [{ name: "A", tools: mine.slice(1) }, { name: "B", tools: [] }] }), /exactly once/);
  assert.ok(same());
  const r = organizeTools({ ...opt, layout: [{ name: "A", tools: mine.slice(0, 2) }, { name: "B", tools: mine.slice(2, 5) }, { name: "C", tools: mine.slice(5) }] });
  assert.equal(r.changes.length, 3);
  fs.copyFileSync(r.backup, file); assert.ok(same());
});
test("sees running programs", { skip: process.platform !== "win32" }, () => assert.equal(typeof aspireRunning(), "boolean"));
