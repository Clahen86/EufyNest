"use strict";
/** Debug lines only with the add-on option "log_level: debug" (or LOG_LEVEL=debug) - the reasons behind what happened. */
let level = (process.env.LOG_LEVEL || "info").toLowerCase();

function setLevel(l) { if (l) level = String(l).toLowerCase(); }
function debug(msg) { if (level === "debug") console.log(`[debug] ${msg}`); }

module.exports = { debug, setLevel, isDebug: () => level === "debug" };
