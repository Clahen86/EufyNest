"""EufyNest: constants."""

DOMAIN = "eufy_nest"
CARD_URL = "/eufy_nest/eufy-nest-card.js"
SIGNAL_UPDATE = "eufy_nest_update_{}"  # .format(entry_id): something changed - entities look again

# Eufy's guard modes (the HomeBase's "guardMode")
GUARD_AWAY, GUARD_HOME, GUARD_DISARMED = 0, 1, 63
GUARD_NAMES = {0: "away", 1: "home", 2: "schedule", 3: "custom_1", 4: "custom_2", 5: "custom_3", 47: "geofencing", 63: "disarmed"}

# What comes after the basic version - each one off until it is built and turned on (entry.options[...]).
# Basic mode ("only cameras") is everything with these off.
FEATURES = {"clips": False, "detection": False, "faces": False, "presence": False}
EVENT_KINDS = ("motion", "person", "ring", "pet", "vehicle")
EVENT_HOLD_S = 30  # a motion/person/ring shows as on this long, unless Eufy says it's over sooner

# The add-on's feature settings - set here (all settings in one place) and sent to the add-on (PUT /settings)
ADDON_SETTINGS = {
    "clips": False, "detect": False, "clip_hours": 24, "clip_max_mb": 500, "visit_gap_seconds": 90,
    "keep_ready": False, "frigate": False, "live_max_seconds": 120, "check_minutes": 10,
}

# ALL settings, kept in the add-on (/data/settings.json) and mirrored here both ways: the add-on's page and this
# integration's advanced form change the same values - never two places with two answers
SYNCED = {
    **ADDON_SETTINGS,
    "notify": [], "notify_on": ["person", "ring", "package"], "notify_skip_known": False, "quick_responses": {},
    "animals_notify_unknown": False, "recognition": "auto", "reid": False, "bodyplus": False, "allframes": False,
    "faces": False, "face_engines": "builtin", "builtin_threshold": 0.4, "compreface_url": "", "compreface_key": "", "face_threshold": 0.85,
    "household": [], "household_persons": [], "guests": [], "presence": False, "presence_persons": False, "camera_roles": {},
    "plates": False, "motorapi_key": "", "vegvesen_key": "", "dvla_key": "", "frigate_findings": False,
    "log_level": "info",
}
