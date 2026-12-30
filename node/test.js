"use strict";
const test = require("node:test"), assert = require("node:assert"), net = require("node:net"), path = require("node:path");
const { spawn } = require("node:child_process");
const { Bridge } = require("./bridge.js");

function gadget(port, answer) { // speaks the gadget's side of the protocol
  const s = net.connect(port, "127.0.0.1"); let b = Buffer.alloc(0);
  s.on("error", () => {});
  s.on("data", (d) => {
    b = Buffer.concat([b, d]);
    for (let i; (i = b.indexOf(10)) >= 0;) {
      const n = +b.subarray(0, i); if (b.length < i + 1 + n) return;
      const r = answer(b.subarray(i + 1, i + 1 + n).toString()); b = b.subarray(i + 1 + n);
      if (r !== null) s.write(`OK ${Buffer.byteLength(r)}\n${r}`);
    }
  });
  return s;
}
const closed = (s) => new Promise((r) => s.on("close", r));

test("round trip, order, utf8, then release frees the gadget and the port", async () => {
  const b = new Bridge({ port: 0 }); await b.listen();
  const g = gadget(b.port, (c) => "è:" + c), end = closed(g);
  assert.equal(await b.connect(2000), true);
  const r = await Promise.all([b.run("a"), b.run("bò")]);
  assert.deepEqual(r.map((x) => x.output), ["è:a", "è:bò"]);
  b.release(); await end;
  assert.equal(b.status().listening, false);
});
test("timeout closes the socket so Aspire unfreezes", async () => {
  const b = new Bridge({ port: 0 }); await b.listen();
  const end = closed(gadget(b.port, () => null)); await b.connect(2000);
  assert.equal((await b.run("x", 100)).ok, false); await end;
  assert.equal(b.connected, false); b.release();
});
test("gadget vanishing mid-command, idle release, no click", async () => {
  const b = new Bridge({ port: 0, idleMs: 300 }); await b.listen();
  const g = gadget(b.port, () => { g.destroy(); return null; }); await b.connect(2000);
  assert.equal((await b.run("x", 2000)).ok, false);
  const end = closed(gadget(b.port, () => "")); await b.connect(200); await end;
  assert.equal(b.status().listening, false);
  assert.equal(await b.connect(50), false); b.release();
});
test("MCP over stdio", async () => {
  const p = spawn(process.execPath, [path.join(__dirname, "server.js")], { env: { ...process.env, ASPIRE_MCP_PORT: "8798" } });
  const wait = new Map(); let id = 0;
  require("node:readline").createInterface({ input: p.stdout }).on("line", (l) => { const m = JSON.parse(l); wait.get(m.id)(m); });
  const rpc = (method, params) => new Promise((r) => { wait.set(++id, r); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const tool = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;
  assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name, "aspire");
  assert.ok((await rpc("tools/list")).result.tools.length >= 10);
  assert.ok((await rpc("nope")).error);
  assert.equal((await tool("run_lua", { code: "return 1" })).isError, true);
  assert.equal((await tool("run_lua", {})).isError, true);
  const c = tool("aspire_connect", { wait_seconds: 5 });
  await new Promise((r) => setTimeout(r, 300));
  const end = closed(gadget(8798, (code) => code)); await c;
  const imp = await tool("import_vectors", { path: "C:\\è\\a\"b.dxf", job_name: "" });
  assert.match(imp.content[0].text, /C:\\092\\195\\168\\092a\\034b\.dxf/);
  p.stdin.end(); await end; // Claude closing must free Aspire
});
