"use strict";
/**
 * The add-on puts its own copy of the EufyNest integration into Home Assistant when it's missing (an option, on by
 * default), so one install is enough. It only ever touches a copy it made itself - marked by a file
 * ".installed_by_addon" with its version. One installed from HACS or by hand (no marker) is never touched.
 */
const fs = require("node:fs");
const path = require("node:path");

const MARKER = ".installed_by_addon";

function newer(a, b) {
  const p = (v) => String(v || "0").split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === "__pycache__") continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/**
 * -> "installed" | "updated" | "current" | "foreign" | "no_source"
 * src: the integration in the image; dst: /homeassistant/custom_components/eufy_nest
 */
function install(src, dst, version) {
  if (!fs.existsSync(path.join(src, "manifest.json"))) return "no_source";
  const marker = path.join(dst, MARKER);
  if (!fs.existsSync(dst)) {
    copyDir(src, dst);
    fs.writeFileSync(marker, String(version));
    return "installed";
  }
  if (!fs.existsSync(marker)) return "foreign";  // HACS or by hand: never touched
  const had = fs.readFileSync(marker, "utf8").trim();
  if (!newer(version, had)) return "current";
  // a fresh copy: files the new version no longer has don't linger
  const tmp = `${dst}.new`;
  fs.rmSync(tmp, { recursive: true, force: true });
  copyDir(src, tmp);
  fs.writeFileSync(path.join(tmp, MARKER), String(version));
  const old = `${dst}.old`;
  fs.rmSync(old, { recursive: true, force: true });
  fs.renameSync(dst, old);
  fs.renameSync(tmp, dst);
  fs.rmSync(old, { recursive: true, force: true });
  return "updated";
}

module.exports = { install, newer, MARKER };
