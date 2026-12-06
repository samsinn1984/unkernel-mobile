const http = require("node:http");

const PORT = Number(process.argv[2] || 18737);
const SECONDS = Number(process.argv[3] || 30);

function req(method, path, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port: PORT, path, method }, (res) => {
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });
}

let out = "";
http
  .get({ host: "127.0.0.1", port: PORT, path: "/stream" }, (res) => {
    let buffer = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const event = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of event.split("\n")) {
          if (line.startsWith("data: ")) out += Buffer.from(line.slice(6), "base64").toString("utf8");
        }
      }
    });
  })
  .on("error", (e) => console.error("stream error", e.message));

(async () => {
  console.log("status before:", await req("GET", "/status"));
  console.log("start:", await req("POST", "/start", JSON.stringify({ cols: 100, rows: 40 })));
  for (let i = 0; i < SECONDS; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (i % 5 === 4) console.log("status:", await req("GET", "/status"));
  }
  console.log("---- output ----");
  console.log(out);
  process.exit(0);
})();
