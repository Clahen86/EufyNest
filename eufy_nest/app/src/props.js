"use strict";
/**
 * The camera and HomeBase settings Home Assistant gets as entities - like the old Eufy integration had. Only those the
 * device really has (Eufy's own property list for its model), with Eufy's own description of each (type, range, choices),
 * so the integration makes the right kind of entity and nothing dead. Values come from what Eufy pushes or already has -
 * nothing is polled, no battery camera is woken for them.
 */

// device properties, read (and written when Eufy says it can be)
const DEVICE = [
  // read only
  "personName", "batteryTemperature", "batteryIsCharging", "chargingStatus", "lastChargingDays", "lastChargingTotalEvents",
  "lastChargingRecordedEvents", "lastChargingFalseEvents", "wifiRssi", "wifiSignalLevel", "powerSource",
  "detectionStatisticsWorkingDays", "detectionStatisticsDetectedEvents", "detectionStatisticsRecordedEvents",
  // switches
  "enabled", "motionDetection", "motionDetectionTypeHuman", "motionDetectionTypeHumanRecognition", "motionDetectionTypePet",
  "motionDetectionTypeVehicle", "motionDetectionTypeAllOtherMotions", "petDetection", "soundDetection", "audioRecording",
  "statusLed", "autoNightvision", "antitheftDetection", "light", "microphone", "speaker", "motionTracking", "videoWdr",
  "notificationPerson", "notificationPet", "notificationVehicle", "notificationRing", "notificationMotion", "notificationAllOtherMotion",
  "chimeIndoor", "chimeHomebase",
  // choices and numbers
  "powerWorkingMode", "videoStreamingQuality", "videoRecordingQuality", "nightvision", "motionDetectionSensitivity",
  "motionDetectionType", "notificationType", "speakerVolume", "ringtoneVolume", "chimeHomebaseRingtoneVolume",
  "recordingClipLength", "recordingRetriggerInterval", "recordingEndClipMotionStops", "notificationIntervalTime",
];

const STATION = ["alarmVolume", "promptVolume", "alarmTone", "timeFormat", "autoEndAlarm", "turnOffAlarmWithButton",
  "notificationSwitchModeApp", "notificationSwitchModeSchedule", "notificationSwitchModeGeofence"];

/** Eufy's description of one property, cut to what Home Assistant needs. */
function describe(m) {
  if (!m) return null;
  const out = { type: m.type, writeable: !!m.writeable };
  if (m.min !== undefined) out.min = m.min;
  if (m.max !== undefined) out.max = m.max;
  if (m.steps !== undefined) out.step = m.steps;
  if (m.unit !== undefined) out.unit = m.unit;
  if (m.states && typeof m.states === "object") out.states = m.states;
  return out;
}

/** The listed properties this device (or station) has: {values, meta}. Never asks the device - only its known values. */
function exposed(obj, names) {
  const values = {}, meta = {};
  let all = {};
  try { all = obj.getProperties() || {}; } catch (_e) { all = {}; }
  for (const n of names) {
    let has = false;
    try { has = obj.hasProperty(n); } catch (_e) { has = false; }
    if (!has) continue;
    let m = null;
    try { m = describe(obj.getPropertyMetadata(n)); } catch (_e) { m = null; }
    if (!m) continue;
    meta[n] = m;
    if (all[n] !== undefined && all[n] !== null) values[n] = all[n];
  }
  return { values, meta };
}

module.exports = { DEVICE, STATION, exposed, describe };
