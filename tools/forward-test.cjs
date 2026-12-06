// Exercises GET/POST /forwards against a running app (adb forward to 18801).
const http = require("node:http");

const PORT = Number(process.argv[2] || 18801);

function req(method, path, body, type) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: "127.0.0.1", port: PORT, path, method, headers: type ? { "Content-Type": type } : {} },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      }
    );
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let out = "";
let sse;
function stream(sinceId) {
  http
    .get({ host: "127.0.0.1", port: PORT, path: "/stream", headers: { "Last-Event-ID": String(sinceId || 0) } }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const event = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let id = 0;
          for (const line of event.split("\n")) {
            if (line.startsWith("id: ")) id = Number(line.slice(4));
            if (line.startsWith("data: ")) out += Buffer.from(line.slice(6), "base64").toString("utf8");
          }
          sse = id;
        }
      });
    })
    .on("error", () => {});
}

(async () => {
  stream(0);
  await sleep(500);
  console.log("before:", await req("GET", "/forwards"));

  console.log("add:", await req("POST", "/forwards", JSON.stringify({ action: "add", host: 8080, guest: 8000 }), "application/json"));
  await sleep(1000);
  console.log("duplicate:", await req("POST", "/forwards", JSON.stringify({ action: "add", host: 8080, guest: 9000 }), "application/json"));
  console.log("bad port:", await req("POST", "/forwards", JSON.stringify({ action: "add", host: 0, guest: 8000 }), "application/json"));
  console.log("app port:", await req("POST", "/forwards", JSON.stringify({ action: "add", host: 8737, guest: 8000 }), "application/json"));

  out = "";
  await sleep(45000);
  console.log("after restart status:", await req("GET", "/status"));

  await req("POST", "/input", "command -v python3 nc busybox socat; echo TOOLS-DONE\r");
  await sleep(6000);

  console.log("---- guest output ----");
  console.log(out.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").slice(-4000));
  process.exit(0);
})();
