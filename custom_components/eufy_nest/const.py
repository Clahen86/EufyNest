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
