// POSTs a file's bytes verbatim to /input, optionally sending Enter first.
//   node tools/input.cjs 18801 file [-n]
const http = require("node:http");
const fs = require("node:fs");

const port = Number(process.argv[2] || 18801);
const file = process.argv[3];
let body = fs.readFileSync(file, "utf8");
if (process.argv[4] === "-n") body += "\r";

const r = http.request(
  { host: "127.0.0.1", port, path: "/input", method: "POST" },
  (res) => {
    res.resume();
    res.on("end", () => process.exit(0));
  }
);
r.on("error", (e) => {
  console.error(e.message);
  process.exit(1);
});
r.end(body);
