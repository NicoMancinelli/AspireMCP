"use strict";
// TCP side of the bridge: the Aspire gadget connects to us. The port is open
// only between connect() and release(), so several Claude sessions can have
// this server loaded without fighting over it.
const net = require("node:net");

class Bridge {
  constructor({ port = 8765, idleMs = 5 * 60_000 } = {}) {
    Object.assign(this, { port, idleMs, server: null, sock: null, pending: null, waiters: [], note: "" });
    this.chain = Promise.resolve();
  }
  get connected() { return !!this.sock; }
  status() {
    return { connected: this.connected, listening: !!this.server, port: this.port, last_event: this.note };
  }
  async listen() {
    if (this.server) return;
    const server = net.createServer((s) => this.#accept(s));
    await new Promise((res, rej) => { server.once("error", rej); server.listen(this.port, "127.0.0.1", res); });
    this.port = server.address().port;
    this.server = server;
    this.#touch();
  }
  async connect(waitMs) {
    if (this.connected) return true;
    await this.listen();
    return new Promise((res) => {
      const done = (v) => { clearTimeout(t); this.waiters = this.waiters.filter((w) => w !== done); res(v); };
      const t = setTimeout(() => done(false), waitMs);
      this.waiters.push(done);
    });
  }
  #accept(s) {
    if (this.sock) { s.destroy(); return; }
    this.sock = s; this.buf = Buffer.alloc(0); this.note = "gadget connected"; this.#touch();
    s.on("data", (d) => { this.buf = Buffer.concat([this.buf, d]); this.#drain(); });
    s.on("error", () => {});
    s.on("close", () => {
      if (this.sock !== s) return;
      this.sock = null;
      if (this.note === "gadget connected") this.note = "gadget disconnected";
      this.pending?.({ ok: false, output: "Aspire closed the connection before replying." });
    });
    for (const w of [...this.waiters]) w(true);
  }
  #drain() {
    const nl = this.buf.indexOf(10);
    if (nl < 0 || !this.pending) return;
    const [status, size] = this.buf.subarray(0, nl).toString().split(" ");
    const end = nl + 1 + Number(size);
    if (!(end >= 0)) { this.#drop("bad reply from the gadget"); return; }
    if (this.buf.length < end) return;
    const output = this.buf.subarray(nl + 1, end).toString("utf8");
    this.buf = this.buf.subarray(end);
    this.pending({ ok: status === "OK", output });
  }
  // Closing the socket ends the gadget's loop, which unfreezes Aspire.
  #drop(note) {
    this.note = note;
    const s = this.sock;
    this.sock = null; // now, not when "close" fires later
    s?.destroy();
    this.pending?.({ ok: false, output: "The link was closed before Aspire replied; the command may still have taken effect." });
  }
  #touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.release("released after inactivity"), this.idleMs);
    this.idle.unref();
  }
  run(code, timeoutMs = 60_000) {
    const job = this.chain.then(() => this.#exec(code, timeoutMs));
    this.chain = job.catch(() => {});
    return job;
  }
  #exec(code, timeoutMs) {
    if (!this.sock) return { ok: false, output: "Aspire is not connected. Call aspire_connect, then the user clicks Gadget > mcp_bridge." };
    clearTimeout(this.idle);
    const data = Buffer.from(code, "utf8");
    return new Promise((res) => {
      const t = setTimeout(() => {
        this.pending({ ok: false, output: "Timed out. The connection was closed; the command may still have taken effect in Aspire." });
        this.#drop("closed after a timeout");
      }, timeoutMs);
      this.pending = (r) => { clearTimeout(t); this.pending = null; this.#touch(); res(r); };
      this.sock.write(Buffer.concat([Buffer.from(data.length + "\n"), data]));
    });
  }
  release(note = "released") {
    clearTimeout(this.idle);
    this.#drop(note);
    this.server?.close();
    this.server = null;
    for (const w of [...this.waiters]) w(false);
  }
}
module.exports = { Bridge };
