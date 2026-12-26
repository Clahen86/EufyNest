"use strict";
/**
 * What a camera runs on: "mains", "solar" or "battery" - from what Eufy itself says, never guessed.
 *
 * eufy-security-client 4.1.0: a device type either has a battery (Device.hasBattery) or not; "powerSource" is only
 * 0 Battery / 1 Solar Panel - there is no "plugged in" value. So:
 *  - mains: a camera type without a battery, and none of the battery's properties (battery, chargingStatus, powerSource)
 *  - solar: a battery camera whose powerSource is 1 (Solar Panel) - still a battery camera: it sleeps, it is never mains
 *  - battery: everything else, also whatever isn't sure. A battery camera streaming for good empties it in days, so a doubt
 *    always ends here.
 */
const BATTERY_PROPS = ["battery", "batteryTemperature", "chargingStatus", "powerSource"];

function classify(hasBattery, props) {
  const p = props || {};
  const batteryish = BATTERY_PROPS.some((k) => p[k] !== undefined && p[k] !== null);
  if (hasBattery === false && !batteryish) return "mains";
  if (Number(p.powerSource) === 1) return "solar";
  return "battery";
}

module.exports = { classify, BATTERY_PROPS };
