const fs = require("fs");
const p = "/data/local/tmp/t.img";
try {
  try { fs.rmSync(p, { force: true }); } catch {}
  const fd = fs.openSync(p, "w");
  console.log("open ok");
  fs.ftruncateSync(fd, 4294967296);
  console.log("truncate ok");
  const b = Buffer.alloc(4096, 1);
  fs.writeSync(fd, b, 0, 4096, 4096);
  console.log("write ok");
  fs.writeSync(fd, b, 0, 4096, 4294967296 - 4096);
  console.log("write near end ok");
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  console.log("size", fs.statSync(p).size);
  fs.linkSync(p, p + ".link");
  console.log("link ok");
} catch (e) {
  console.log("ERR", e.code, e.message);
}
