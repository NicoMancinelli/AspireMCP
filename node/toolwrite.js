"use strict";
// Permanent edits to tool names and cutting values in Aspire's tool database.
// Works on a temporary copy, verifies it, keeps a dated backup, then swaps it in.
const fs = require("node:fs"), path = require("node:path");
const { execFileSync } = require("node:child_process");

const FIELDS = ["feed_rate", "plunge_rate", "spindle_speed", "stepdown", "stepover"];

function aspireRunning() {
  const out = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
  return /^"[^"]*(aspire|vcarve)[^"]*\.exe"/im.test(out);
}
function snapshot(db) { // every row of every table, to prove nothing else changed
  const out = new Map();
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all())
    db.prepare(`SELECT rowid AS rid_, * FROM "${name}"`).all().forEach((r) => out.set(name + "#" + r.rid_, JSON.stringify(r)));
  return out;
}
// edit(db) makes the changes and returns { touched: [changed rows], added: [new rows], result }.
function safely({ file, apply = false, isRunning = aspireRunning }, edit) {
  const { DatabaseSync } = require("node:sqlite");
  if (apply && isRunning()) throw new Error("Aspire is open. The user must close it first; nothing was changed.");
  if (fs.existsSync(file + "-wal") || fs.existsSync(file + "-journal")) throw new Error("the database has unfinished writes; open and close Aspire, then retry");

  const original = fs.readFileSync(file);
  const work = file + ".claude-tmp";
  const usePath = apply ? work : path.join(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "aspire-edit-")), "t.vtdb");
  let db;
  try {
    fs.writeFileSync(usePath, original);
    db = new DatabaseSync(usePath);
    const before = snapshot(db);
    const { touched, added = [], result } = edit(db);
    const after = snapshot(db);
    const diff = [...after].filter(([k, v]) => before.get(k) !== v).map(([k]) => k);
    if (after.size !== before.size + added.length || added.some((k) => before.has(k) || !after.has(k)) || diff.some((k) => !touched.includes(k) && !added.includes(k))) throw new Error("unexpected extra changes; nothing saved");
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw new Error("integrity check failed; nothing saved");
    db.close(); db = null;
    if (fs.existsSync(usePath + "-wal")) throw new Error("the edited copy is incomplete; nothing saved");
    if (!apply) return { applied: false, changes: result };
    if (isRunning() || !fs.readFileSync(file).equals(original)) throw new Error("Aspire was opened or the database changed meanwhile; nothing saved");
    const backup = file + ".backup-" + new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
    fs.renameSync(work, file);
    return { applied: true, changes: result, backup };
  } finally {
    db?.close();
    if (apply) fs.rmSync(work, { force: true }); else fs.rmSync(path.dirname(usePath), { recursive: true, force: true });
  }
}
function editTool({ tool_id, machine, material, changes, ...opts }) {
  const keys = Object.keys(changes || {});
  const bad = keys.filter((k) => !FIELDS.includes(k));
  if (!keys.length || bad.length) throw new Error("changes must use only: " + FIELDS.join(", "));
  for (const k of keys) {
    const v = changes[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new Error(k + " must be a number above 0");
    if (k === "spindle_speed" && !Number.isInteger(v)) throw new Error("spindle_speed must be a whole number");
  }
  return safely(opts, (db) => {
    const rows = db.prepare(`SELECT c.*, c.rowid AS rid_ FROM tool_entity e JOIN tool_cutting_data c ON c.id = e.tool_cutting_data_id
      LEFT JOIN machine mc ON mc.id = e.machine_id LEFT JOIN material mt ON mt.id = e.material_id
      WHERE e.tool_geometry_id = ? AND mc.name IS ? AND mt.name IS ?`).all(tool_id, machine ?? null, material ?? null);
    if (rows.length !== 1) throw new Error(`expected one matching tool entry, found ${rows.length}`);
    const row = rows[0];
    if (db.prepare("SELECT count(*) AS n FROM tool_entity WHERE tool_cutting_data_id = ?").get(row.id).n !== 1) throw new Error("these values are shared by several tools; not changed");
    db.prepare(`UPDATE tool_cutting_data SET ${keys.map((k) => k + " = ?").join(", ")} WHERE id = ?`).run(...keys.map((k) => changes[k]), row.id);
    return { touched: ["tool_cutting_data#" + row.rid_], result: Object.fromEntries(keys.map((k) => [k, { from: row[k], to: changes[k] }])) };
  });
}
// name_format holds either a template with {fields} or, as in Vectric's own form tools, plain text.
function renameTools({ renames, ...opts }) {
  if (!Array.isArray(renames) || !renames.length) throw new Error("renames must list at least one tool");
  for (const { name } of renames)
    if (typeof name !== "string" || !/^[^{}\x00-\x1f]{1,60}$/.test(name) || name !== name.trim()) throw new Error("a name must be 1-60 characters, without { } or outer spaces");
  if (new Set(renames.map((x) => x.name.toLowerCase())).size !== renames.length) throw new Error("two tools would get the same name");
  return safely(opts, (db) => {
    const touched = [], result = [];
    for (const { tool_id, name } of renames) {
      const row = db.prepare("SELECT rowid AS rid_, name_format FROM tool_geometry WHERE id = ?").get(tool_id);
      if (!row) throw new Error("tool not found: " + tool_id);
      db.prepare("UPDATE tool_geometry SET name_format = ? WHERE id = ?").run(name, tool_id);
      touched.push("tool_geometry#" + row.rid_); result.push({ from: row.name_format, to: name });
    }
    return { touched, result };
  });
}
// Lays out one top-level group as the given subgroups, in order, renaming tools on the way.
// Every tool of the group must be listed exactly once, so none can get lost.
function organizeTools({ group, layout, ...opts }) {
  const flat = (layout || []).flatMap((g) => g.tools);
  for (const n of [...(layout || []), ...flat].map((x) => x.name))
    if (typeof n !== "string" || !/^[^{}\x00-\x1f]{1,60}$/.test(n) || n !== n.trim()) throw new Error("bad name: " + n);
  return safely(opts, (db) => {
    const roots = db.prepare("SELECT id FROM tool_tree_entry WHERE parent_group_id IS NULL AND tool_geometry_id IS NULL AND name = ?").all(group);
    if (roots.length !== 1) throw new Error("group not found: " + group);
    const kids = db.prepare("SELECT rowid AS rid_, * FROM tool_tree_entry WHERE parent_group_id = ? ORDER BY sibling_order");
    const subs = kids.all(roots[0].id), entries = subs.flatMap((g) => kids.all(g.id));
    if (subs.some((g) => g.tool_geometry_id) || entries.some((e) => !e.tool_geometry_id)) throw new Error("only a group / subgroup / tool layout is supported");
    const have = entries.map((e) => e.tool_geometry_id).sort(), want = flat.map((t) => t.tool_id).sort();
    if (JSON.stringify(have) !== JSON.stringify(want)) throw new Error("the layout must list every tool of the group exactly once");
    if (layout.length < subs.length) throw new Error("the layout has fewer subgroups than now; removing groups is not supported");
    const touched = [], added = [];
    layout.forEach((g, i) => {
      let id = subs[i]?.id;
      if (id) {
        db.prepare("UPDATE tool_tree_entry SET name = ?, sibling_order = ? WHERE id = ?").run(g.name, i, id);
        touched.push("tool_tree_entry#" + subs[i].rid_);
      } else {
        id = require("node:crypto").randomUUID();
        const ins = db.prepare("INSERT INTO tool_tree_entry (id, parent_group_id, sibling_order, tool_geometry_id, name, notes, expanded) VALUES (?, ?, ?, NULL, ?, '', 1)").run(id, roots[0].id, i, g.name);
        added.push("tool_tree_entry#" + ins.lastInsertRowid);
      }
      g.tools.forEach((t, j) => {
        const e = entries.find((x) => x.tool_geometry_id === t.tool_id);
        db.prepare("UPDATE tool_tree_entry SET parent_group_id = ?, sibling_order = ? WHERE id = ?").run(id, j, e.id);
        db.prepare("UPDATE tool_geometry SET name_format = ? WHERE id = ?").run(t.name, t.tool_id);
        touched.push("tool_tree_entry#" + e.rid_, "tool_geometry#" + db.prepare("SELECT rowid AS r FROM tool_geometry WHERE id = ?").get(t.tool_id).r);
      });
    });
    return { touched, added, result: layout.map((g) => g.name + ": " + g.tools.map((t) => t.name).join(", ")) };
  });
}
module.exports = { editTool, renameTools, organizeTools, aspireRunning, FIELDS };
