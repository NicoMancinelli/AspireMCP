"use strict";
// Read-only access to Aspire's files on disk (no running Aspire needed).
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");

const VERSION = process.env.ASPIRE_VERSION || "12.5";
const DATA = process.env.ASPIRE_DATA_DIR || path.join(process.env.ProgramData || "C:\\ProgramData", "Vectric", "Aspire", "V" + VERSION);
const SHARED = path.join(process.env.PUBLIC || "C:\\Users\\Public", "Documents", "Vectric Files");

const ls = (d, recursive = false) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive }).map(String) : []);

function listPosts() {
  return ["My_PostP", "PostP"].flatMap((folder) =>
    ls(path.join(DATA, folder), true).filter((f) => /\.pp$/i.test(f)).map((f) => ({ name: path.basename(f), folder: path.join(folder, path.dirname(f)) })));
}
function readPost(name) {
  const hit = listPosts().find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (!hit) throw new Error("post processor not found: " + name);
  return fs.readFileSync(path.join(DATA, hit.folder, hit.name), "latin1");
}
function listClipart(query = "", limit = 100) {
  const root = path.join(SHARED, "Clipart"), q = query.toLowerCase();
  if (!fs.existsSync(root)) return { total: 0, files: [] };
  const all = fs.readdirSync(root, { recursive: true }).map(String)
    .filter((f) => /\.(vclipp|v3m|crv|crv3d)$/i.test(f) && f.toLowerCase().includes(q)).sort();
  return { root, total: all.length, files: all.slice(0, limit) };
}
// Works on a temporary copy so Aspire's own database is never opened.
function listTools(query = "") {
  const { DatabaseSync } = require("node:sqlite");
  const src = path.join(DATA, "ToolDatabase", "tools.vtdb");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aspire-tools-"));
  let db;
  try {
    const copy = path.join(tmp, "tools.vtdb");
    fs.copyFileSync(src, copy);
    if (fs.existsSync(src + "-wal")) fs.copyFileSync(src + "-wal", copy + "-wal");
    db = new DatabaseSync(copy);
    const tree = db.prepare("SELECT id, parent_group_id, tool_geometry_id, name FROM tool_tree_entry").all();
    const byId = new Map(tree.map((t) => [t.id, t]));
    const group = (t) => {
      const parts = [];
      for (let p = byId.get(t.parent_group_id); p && parts.length < 20; p = byId.get(p.parent_group_id)) parts.unshift(p.name);
      return parts.join(" / ");
    };
    const geo = db.prepare(`SELECT id, name_format, tool_type, units, diameter, included_angle, flat_diameter,
      tip_radius, num_flutes, flute_length, notes FROM tool_geometry WHERE id = ?`);
    const cut = db.prepare(`SELECT mc.name AS machine, mt.name AS material, c.tool_number, c.feed_rate, c.plunge_rate, c.rate_units,
      c.spindle_speed, c.stepdown, c.stepover, c.length_units FROM tool_entity e
      JOIN tool_cutting_data c ON c.id = e.tool_cutting_data_id
      LEFT JOIN machine mc ON mc.id = e.machine_id LEFT JOIN material mt ON mt.id = e.material_id
      WHERE e.tool_geometry_id = ?`);
    const q = query.toLowerCase();
    return tree.filter((t) => t.tool_geometry_id).map((t) => {
      const g = { ...geo.get(t.tool_geometry_id) };
      const id = g.id; delete g.id;
      for (const k of Object.keys(g)) if (g[k] === null || g[k] === "") delete g[k];
      return { tool_id: id, group: group(t), name: t.name || undefined, ...g, cutting_data: cut.all(id).map((r) => ({ ...r })) };
    }).filter((t) => !q || JSON.stringify(t).toLowerCase().includes(q));
  } finally {
    db?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
function searchApi(query) {
  const cat = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "aspire_mcp", "data", "lua_api_catalog.json"), "utf8")).classes;
  const q = query.toLowerCase();
  return Object.entries(cat).flatMap(([cls, methods]) => {
    const all = cls.toLowerCase().includes(q), hits = all ? methods : methods.filter((m) => m.toLowerCase().includes(q));
    return all || hits.length ? [{ class: cls, methods: hits }] : [];
  }).slice(0, 40);
}
module.exports = { TOOL_DB: path.join(DATA, "ToolDatabase", "tools.vtdb"), DATA, listPosts, readPost, listClipart, listTools, searchApi };
