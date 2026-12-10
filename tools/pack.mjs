import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");
const CACHE = path.join(ROOT, "tools", "cache");

function arg(name, fallback) {
  const index = process.argv.indexOf("--" + name);
  if (index >= 0 && process.argv[index + 1]) return path.resolve(process.argv[index + 1]);
  return fallback;
}

const nodeBin = arg("node", path.join(CACHE, "libnode.so"));
const unkernelDir = arg("unkernel", path.join(CACHE, "unkernel"));
const debian = arg("debian", path.join(CACHE, "debian.erofs"));
const vendorDir = arg("vendor", path.join(CACHE, "vendor"));

const assetsDir = path.join(ROOT, "app", "src", "main", "assets", "node");
const jniDir = path.join(ROOT, "app", "src", "main", "jniLibs", "arm64-v8a");

function fail(message) {
  console.error("pack: " + message);
  process.exit(1);
}

for (const [label, file] of [
  ["node binary", nodeBin],
  ["debian image", debian],
]) {
  if (!fs.existsSync(file)) fail("missing " + label + ": " + file);
}
if (!fs.existsSync(path.join(unkernelDir, "dist", "cli.mjs"))) {
  fail("missing unkernel package at " + unkernelDir);
}
for (const file of ["xterm.js", "xterm.css", "addon-fit.js"]) {
  if (!fs.existsSync(path.join(vendorDir, file))) fail("missing vendor file " + file);
}

// unkernel creates the --data image with fs.linkSync(tmp, path) and deletes the
// temp file afterwards. Hard links are rejected on some Android file systems
// (FUSE shared storage, Huawei's f2fs setup, ...) with EACCES. A rename in the
// same directory does the same job and works everywhere.
const chunkFile = path.join(unkernelDir, "dist", "_chunks", "node.mjs");
{
  let source = fs.readFileSync(chunkFile, "utf8");
  const anchor =
    "\ttry {\n\t\tfs.linkSync(tmp, path);\n\t} finally {\n\t\tfs.rmSync(tmp, { force: true });\n\t}";
  const replacement =
    '\ttry {\n' +
    '\t\tif (fs.existsSync(path)) throw Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" });\n' +
    "\t\tfs.renameSync(tmp, path);\n" +
    "\t} catch (e) {\n" +
    "\t\tfs.rmSync(tmp, { force: true });\n" +
    "\t\tthrow e;\n" +
    "\t}";
  if (source.includes(anchor)) {
    source = source.replace(anchor, replacement);
    fs.writeFileSync(chunkFile, source);
    console.log("pack: patched unkernel link() -> rename()");
  } else if (!source.includes("fs.renameSync(tmp, path)")) {
    fail("cannot patch unkernel link() call in " + chunkFile);
  }
}

// unkernel makes the guest console follow resizes only while stdout is a TTY.
// The app runs the CLI over pipes, so add an opt-in control pipe: with
// UNKERNEL_RESIZE_FD=N it reads "COLS ROWS\n" lines from descriptor N and
// resizes the guest console to match.
const cliFile = path.join(unkernelDir, "dist", "cli.mjs");
{
  let source = fs.readFileSync(cliFile, "utf8");
  const importAnchor =
    'import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";';
  const importPatched =
    'import { chmodSync, createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";';
  const resizeAnchor =
    'if (!sizeOpt && process.stdout.isTTY) process.stdout.on("resize", () => vm.resize(process.stdout.columns, process.stdout.rows));';
  const resizePatched =
    resizeAnchor + "\n" +
    "if (process.env.UNKERNEL_RESIZE_FD) {\n" +
    '\tconst control = createReadStream("", { fd: Number(process.env.UNKERNEL_RESIZE_FD), autoClose: false });\n' +
    '\tlet pending = "";\n' +
    '\tcontrol.on("error", () => {});\n' +
    '\tcontrol.on("data", (chunk) => {\n' +
    "\t\tpending += chunk.toString();\n" +
    "\t\tlet i;\n" +
    '\t\twhile ((i = pending.indexOf("\\n")) >= 0) {\n' +
    '\t\t\tconst [c, r] = pending.slice(0, i).trim().split(/\\s+/).map(Number);\n' +
    "\t\t\tpending = pending.slice(i + 1);\n" +
    "\t\t\tif (c > 0 && r > 0) vm.resize(c, r);\n" +
    "\t\t}\n" +
    "\t});\n" +
    "}";
  if (source.includes(resizePatched)) {
    // already patched
  } else {
    if (!source.includes(importAnchor)) fail("cannot patch unkernel fs import in " + cliFile);
    if (!source.includes(resizeAnchor)) fail("cannot patch unkernel console resize in " + cliFile);
    fs.writeFileSync(cliFile, source.replace(importAnchor, importPatched).replace(resizeAnchor, resizePatched));
    console.log("pack: patched unkernel console resize channel");
  }
}

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buffer[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function walk(dir, prefix) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const name = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) out.push(...walk(abs, name));
    else if (entry.isFile()) out.push({ name, abs });
  }
  return out;
}

function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const data = fs.readFileSync(entry.abs);
    const crc = crc32(data);
    const deflated = zlib.deflateRawSync(data, { level: 6 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const name = Buffer.from(entry.name, "utf8");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, body);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);

    offset += local.length + name.length + body.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([Buffer.concat(chunks), centralBuffer, end]);
}

const files = [
  { name: "server.js", abs: path.join(ROOT, "assets-src", "server.js") },
  ...walk(path.join(ROOT, "assets-src", "web"), "web"),
  { name: "web/vendor/xterm.js", abs: path.join(vendorDir, "xterm.js") },
  { name: "web/vendor/xterm.css", abs: path.join(vendorDir, "xterm.css") },
  { name: "web/vendor/addon-fit.js", abs: path.join(vendorDir, "addon-fit.js") },
  ...walk(unkernelDir, "unkernel"),
].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

fs.mkdirSync(assetsDir, { recursive: true });
fs.mkdirSync(jniDir, { recursive: true });

const zip = buildZip(files);
fs.writeFileSync(path.join(assetsDir, "app.zip"), zip);
// drop the image a previous build bundled, so the APK keeps only one distro
fs.rmSync(path.join(assetsDir, "alpine.erofs"), { force: true });
fs.copyFileSync(debian, path.join(assetsDir, "debian.erofs"));
fs.copyFileSync(nodeBin, path.join(jniDir, "libnode.so"));

const total = files.reduce((sum, f) => sum + fs.statSync(f.abs).size, 0);
console.log("pack: " + files.length + " files, " + (total / 1048576).toFixed(1) + " MiB raw");
console.log("pack: app.zip " + (zip.length / 1048576).toFixed(1) + " MiB");
console.log("pack: libnode.so " + (fs.statSync(nodeBin).size / 1048576).toFixed(1) + " MiB");
