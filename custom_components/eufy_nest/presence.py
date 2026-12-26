"""Home or away, per known person - from the cameras only.

A camera is given a role for presence (the integration's options): it watches the door ("door": coming towards it is
arriving), it watches the drive or garden outside ("outside_in": towards it is arriving, "outside_out": towards it is
leaving), or it isn't used ("none").

The direction of a visit:
  1. a known person rang: arriving
  2. several cameras with a role: the order they saw it - outside then door is arriving, door then outside is leaving
  3. one camera: the person's size across the clip's frames - growing is towards the camera, shrinking away from it;
     what "towards" means is the camera's role
Anything else is unclear - and unclear, or a name that is only "maybe", never changes anyone's state: away only after a
confirmed leaving, never by a timeout. Someone leaving by a door without a camera isn't seen.
"""

from __future__ import annotations

from typing import Any

ROLES = ("none", "door", "outside_in", "outside_out")
GROW = 1.3  # the last size over the first: this much bigger is towards the camera (1/GROW: away from it)


def _towards_means(role: str) -> str | None:
    return {"door": "arriving", "outside_in": "arriving", "outside_out": "leaving"}.get(role)


def _flip(d: str) -> str:
    return "leaving" if d == "arriving" else "arriving"


def track_direction(areas: list[float | None]) -> str | None:
    """'towards' / 'away' from a person's sizes over the frames, or None when it's not clear."""
    seen = [a for a in areas or [] if a]
    if len(seen) < 2:
        return None
    first, last = seen[0], seen[-1]
    if last >= first * GROW:
        return "towards"
    if last <= first / GROW:
        return "away"
    return None


def infer(visit: dict[str, Any], roles: dict[str, str]) -> dict[str, Any]:
    """{direction: arriving|leaving|None, how, camera, confidence} for one visit."""
    cams = [c.get("sn") for c in visit.get("cameras") or []]
    names = {c.get("sn"): c.get("name") or c.get("sn") for c in visit.get("cameras") or []}
    used = [sn for sn in cams if roles.get(sn, "none") != "none"]
    last = names.get(used[-1]) if used else (names.get(cams[-1]) if cams else None)
    if visit.get("rang"):
        return {"direction": "arriving", "how": "ring", "camera": last, "confidence": 0.95}
    kinds = ["door" if roles.get(sn) == "door" else "outside" for sn in used]
    if "door" in kinds and "outside" in kinds:
        if kinds.index("outside") < kinds.index("door") and kinds[-1] == "door":
            return {"direction": "arriving", "how": "order", "camera": last, "confidence": 0.85}
        if kinds.index("door") < kinds.index("outside") and kinds[-1] == "outside":
            return {"direction": "leaving", "how": "order", "camera": last, "confidence": 0.85}
        return {"direction": None, "how": "order_unclear", "camera": last, "confidence": 0.0}
    # one camera with a role (or several of the same kind): the person's size on its clips
    for t in reversed(visit.get("tracks") or []):
        role = roles.get(t.get("sn"), "none")
        means = _towards_means(role)
        way = track_direction(t.get("areas") or [])
        if means and way:
            return {"direction": means if way == "towards" else _flip(means), "how": "size", "camera": names.get(t.get("sn")),
                    "confidence": 0.7}
    return {"direction": None, "how": "unclear", "camera": last, "confidence": 0.0}


def changes(visit: dict[str, Any], roles: dict[str, str]) -> tuple[list[tuple[str, str, dict[str, Any]]], list[tuple[str, str]]]:
    """([(name, home|not_home, info)], [(name, why not)]) - only known names (not "maybe"), only a clear direction."""
    info = infer(visit, roles)
    done, skipped = [], []
    for p in visit.get("people") or []:
        name = p.get("name")
        if not name:
            continue  # an unknown person never gets a presence
        if p.get("maybe"):
            skipped.append((name, "maybe"))
            continue
        if not info["direction"]:
            skipped.append((name, info["how"]))
            continue
        done.append((name, "home" if info["direction"] == "arriving" else "not_home", info))
    return done, skipped
