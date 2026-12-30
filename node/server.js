"use strict";
// Aspire MCP server for Aspire 12.5: stdio, plain Node, no dependencies.
const readline = require("node:readline");
const { Bridge } = require("./bridge.js");
const files = require("./files.js");
const { editTool, renameTools, organizeTools, FIELDS } = require("./toolwrite.js");

const bridge = new Bridge({ port: Number(process.env.ASPIRE_MCP_PORT || 8765) });
// Quotes a JS string as a Lua literal; Lua 5.2 has no \u escapes, so write bytes as \ddd.
const luaStr = (s) => '"' + [...Buffer.from(String(s), "utf8")].map((b) =>
  b >= 32 && b < 127 && b !== 34 && b !== 92 ? String.fromCharCode(b) : "\\" + String(b).padStart(3, "0")).join("") + '"';

const JOB_INFO = `local job = VectricJob()
if not job.Exists then return "no job open" end
local out = {}
for _, k in ipairs({ "Name", "InMM", "XLength", "YLength" }) do
  local ok, v = pcall(function() return job[k] end)
  out[#out + 1] = k .. "=" .. tostring(ok and v)
end
local lm = job.LayerManager
local pos = lm:GetHeadPosition()
while pos ~= nil do
  local layer; layer, pos = lm:GetNext(pos)
  local n, p = 0, layer:GetHeadPosition()
  while p ~= nil do local o; o, p = layer:GetNext(p); n = n + 1 end
  out[#out + 1] = "layer " .. tostring(layer.Name) .. ": " .. n .. " objects"
end
return table.concat(out, "\\n")`;
const importCode = (file, job) => `local job = VectricJob()
if not job.Exists then error("no job open") end
if tostring(job.Name) ~= ${luaStr(job)} then error("the open job is '" .. tostring(job.Name) .. "', nothing imported") end
local r = job:ImportDxfDwg(${luaStr(file)})
job:Refresh2DView()
return tostring(r)`;

const str = (description) => ({ type: "string", description });
const num = (description) => ({ type: "number", description });
const RO = { readOnlyHint: true };
const tools = {
  aspire_connect: {
    description: "Open the link to Aspire and wait for the user to click Gadget > mcp_bridge in Aspire 12.5. Tell the user to click BEFORE calling this. Aspire's window is frozen while linked: call aspire_release as soon as you are done. The link also closes by itself after 5 idle minutes.",
    props: { wait_seconds: num("How long to wait for the click (default 60, max 300). The link stays open for a later click.") },
    run: async (a) => {
      const ok = await bridge.connect(Math.min(Math.max(a.wait_seconds ?? 60, 1), 300) * 1000);
      return { ...bridge.status(), hint: ok ? "Check job_info before changing anything." : "No click yet. Still listening; ask the user, then call again." };
    },
  },
  aspire_status: { description: "Whether Aspire is linked right now.", ro: true, run: () => bridge.status() },
  aspire_release: {
    description: "Close the link and give Aspire's window back to the user.",
    run: () => { bridge.release(); return bridge.status(); },
  },
  job_info: { description: "Open job: name (empty if never saved), size, layers and object counts.", ro: true, run: () => bridge.run(JOB_INFO) },
  run_lua: {
    description: "Run a Lua 5.2 chunk inside Aspire; use `return x` for output. Can change or save the open job, so check job_info first and never touch a real job unless the user asked for that job.",
    props: { code: str("Lua source"), timeout_seconds: num("Default 60, max 600") }, need: ["code"],
    run: (a) => bridge.run(a.code, Math.min(Math.max(a.timeout_seconds ?? 60, 1), 600) * 1000),
  },
  import_vectors: {
    description: "Import a DXF/DWG file into the open job. Refuses if the open job's name is not job_name.",
    props: { path: str("Full Windows path"), job_name: str("Expected Name from job_info; empty string for a never-saved job") }, need: ["path", "job_name"],
    run: (a) => bridge.run(importCode(a.path, a.job_name)),
  },
  list_tools: {
    description: "Cutting tools in Aspire's tool database, with feeds per machine and material. Unit and type codes are raw database values.", ro: true,
    props: { query: str("Optional text filter, e.g. a group, machine or material name") }, run: (a) => files.listTools(a.query),
  },
  edit_tool: {
    description: "Permanently change cutting values of one tool in Aspire's database. Call first without apply to preview from/to values, show them to the user, and set apply=true only after the user agreed to exactly those values. Aspire must be closed to apply. A dated backup is kept next to the database. Values use the units already stored for that tool.",
    props: { tool_id: str("tool_id from list_tools"), machine: { type: ["string", "null"], description: "Machine name exactly as in cutting_data, or null" }, material: { type: ["string", "null"], description: "Material name exactly as in cutting_data, or null" },
      changes: { type: "object", properties: Object.fromEntries(FIELDS.map((f) => [f, { type: "number" }])), additionalProperties: false }, apply: { type: "boolean", description: "Default false: preview only" } },
    need: ["tool_id"],
    run: (a) => editTool({ file: files.TOOL_DB, tool_id: a.tool_id, machine: a.machine, material: a.material, changes: a.changes, apply: a.apply === true }),
  },
  rename_tools: {
    description: "Permanently rename tools in Aspire's database. Call first without apply for a preview, show it to the user, and set apply=true only after the user agreed to those names. Aspire must be closed to apply. A dated backup is kept.",
    props: { renames: { type: "array", items: { type: "object", properties: { tool_id: str("tool_id from list_tools"), name: str("New name") }, required: ["tool_id", "name"] } }, apply: { type: "boolean", description: "Default false: preview only" } },
    run: (a) => renameTools({ file: files.TOOL_DB, renames: a.renames, apply: a.apply === true }),
  },
  organize_tools: {
    description: "Permanently rearrange one top-level tool group into ordered subgroups and name its tools. Every tool of the group must be listed once. Same rules as rename_tools: preview, user agreement, Aspire closed, backup kept.",
    props: { group: str("Top-level group name"), layout: { type: "array", items: { type: "object", properties: { name: str("Subgroup name"), tools: { type: "array", items: { type: "object", properties: { tool_id: str("tool_id"), name: str("Tool name") }, required: ["tool_id", "name"] } } }, required: ["name", "tools"] } }, apply: { type: "boolean", description: "Default false: preview only" } }, need: ["group"],
    run: (a) => organizeTools({ file: files.TOOL_DB, group: a.group, layout: a.layout, apply: a.apply === true }),
  },
  list_postprocessors: { description: "Installed post processors (My_PostP holds the user's own).", ro: true, run: files.listPosts },
  read_postprocessor: { description: "Text of one post processor file.", ro: true, props: { name: str("File name") }, need: ["name"], run: (a) => files.readPost(a.name) },
  list_clipart: { description: "Clipart files matching a text.", ro: true, props: { query: str("Optional filter"), limit: num("Default 100") }, run: (a) => files.listClipart(a.query, a.limit) },
  search_lua_api: { description: "Search Aspire's Lua class and method names. Heuristic list recovered from Aspire 8.5; it can be wrong or incomplete.", ro: true, props: { query: str("Text") }, need: ["query"], run: (a) => files.searchApi(a.query) },
};

async function call({ name, arguments: args = {} }) {
  const tool = Object.hasOwn(tools, name) && tools[name];
  const reply = (v, isError = false) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 1) }], isError });
  if (!tool) return reply("unknown tool: " + name, true);
  const missing = (tool.need || []).filter((k) => typeof args[k] !== "string");
  if (missing.length) return reply("missing: " + missing.join(", "), true);
  try {
    const r = await tool.run(args);
    return r && typeof r.ok === "boolean" ? reply(r.output || "(no output)", !r.ok) : reply(r);
  } catch (e) { return reply(e.code === "EADDRINUSE" ? "Another Claude session is already linked to Aspire; release it there first." : String(e.message || e), true); }
}
const methods = {
  initialize: (p) => ({ protocolVersion: p?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "aspire", version: "0.2.0" } }),
  ping: () => ({}),
  "tools/list": () => ({ tools: Object.entries(tools).map(([name, t]) => ({
    name, description: t.description, inputSchema: { type: "object", properties: t.props || {}, required: t.need || [] },
    ...(t.ro && { annotations: RO }) })) }),
  "tools/call": call,
};
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: "parse error" } }); return; }
  if (m.id === undefined || !m.method) return; // notification
  if (!Object.hasOwn(methods, m.method)) { send({ id: m.id, error: { code: -32601, message: "method not found" } }); return; }
  try { send({ id: m.id, result: await methods[m.method](m.params) }); }
  catch (e) { send({ id: m.id, error: { code: -32603, message: String(e.message || e) } }); }
});
rl.on("close", () => { bridge.release(); process.exit(0); });
