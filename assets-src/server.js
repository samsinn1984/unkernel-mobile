"use strict";

const http = require("node:http");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = __dirname;
const WEB_DIR = path.join(ROOT, "web");
const CLI = path.join(ROOT, "unkernel", "dist", "cli.mjs");
const DISTRO = path.join(ROOT, "debian.erofs");
const DATA_DIR = path.join(ROOT, "data");
const DATA_IMG = path.join(DATA_DIR, "data.img");
const FORWARDS_FILE = path.join(DATA_DIR, "forwards.json");
const PROXY_FILE = path.join(DATA_DIR, "proxy.json");
const MEM_MIB = process.env.UNKERNEL_MEM || "1024";
const BACKLOG_MAX = 512 * 1024;
const SSE_MAX_BUFFER = 8 * 1024 * 1024;
const DEFAULT_PORT = Number(process.env.UNKERNEL_PORT) || 8737;
// listen() walks this many ports up when the first one is taken
const PORT_SCAN = 30;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
};

let guest = null;
let state = "stopped";
let cols = 100;
let rows = 40;
let seq = 0;
let listenPort = DEFAULT_PORT;
let forwards = [];
let savedProxy = null; // null: follow the phone, "" : explicitly off
let detectedProxy = "";
let appliedProxy = null;
let proxyInjected = false;
let userTyped = false;
const subs = new Set();
const backlog = [];
let backlogBytes = 0;

function log(...args) {
  console.log("[server]", ...args);
}

function validPort(n) {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

// Keeps only well-formed, unique mappings that don't sit on the app's own port.
function normalizeForwards(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const host = Number(item && item.host);
    const guestPort = Number(item && item.guest);
    if (!validPort(host) || !validPort(guestPort)) continue;
    if (host >= listenPort && host < listenPort + PORT_SCAN) continue;
    if (seen.has(host)) continue;
    seen.add(host);
    out.push({ host, guest: guestPort, lan: item.lan === true });
  }
  return out;
}

function loadForwards() {
  try {
    return normalizeForwards(JSON.parse(fs.readFileSync(FORWARDS_FILE, "utf8")));
  } catch {
    return [];
  }
}

function saveForwards() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FORWARDS_FILE + ".tmp";
  const saved = forwards.map((f) => ({ host: f.host, guest: f.guest, lan: !!f.lan }));
  fs.writeFileSync(tmp, JSON.stringify(saved, null, 2) + "\n");
  fs.renameSync(tmp, FORWARDS_FILE);
}

// unkernel's --forward exits the guest when the host port cannot be bound, so
// check before restarting it.
function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });
}

// unkernel always listens on 127.0.0.1. A LAN mapping keeps that loopback
// forward on a private port and puts our own listener on 0.0.0.0:host.
const lanServers = new Map();

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

async function prepareForwards() {
  for (const f of forwards) {
    if (f.lan && !f.internal) f.internal = await freePort();
  }
}

function closeLanServers() {
  for (const server of lanServers.values()) {
    try {
      server.close();
    } catch {}
  }
  lanServers.clear();
}

function startLanServers() {
  for (const f of forwards) {
    if (!f.lan || !f.internal) continue;
    const server = net.createServer((client) => {
      client.on("error", () => {});
      const up = net.connect(f.internal, "127.0.0.1");
      up.on("error", () => client.destroy());
      up.on("connect", () => {
        client.pipe(up);
        up.pipe(client);
      });
      up.on("close", () => client.destroy());
      client.on("close", () => up.destroy());
    });
    server.on("error", (e) => log("LAN forward " + f.host + ": " + e.message));
    server.listen(f.host, "0.0.0.0", () =>
      log("LAN forward 0.0.0.0:" + f.host + " -> guest " + f.guest)
    );
    lanServers.set(f.host, server);
  }
}

// A proxy URL ends up inside a shell script in the guest, so allow only
// characters that cannot break out of single quotes.
const PROXY_RE = /^(https?|socks5h?):\/\/[A-Za-z0-9._:@%+[\]-]+$/;

function validProxy(value) {
  return value.length <= 200 && (value === "" || PROXY_RE.test(value));
}

function loadProxy() {
  try {
    const saved = JSON.parse(fs.readFileSync(PROXY_FILE, "utf8"));
    const value = typeof saved.proxy === "string" ? saved.proxy.trim() : "";
    if (value) {
      savedProxy = value;
    } else {
      // older builds wrote an empty string to mean "off"; treat it as auto
      try {
        fs.rmSync(PROXY_FILE, { force: true });
      } catch {}
    }
  } catch {}
  detectedProxy = (process.env.UNKERNEL_PROXY || "").trim();
}

function saveProxy(value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = PROXY_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ proxy: value }, null, 2) + "\n");
  fs.renameSync(tmp, PROXY_FILE);
}

// A saved value wins; otherwise follow what the phone's Wi-Fi says.
function effectiveProxy() {
  return savedProxy === null ? detectedProxy : savedProxy;
}

// Written to ~/.unkernel-proxy for the login user and to /etc/unkernel-proxy
// for root, so `sudo su` / `su -` see the same proxy. sudo wipes the
// environment, so root cannot inherit it and needs its own hook.
function proxyScript(value) {
  const block = value
    ? [
        "export http_proxy='" + value + "'",
        "export https_proxy='" + value + "'",
        "export all_proxy='" + value + "'",
        "export HTTP_PROXY='" + value + "'",
        "export HTTPS_PROXY='" + value + "'",
        "export no_proxy='localhost,127.0.0.1,::1'",
      ]
    : ["unset http_proxy https_proxy all_proxy no_proxy HTTP_PROXY HTTPS_PROXY"];

  const rootScript = [
    "cat > /etc/unkernel-proxy <<'KWDATA'",
    ...block,
    "KWDATA",
    "chmod 644 /etc/unkernel-proxy",
    "mkdir -p /etc/profile.d",
    "echo '. /etc/unkernel-proxy' > /etc/profile.d/unkernel-proxy.sh",
    'for f in /root/.profile /root/.bashrc; do',
    '  [ -e "$f" ] || : > "$f"',
    '  grep -qs /etc/unkernel-proxy "$f" || echo \'. /etc/unkernel-proxy\' >> "$f"',
    "done",
    "",
  ].join("\n");

  return [
    "{",
    ...block.map((line) => "  " + line),
    '} > "$HOME/.unkernel-proxy"',
    'for f in "$HOME/.profile" "$HOME/.bashrc"; do',
    '  [ -e "$f" ] || : > "$f"',
    '  grep -qs unkernel-proxy "$f" || echo \'. "$HOME/.unkernel-proxy"\' >> "$f"',
    "done",
    '. "$HOME/.unkernel-proxy"',
    'cat > /tmp/.unkernel-root.sh <<\'KWEOF\'',
    rootScript + "KWEOF",
    "sudo -n sh /tmp/.unkernel-root.sh >/dev/null 2>&1",
    "rm -f /tmp/.unkernel-root.sh",
    "",
  ].join("\n");
}

function injectProxy(child, force) {
  const value = effectiveProxy();
  if (!child || !child.stdin.writable) return;
  // With no saved setting and no proxy on the network, leave the guest alone
  // instead of wiping a working ~/.unkernel-proxy.
  if (!value && savedProxy === null && !force) return;
  appliedProxy = value;
  const b64 = Buffer.from(proxyScript(value), "utf8").toString("base64");
  // Turn echo off first so the payload never enters the output stream (and so
  // never shows up again when a client replays the backlog). The background
  // job restores echo even if the payload itself is lost.
  child.stdin.write("stty -echo; { sleep 8; stty echo; } &\r");
  setTimeout(() => {
    try {
      let command =
        "echo " + b64 + " | base64 -d > /tmp/.unkernel-proxy.sh; " +
        ". /tmp/.unkernel-proxy.sh; rm -f /tmp/.unkernel-proxy.sh; " +
        "printf '__unkernel_proxy_ok__'; stty echo";
      // Wipe the short stty line and the marker, but only before the user has
      // typed anything: after that it would throw away their work.
      if (!userTyped) command += "; printf '\\033[2J\\033[H\\033[3J'";
      child.stdin.write(command + "\r");
    } catch {}
  }, 700);
  log("proxy " + (value || "(off)") + " sent to the guest");
}

// init resets the console tty, which can swallow input sent too early, so keep
// trying until the injected command confirms itself with a marker.
function scheduleProxy(child) {
  if (!effectiveProxy() && savedProxy === null) return;
  let attempts = 0;
  let timer = null;
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const attempt = () => {
    timer = null;
    if (guest !== child || proxyInjected || attempts >= 6) return;
    attempts++;
    injectProxy(child);
    timer = setTimeout(attempt, 6000);
  };
  child.stdout.on("data", (chunk) => {
    if (proxyInjected || chunk.toString("utf8").indexOf("__unkernel_proxy_ok__") < 0) return;
    proxyInjected = true;
    stop();
  });
  child.on("exit", stop);
  // bash rewrites the window title just before drawing the prompt
  let seen = "";
  const onTitle = (chunk) => {
    seen = (seen + chunk.toString("utf8")).slice(-2048);
    if (!/\]0;/.test(seen)) return;
    child.stdout.removeListener("data", onTitle);
    stop();
    timer = setTimeout(attempt, 300);
  };
  child.stdout.on("data", onTitle);
  // fallback for a shell that does not set a title
  timer = setTimeout(attempt, 12000);
}

function emit(chunk) {  if (!chunk || chunk.length === 0) return;
  const id = ++seq;
  backlog.push({ id, data: chunk });
  backlogBytes += chunk.length;
  while (backlogBytes > BACKLOG_MAX && backlog.length > 1) {
    backlogBytes -= backlog.shift().data.length;
  }
  for (const res of Array.from(subs)) {
    if (res.writableLength > SSE_MAX_BUFFER) {
      log("dropping slow stream client");
      subs.delete(res);
      try {
        res.end();
      } catch {}
      continue;
    }
    res.write("id: " + id + "\ndata: " + chunk.toString("base64") + "\n\n");
  }
}

function say(text) {
  emit(Buffer.from(text, "utf8"));
}

async function startGuest(c, r) {
  if (guest) return false;
  cols = Math.min(400, Math.max(20, c | 0));
  rows = Math.min(200, Math.max(5, r | 0));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(path.join(ROOT, "tmp"), { recursive: true });
  const env = Object.assign({}, process.env, {
    HOME: ROOT,
    TMPDIR: path.join(ROOT, "tmp"),
    XDG_CACHE_HOME: path.join(ROOT, ".cache"),
    UNKERNEL_CACHE_DIR: path.join(ROOT, ".cache", "unkernel"),
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    // fd 3 carries "cols rows\n" lines that resize the guest console
    UNKERNEL_RESIZE_FD: "3",
  });
  await prepareForwards();
  const args = [
    CLI,
    "--distro", DISTRO,
    "--data", DATA_IMG,
    "--size", cols + "x" + rows,
    "--mem", MEM_MIB,
  ];
  for (const f of forwards) {
    args.push("--forward", (f.lan ? f.internal : f.host) + ":" + f.guest);
  }
  say("\x1b[90m[host] starting unkernel (" + cols + "x" + rows + ", " + MEM_MIB + " MiB)...\x1b[0m\r\n");
  state = "starting";
  let child;
  try {
    child = spawn(process.execPath, args, {
      cwd: ROOT,
      env,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
  } catch (e) {
    state = "stopped";
    say("\r\n\x1b[31m[host] failed to start: " + e.message + "\x1b[0m\r\n");
    return false;
  }
  guest = child;
  proxyInjected = false;
  appliedProxy = null;
  closeLanServers();
  startLanServers();
  child.stdout.on("data", emit);
  child.stderr.on("data", emit);
  child.stdin.on("error", () => {});
  child.stdio[3].on("error", () => {});
  scheduleProxy(child);
  child.on("error", (e) => {
    if (guest === child) guest = null;
    state = "stopped";
    closeLanServers();
    say("\r\n\x1b[31m[host] " + e.message + "\x1b[0m\r\n");
  });
  child.on("exit", (code, sig) => {
    if (guest === child) guest = null;
    state = "stopped";
    closeLanServers();
    say("\r\n\x1b[33m[host] guest exited (" + (code === null ? sig : code) + ")\x1b[0m\r\n");
  });
  state = "running";
  return true;
}

function stopGuest() {
  if (!guest) return;
  const child = guest;
  state = "stopping";
  closeLanServers();
  try {
    child.stdin.write("poweroff\r");
  } catch {}
  setTimeout(() => {
    if (guest === child) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
  }, 5000).unref();
}

async function restartGuest(c, r) {
  if (c && r) {
    cols = Math.min(400, Math.max(20, c | 0));
    rows = Math.min(200, Math.max(5, r | 0));
  }
  if (!guest) {
    await startGuest(cols, rows);
    return;
  }
  stopGuest();
  const deadline = Date.now() + 15000;
  const timer = setInterval(() => {
    if (!guest) {
      clearInterval(timer);
      startGuest(cols, rows).catch((e) => log("restart failed:", e && e.message));
    } else if (Date.now() > deadline) {
      clearInterval(timer);
      try {
        guest.kill("SIGKILL");
      } catch {}
    }
  }, 200);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (d) => {
      size += d.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(d);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function serveStatic(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
  } catch {
    res.writeHead(400);
    return res.end("bad request");
  }
  if (pathname === "/") pathname = "/index.html";
  const file = path.resolve(WEB_DIR, "." + pathname);
  if (file !== WEB_DIR && !file.startsWith(WEB_DIR + path.sep)) {
    res.writeHead(403);
    return res.end("forbidden");
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("not found");
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store",
      "Content-Length": data.length,
    });
    res.end(data);
  });
}

function handleStream(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 1000\n\n");
  const last = Number(req.headers["last-event-id"] || 0);
  if (last > 0) {
    for (const item of backlog) {
      if (item.id > last) {
        res.write("id: " + item.id + "\ndata: " + item.data.toString("base64") + "\n\n");
      }
    }
  } else {
    for (const item of backlog) {
      res.write("id: " + item.id + "\ndata: " + item.data.toString("base64") + "\n\n");
    }
  }
  subs.add(res);
  const keepAlive = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {}
  }, 15000);
  req.on("close", () => {
    clearInterval(keepAlive);
    subs.delete(res);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  const route = url.pathname;

  if (route === "/stream" && req.method === "GET") return handleStream(req, res);

  if (route === "/status") {
    return sendJson(res, {
      state,
      cols,
      rows,
      dataBytes: fs.existsSync(DATA_IMG) ? fs.statSync(DATA_IMG).size : 0,
    });
  }

  if (route === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("ok");
  }

  if (route === "/clientlog" && req.method === "POST") {
    const body = await readBody(req, 8192);
    log("[client] " + body.toString("utf8"));
    res.writeHead(204);
    return res.end();
  }

  if (route === "/forwards") {
    if (req.method === "GET") {
      return sendJson(res, { ok: true, running: !!guest, port: listenPort, forwards });
    }
    if (req.method === "POST") {
      let body = {};
      try {
        body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}");
      } catch {}
      const host = Number(body.host);
      const guestPort = Number(body.guest);
      if (body.action === "remove") {
        const before = forwards.length;
        forwards = forwards.filter((f) => f.host !== host);
        if (forwards.length === before) {
          return sendJson(res, { ok: false, error: "no mapping on port " + host });
        }
      } else if (body.action === "lan") {
        const item = forwards.find((f) => f.host === host);
        if (!item) {
          return sendJson(res, { ok: false, error: "no mapping on port " + host });
        }
        item.lan = body.lan === true;
        if (!item.lan) delete item.internal;
        if (item.lan && !item.internal) item.internal = await freePort();
      } else {
        if (!validPort(host) || !validPort(guestPort)) {
          return sendJson(res, { ok: false, error: "ports must be 1-65535" });
        }
        if (host >= listenPort && host < listenPort + PORT_SCAN) {
          return sendJson(res, { ok: false, error: "port " + host + " belongs to the app" });
        }
        if (forwards.some((f) => f.host === host)) {
          return sendJson(res, { ok: false, error: "port " + host + " is already mapped" });
        }
        if (!(await portFree(host))) {
          return sendJson(res, { ok: false, error: "port " + host + " is in use on the phone" });
        }
        forwards.push({ host, guest: guestPort, lan: body.lan === true });
      }
      saveForwards();
      let restarted = false;
      if (guest) {
        restarted = true;
        await restartGuest(cols, rows);
      }
      log(
        "forwards:",
        forwards.map((f) => (f.lan ? "0.0.0.0:" : "127.0.0.1:") + f.host + "->" + f.guest).join(" ") ||
          "(none)"
      );
      return sendJson(res, { ok: true, running: !!guest, restarted, forwards });
    }
  }

  if (route === "/proxy") {
    if (req.method === "GET") {
      return sendJson(res, {
        ok: true,
        proxy: effectiveProxy(),
        saved: savedProxy,
        detected: detectedProxy,
      });
    }
    if (req.method === "POST") {
      let body = {};
      try {
        body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}");
      } catch {}
      const value = String(body.proxy == null ? "" : body.proxy).trim();
      if (!validProxy(value)) {
        return sendJson(res, { ok: false, error: "use a URL like http://host:port" });
      }
      if (value === "" || value === detectedProxy) {
        // empty (or the same as the phone) means "follow Wi-Fi again"
        savedProxy = null;
        try {
          fs.rmSync(PROXY_FILE, { force: true });
        } catch {}
      } else {
        savedProxy = value;
        saveProxy(value);
      }
      let applied = false;
      if (guest) {
        injectProxy(guest, true);
        applied = true;
      }
      log("proxy:", effectiveProxy() || "(off)");
      return sendJson(res, {
        ok: true,
        proxy: effectiveProxy(),
        detected: detectedProxy,
        auto: savedProxy === null,
        applied,
      });
    }
  }

  // The app pushes what the phone's Wi-Fi says here every time it comes back
  // to the foreground, so a change in the system proxy reaches a live guest.
  if (route === "/system-proxy" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}");
    } catch {}
    const value = String(body.proxy == null ? "" : body.proxy).trim();
    if (!validProxy(value)) return sendJson(res, { ok: false, error: "bad proxy" });
    detectedProxy = value;
    let applied = false;
    if (savedProxy === null && guest && effectiveProxy() !== appliedProxy) {
      injectProxy(guest, true);
      applied = true;
    }
    return sendJson(res, { ok: true, detected: detectedProxy, proxy: effectiveProxy(), applied });
  }

  if (route === "/start" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}");
    } catch {}
    const started = await startGuest(Number(body.cols) || cols, Number(body.rows) || rows);
    return sendJson(res, { started, state, cols, rows });
  }

  if (route === "/restart" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}");
    } catch {}
    await restartGuest(Number(body.cols) || 0, Number(body.rows) || 0);
    return sendJson(res, { ok: true });
  }

  // The guest console follows the terminal (font size, rotation, keyboard)
  // through the control pipe, so full-screen programs re-layout without a
  // restart.
  if (route === "/resize" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}");
    } catch {}
    cols = Math.min(400, Math.max(20, Number(body.cols) || cols));
    rows = Math.min(200, Math.max(5, Number(body.rows) || rows));
    if (guest && guest.stdio[3].writable) {
      guest.stdio[3].write(cols + " " + rows + "\n");
    }
    return sendJson(res, { ok: true, running: !!guest, cols, rows });
  }

  if (route === "/stop" && req.method === "POST") {
    stopGuest();
    return sendJson(res, { ok: true });
  }

  if (route === "/input" && req.method === "POST") {
    const body = await readBody(req, 1024 * 1024);
    if (body.length > 0) userTyped = true;
    if (guest && guest.stdin.writable) {
      guest.stdin.write(body);
      return sendJson(res, { ok: true, bytes: body.length });
    }
    return sendJson(res, { ok: false, reason: "no guest" });
  }

  if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res);

  res.writeHead(405);
  res.end("method not allowed");
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log("request failed:", e && e.message);
    if (!res.headersSent) res.writeHead(500);
    try {
      res.end("error");
    } catch {}
  });
});

function listen(port, attempt) {
  const onError = (e) => {
    if (e.code === "EADDRINUSE" && attempt < 30) {
      listen(port + 1, attempt + 1);
      return;
    }
    console.error("[server] listen failed:", e.message);
    process.exit(1);
  };
  server.once("error", onError);
  server.listen(port, "127.0.0.1", () => {
    server.removeListener("error", onError);
    server.on("error", (e) => log("server error:", e.message));
    listenPort = port;
    forwards = normalizeForwards(forwards);
    log("listening on http://127.0.0.1:" + port);
    console.log("PORT " + port);
  });
}

process.on("uncaughtException", (e) => {
  log("uncaught:", e && e.stack ? e.stack : e);
});

process.on("SIGTERM", () => {
  stopGuest();
  const deadline = Date.now() + 3000;
  const timer = setInterval(() => {
    if (!guest || Date.now() > deadline) {
      clearInterval(timer);
      process.exit(0);
    }
  }, 100);
});

forwards = loadForwards();
loadProxy();
listen(DEFAULT_PORT, 0);
