"""Every camera and HomeBase setting Eufy has for that model - like the old Eufy integration: Eufy's recognised person,
battery details, the switches, choices and numbers, and the HomeBase's reboot / alarm-off buttons.

Which ones a device gets, and what kind of entity, comes from the add-on (Eufy's own description of each property for the
model: on/off and writable -> a switch, choices -> a select, a range -> a number, read-only -> a sensor) - so no dead
entities. The values are what Eufy pushes: nothing is polled, no battery camera is woken for them. A change is sent to the
add-on (set_property) and shown at once; Eufy's push confirms it.
"""

from __future__ import annotations

from typing import Any

from homeassistant.const import EntityCategory

from .client import AddonError

C, D = EntityCategory.CONFIG, EntityCategory.DIAGNOSTIC

# property -> (translation key, category, enabled by default, extra)
PROPS: dict[str, tuple[str, EntityCategory | None, bool, dict[str, Any]]] = {
    # read only
    "personName": ("person", None, True, {"icon": "mdi:account-search"}),
    "batteryTemperature": ("battery_temperature", D, True, {"device_class": "temperature", "unit": "°C"}),
    "chargingStatus": ("charging_status", D, True, {}),
    "powerSource": ("power_source", D, True, {}),
    "lastChargingDays": ("last_charging_days", D, True, {"unit": "d"}),
    "lastChargingTotalEvents": ("events_since_charging", D, False, {}),
    "lastChargingRecordedEvents": ("recordings_since_charging", D, False, {}),
    "lastChargingFalseEvents": ("false_events_since_charging", D, False, {}),
    "detectionStatisticsWorkingDays": ("working_days", D, False, {}),
    "detectionStatisticsDetectedEvents": ("detected_events", D, False, {}),
    "detectionStatisticsRecordedEvents": ("recorded_events", D, False, {}),
    # switches
    "enabled": ("enabled", C, True, {}),
    "motionDetection": ("motion_detection", C, True, {}),
    "motionDetectionTypeHuman": ("detect_person", C, True, {}),
    "motionDetectionTypeHumanRecognition": ("detect_face", C, True, {}),
    "motionDetectionTypePet": ("detect_pet", C, True, {}),
    "motionDetectionTypeVehicle": ("detect_vehicle", C, True, {}),
    "motionDetectionTypeAllOtherMotions": ("detect_other", C, True, {}),
    "petDetection": ("pet_detection", C, True, {}),
    "soundDetection": ("sound_detection", C, True, {}),
    "audioRecording": ("audio_recording", C, True, {}),
    "statusLed": ("status_led", C, True, {}),
    "autoNightvision": ("auto_night_vision", C, True, {}),
    "antitheftDetection": ("anti_theft", C, True, {}),
    "light": ("light", C, True, {}),
    "microphone": ("microphone", C, True, {}),
    "speaker": ("speaker", C, True, {}),
    "motionTracking": ("motion_tracking", C, True, {}),
    "videoWdr": ("wdr", C, False, {}),
    "recordingEndClipMotionStops": ("end_clip_when_motion_stops", C, True, {}),
    "chimeIndoor": ("chime_indoor", C, True, {}),
    "chimeHomebase": ("chime_homebase", C, True, {}),
    "notificationPerson": ("notify_person", C, False, {}),
    "notificationPet": ("notify_pet", C, False, {}),
    "notificationVehicle": ("notify_vehicle", C, False, {}),
    "notificationRing": ("notify_ring", C, False, {}),
    "notificationMotion": ("notify_motion", C, False, {}),
    "notificationAllOtherMotion": ("notify_other", C, False, {}),
    # choices and numbers
    "powerWorkingMode": ("power_mode", C, True, {}),
    "videoStreamingQuality": ("streaming_quality", C, True, {}),
    "videoRecordingQuality": ("recording_quality", C, True, {}),
    "nightvision": ("night_vision", C, True, {}),
    "motionDetectionSensitivity": ("motion_sensitivity", C, True, {}),
    "motionDetectionType": ("motion_type", C, True, {}),
    "notificationType": ("notification_type", C, False, {}),
    "speakerVolume": ("speaker_volume", C, True, {}),
    "ringtoneVolume": ("ringtone_volume", C, True, {}),
    "chimeHomebaseRingtoneVolume": ("homebase_ringtone_volume", C, True, {}),
    "recordingClipLength": ("clip_length", C, True, {"unit": "s"}),
    "recordingRetriggerInterval": ("retrigger_interval", C, True, {"unit": "s"}),
    "notificationIntervalTime": ("notification_interval", C, False, {}),
    # HomeBase
    "alarmVolume": ("alarm_volume", C, True, {}),
    "promptVolume": ("prompt_volume", C, True, {}),
    "alarmTone": ("alarm_tone", C, True, {}),
    "timeFormat": ("time_format", C, False, {}),
    "autoEndAlarm": ("auto_end_alarm", C, True, {}),
    "turnOffAlarmWithButton": ("alarm_off_button", C, True, {}),
    "notificationSwitchModeApp": ("notify_mode_app", C, False, {}),
    "notificationSwitchModeSchedule": ("notify_mode_schedule", C, False, {}),
    "notificationSwitchModeGeofence": ("notify_mode_geofence", C, False, {}),
}

# HomeBase buttons: command -> (translation key, the station command it needs)
BUTTONS = {"reboot": ("reboot", "stationReboot"), "alarm_off": ("alarm_off", "stationTriggerAlarmSound")}


def kind(meta: dict[str, Any]) -> str | None:
    """The entity a property becomes, from Eufy's description of it."""
    if not meta:
        return None
    t, w = meta.get("type"), meta.get("writeable")
    if w and t == "boolean":
        return "switch"
    if w and t == "number" and meta.get("states"):
        return "select"
    if w and t == "number":
        return "number" if meta.get("min") is not None and meta.get("max") is not None else None
    if not w and t in ("number", "string", "boolean"):
        return "sensor"
    return None


def found(client, platform: str) -> list[tuple[str, str, bool, dict[str, Any]]]:
    """(sn, property, is_station, meta) for every listed property of this platform the devices really have."""
    out = []
    for is_station, items in ((False, client.devices), (True, client.stations)):
        for sn, d in items.items():
            for name, meta in (d.get("props_meta") or {}).items():
                if name in PROPS and kind(meta) == platform:
                    out.append((sn, name, is_station, meta))
    return out


def unit(meta: dict[str, Any], name: str) -> str | None:
    """Eufy's unit in Home Assistant's spelling ("sec" -> "s")."""
    u = meta.get("unit") or PROPS[name][3].get("unit")
    return {"sec": "s", "seconds": "s", "second": "s", "minutes": "min", "days": "d", "℃": "°C"}.get(u, u)


def label(meta: dict[str, Any], value: Any) -> Any:
    """A value as Eufy names it ("Optimal Surveillance" for 1), or the value itself."""
    states = meta.get("states") or {}
    if value is None:
        return None
    return states.get(str(value), states.get(value, value)) if states else value


def value_of(meta: dict[str, Any], text: str) -> Any:
    """A choice's name back to Eufy's number."""
    for k, v in (meta.get("states") or {}).items():
        if v == text:
            return int(k) if str(k).lstrip("-").isdigit() else k
    raise ValueError(text)


class PropMixin:
    """What the setting entities share: the property's value, and writing it through the add-on."""

    prop: str
    meta: dict[str, Any]

    def _setup(self, name: str, meta: dict[str, Any]) -> None:
        key, category, enabled, extra = PROPS[name]
        self.prop, self.meta = name, meta
        self._attr_translation_key = key
        self._attr_entity_category = category
        self._attr_entity_registry_enabled_default = enabled
        if extra.get("icon"):
            self._attr_icon = extra["icon"]

    @property
    def raw(self) -> Any:
        return (self.data.get("props") or {}).get(self.prop)

    async def _write(self, value: Any) -> None:
        try:
            await self.client.call("set_property", sn=self.sn, name=self.prop, value=value)
        except AddonError as err:
            from homeassistant.exceptions import HomeAssistantError

            raise HomeAssistantError(f"Eufy didn't take it: {err}") from err
        self.data.setdefault("props", {})[self.prop] = value  # (shown at once; Eufy's push confirms it)
        self.async_write_ha_state()
