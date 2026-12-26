"use strict";
/**
 * The first-run guide's suggestions - from what was found, so a normal person only has to say yes:
 *  - battery or solar cameras: fetch the clip after motion (they sleep; the clip is what there is)
 *  - mains cameras: always live
 *  - a doorbell watches the door; any other camera watches outside (for home/away - each can be changed)
 */

/** Guessed home/away role per camera: a doorbell sees the door (towards it = arriving), the rest see outside. */
function guessRoles(cameras, current = {}) {
  const out = {};
  for (const c of cameras) out[c.sn] = current[c.sn] || (c.doorbell ? "door" : "outside_in");
  return out;
}

/** Suggested settings for these cameras (what the guide pre-selects). */
function suggest(cameras) {
  const battery = cameras.filter((c) => c.power !== "mains");
  const mains = cameras.filter((c) => c.power === "mains");
  return {
    clips: battery.length > 0,
    detect: battery.length > 0,
    keep_ready: false,  // (only for Frigate: off until it's asked for)
    always_live: Object.fromEntries(mains.map((c) => [c.sn, true])),
    notify_on: ["person", "ring"],
    camera_roles: guessRoles(cameras),
  };
}

/** What's missing for what is turned on - "Slå X til for Y" - as keys the page words in the user's language. */
function missing(settings, caps, extra = {}) {
  const out = [];
  if (!extra.loggedIn) out.push({ key: "login" });
  if (extra.needsCode) out.push({ key: "code" });
  if ((settings.notify_on || []).length && !(settings.notify || []).length) out.push({ key: "no_phone" });
  if (settings.faces && !(settings.household || []).length && !(settings.household_persons || []).length) out.push({ key: "no_names" });
  if (settings.faces && caps && !caps.face_builtin && settings.face_engines !== "compreface") out.push({ key: "faces_need_detect" });
  if (settings.face_engines !== "builtin" && settings.faces && !(settings.compreface_url && settings.compreface_key)) out.push({ key: "compreface_missing" });
  if (settings.plates && extra.country && ["DK", "NO", "GB"].includes(extra.country)) {
    const key = { DK: "motorapi_key", NO: "vegvesen_key", GB: "dvla_key" }[extra.country];
    if (!settings[key]) out.push({ key: "plate_key", country: extra.country });
  }
  return out;
}

module.exports = { guessRoles, suggest, missing };
