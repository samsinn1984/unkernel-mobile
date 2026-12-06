// Sends a line to the guest console and prints what comes back.
//   node tools/guest.cjs 18801 "command" [seconds]
const http = require("node:http");

const PORT = Number(process.argv[2] || 18801);
const LINE = process.argv[3];
const SECONDS = Number(process.argv[4] || 6);

let out = "";
http.get({ host: "127.0.0.1", port: PORT, path: "/stream", headers: { "Last-Event-ID": "0" } }, (res) => {
  let buf = "";
  res.setEncoding("utf8");
  res.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const event = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of event.split("\n")) {
        if (line.startsWith("data: ")) out += Buffer.from(line.slice(6), "base64").toString("utf8");
      }
    }
  });
});

setTimeout(() => {
  const r = http.request(
    { host: "127.0.0.1", port: PORT, path: "/input", method: "POST" },
    (res) => res.resume()
  );
  r.end(LINE + "\r");
}, 700);

setTimeout(() => {
  const clean = out.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
  console.log(clean.slice(-3000));
  process.exit(0);
}, 700 + SECONDS * 1000);
