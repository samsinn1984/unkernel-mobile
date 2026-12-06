const http = require("node:http");

const PORT = Number(process.argv[2] || 8799);
const BASE = "127.0.0.1:" + PORT;

function request(method, path, body, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: PORT, path, method, headers: Object.assign({}, headers) },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

(async () => {
  let out = "";
  let failures = 0;
  const check = (name, ok, extra) => {
    console.log((ok ? "PASS " : "FAIL ") + name + (extra ? " :: " + extra : ""));
    if (!ok) failures++;
  };

  const index = await request("GET", "/");
  check("GET /", index.status === 200 && index.body.includes("<title>Unkernel"), String(index.status));
  const xterm = await request("GET", "/vendor/xterm.js");
  check("GET /vendor/xterm.js", xterm.status === 200 && xterm.body.length > 100000, String(xterm.status) + " " + xterm.body.length);

  const status0 = JSON.parse((await request("GET", "/status")).body);
  check("initial status stopped", status0.state === "stopped", status0.state);

  // open the stream first
  const stream = http.get({ host: "127.0.0.1", port: PORT, path: "/stream", headers: { Accept: "text/event-stream" } }, (res) => {
    let buffer = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const event = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of event.split("\n")) {
          if (line.startsWith("data: ")) {
            out += Buffer.from(line.slice(6), "base64").toString("utf8");
          }
        }
      }
    });
  });
  stream.on("error", () => {});

  await sleep(300);
  const start = JSON.parse((await request("POST", "/start", JSON.stringify({ cols: 100, rows: 40 }), { "Content-Type": "application/json" })).body);
  check("POST /start", start.started === true && start.state === "running", JSON.stringify(start));

  const start2 = JSON.parse((await request("POST", "/start", JSON.stringify({ cols: 100, rows: 40 }), { "Content-Type": "application/json" })).body);
  check("POST /start twice is idempotent", start2.started === false, JSON.stringify(start2));

  await sleep(7000);
  await request("POST", "/input", "uname -a\r");
  await sleep(2500);
  await request("POST", "/input", "ls /data\r");
  await sleep(2500);
  await request("POST", "/input", "poweroff\r");
  await sleep(6000);

  check("boot output", /Debian|base shell/.test(out), out.slice(0, 160).replace(/\n/g, "|"));
  check("guest command output", out.includes("Linux unkernel"), "");
  check("ls output", out.includes("/data") || out.includes("data"), "");

  const status1 = JSON.parse((await request("GET", "/status")).body);
  check("status after poweroff", status1.state === "stopped", status1.state);
  check("data image created", status1.dataBytes === 4294967296, String(status1.dataBytes));

  const restart = JSON.parse((await request("POST", "/restart", JSON.stringify({ cols: 90, rows: 30 }), { "Content-Type": "application/json" })).body);
  check("POST /restart", restart.ok === true, JSON.stringify(restart));
  await sleep(8000);
  const status2 = JSON.parse((await request("GET", "/status")).body);
  check("restart running with new size", status2.state === "running" && status2.cols === 90 && status2.rows === 30, JSON.stringify(status2));

  await request("POST", "/stop", "");
  await sleep(6000);
  const status3 = JSON.parse((await request("GET", "/status")).body);
  check("POST /stop", status3.state === "stopped", status3.state);

  // forwards: the guest is stopped, so these only touch the saved list
  const empty = JSON.parse((await request("GET", "/forwards")).body);
  check("GET /forwards empty", Array.isArray(empty.forwards) && empty.forwards.length === 0, JSON.stringify(empty));
  const bad = JSON.parse((await request("POST", "/forwards", JSON.stringify({ action: "add", host: 0, guest: 80 }), { "Content-Type": "application/json" })).body);
  check("POST /forwards rejects a bad port", bad.ok === false, JSON.stringify(bad));
  const added = JSON.parse((await request("POST", "/forwards", JSON.stringify({ action: "add", host: 8080, guest: 8000 }), { "Content-Type": "application/json" })).body);
  check("POST /forwards adds a mapping", added.ok === true && added.forwards.length === 1 && added.forwards[0].host === 8080, JSON.stringify(added));
  const dupe = JSON.parse((await request("POST", "/forwards", JSON.stringify({ action: "add", host: 8080, guest: 9000 }), { "Content-Type": "application/json" })).body);
  check("POST /forwards rejects a duplicate", dupe.ok === false, JSON.stringify(dupe));
  const removed = JSON.parse((await request("POST", "/forwards", JSON.stringify({ action: "remove", host: 8080 }), { "Content-Type": "application/json" })).body);
  check("POST /forwards removes a mapping", removed.ok === true && removed.forwards.length === 0, JSON.stringify(removed));

  stream.destroy();
  console.log("\n" + (failures === 0 ? "ALL PASS" : failures + " FAILURES"));
  console.log("--- tail of output ---");
  console.log(out.slice(-1200));
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
