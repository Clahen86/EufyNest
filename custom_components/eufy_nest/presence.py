"""Home or away, per known person - from the cameras (and, in device_tracker.py, the person's phone).

A camera is given a role for presence (the integration's options): it watches the door ("door": coming towards it is
arriving), it watches the drive or garden outside ("outside_in": towards it is arriving, "outside_out": towards it is
leaving), or it isn't used ("none").

Each named person gets their own direction, from their own tracks (the add-on's person_tracks: one per person followed
through a clip, with the name of the face found on it). Two people on one visit can go two ways - one comes in while the
other goes out. Per person:
  1. several cameras with a role: the order the person was first seen on each (the clock time in the clip - not the order
     Eufy's events came in: a battery camera reports seconds late). Outside then door is arriving, door then outside is
     leaving; door, outside, door is out and back (nothing changes)
  2. one camera: the person's size and where their feet go in the picture - growing / coming down the picture is towards
     the camera, shrinking / going up is away; what "towards" means is the camera's role. A box cut off by the picture's
     border doesn't count on that side (someone walking out of the picture shrinks, but isn't going away)
  3. a known person who rang is arriving (unless their own tracks clearly show them leaving)
A name that can't be tied to a track gets the visit's direction (the old rule: ring, the cameras' order, the largest
person's size). Anything unclear, or a name that is only "maybe", never changes anyone's state. Unknown persons get
nothing. Someone leaving by a door without a camera isn't seen.
  (out, then in again on one visit - the door after the walk outside: whoever is away is home again, came_back; out once
  more after that counts from there)
  4. someone who is away and is surely recognised at the door, later and with no clear direction, has come home (at_door:
     device_tracker.py asks it only for a person who is away)

The boundary line ("Grænse", optional, drawn per camera on the add-on's page): the visit says which cameras have one
(visit["boundary"]) and, per track, whether the line could be used on it (bounded) and when its feet crossed it
(crossed / crossings: {dir: "out"|"in", at}). With a line anywhere in the house, a person is only leaving once their own
feet crossed it outwards - stepping out of the front door and straight back (the clip ended before the return) is no
longer away ("no_crossing": nothing changes). Crossing it inwards is arriving. Arriving without crossing (at the door, a
ring) is arriving as before. When the line's cameras saw the person but the line couldn't be used on any of their frames
(a turning camera that couldn't be matched), the old rules decide that visit. No line anywhere: everything as before.
"""

from __future__ import annotations

from typing import Any

ROLES = ("none", "door", "outside_in", "outside_out")
GROW = 1.3  # the last size over the first: this much bigger is towards the camera (1/GROW: away from it)
MOVE = 0.12  # the feet (the box's bottom) this share of the picture's height lower: towards the camera (higher: away)
SIDE = 0.2  # a box last seen at the border this close to the left/right side walked out of the picture sideways
RETURN_S = 20  # seen outside and then at the door again at least this long after stepping out: came back (sooner: the same walk out)
LEAVE_GRACE_S = 600  # "leaving" counts after 10 minutes without being seen arriving again (or at once: the phone left too)
CONF = {"at_door": 0.6, "ring": 0.95, "order": 0.85, "size": 0.7, "move": 0.6, "both": 0.8, "crossed": 0.95}


def _towards_means(role: str) -> str | None:
    return {"door": "arriving", "outside_in": "arriving", "outside_out": "leaving"}.get(role)


def _flip(d: str) -> str:
    return "leaving" if d == "arriving" else "arriving"


def _kind(role: str) -> str:
    return "door" if role == "door" else "outside"


def _collapse(xs: list) -> list:
    out: list = []
    for x in xs:
        if not out or out[-1] != x:
            out.append(x)
    return out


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


def size_cue(areas: list[float], edges: list[bool] | None = None) -> str | None:
    """'towards' / 'away' by size, the border taken into account: growing is measured from the first box that isn't cut
    off (someone stepping into the picture grows without coming closer), shrinking up to the last box that isn't (someone
    walking out of the picture shrinks without going away). A cut-off box on the near side (close up) is fine."""
    areas = list(areas or [])
    edges = list(edges or [False] * len(areas))
    if len(areas) < 2:
        return None
    inside = [i for i, e in enumerate(edges) if not e]
    towards = bool(inside) and inside[0] < len(areas) - 1 and areas[-1] >= areas[inside[0]] * GROW
    away = bool(inside) and inside[-1] > 0 and areas[inside[-1]] <= areas[0] / GROW
    if towards == away:
        return None
    return "towards" if towards else "away"


def move_cue(bottoms: list[float], centers: list[list[float]] | None = None, edge_end: bool = False) -> str | None:
    """'towards' / 'away' by where the feet go: down the picture is closer to the camera, up is further off. Walking out
    of the picture sideways says nothing about away."""
    b = list(bottoms or [])
    if len(b) < 2:
        return None
    d = b[-1] - b[0]
    if d >= MOVE:
        return "towards"
    if d <= -MOVE:
        cx = (centers[-1][0] if centers else 0.5)
        if edge_end and (cx < SIDE or cx > 1 - SIDE):
            return None  # (out of the picture at the side: not away from the camera)
        return "away"
    return None


def track_way(t: dict[str, Any]) -> tuple[str | None, str, float]:
    """One person track -> ('towards'|'away'|None, cue, confidence). Size and movement agreeing is surer; disagreeing is
    nothing."""
    size = size_cue(t.get("areas") or [], t.get("edges"))
    move = move_cue(t.get("bottoms") or [], t.get("centers"), bool(t.get("edge_end")))
    if size and move:
        return (size, "size+move", CONF["both"]) if size == move else (None, "cues_disagree", 0.0)
    if size:
        return size, "size", CONF["size"]
    if move:
        return move, "move", CONF["move"]
    return None, "unclear", 0.0


def person_direction(tracks: list[dict[str, Any]], roles: dict[str, str], names: dict[str, str] | None = None) -> dict[str, Any]:
    """One person's own tracks (any cameras) -> {direction, how, camera, confidence, cues}. The order across cameras uses
    when the person was first seen on each (the track's clock time)."""
    names = names or {}
    used = sorted((t for t in tracks or [] if roles.get(t.get("sn"), "none") != "none"), key=lambda t: t.get("first") or 0)
    if not used:
        return {"direction": None, "how": "unclear", "camera": None, "confidence": 0.0, "cues": []}
    cam = lambda t: names.get(t.get("sn")) or t.get("sn")  # noqa: E731
    last = cam(used[-1])
    cues = []
    for t in used:
        way, cue, conf = track_way(t)
        means = _towards_means(roles.get(t.get("sn"), "none"))
        d = (means if way == "towards" else _flip(means)) if way and means else None
        cues.append({"camera": cam(t), "at": t.get("first"), "cue": cue, "direction": d, "confidence": conf})
    kinds = _collapse([_kind(roles.get(t.get("sn"), "none")) for t in used])
    if len(kinds) > 1:
        if kinds == ["outside", "door"]:
            return {"direction": "arriving", "how": "order", "camera": last, "confidence": CONF["order"], "cues": cues}
        if kinds == ["door", "outside"]:
            # out at the door, and the last time outside coming back towards the house (the bin taken out): out and back
            outside = [c for t, c in zip(used, cues) if _kind(roles.get(t.get("sn"), "none")) == "outside"]
            if outside and outside[-1]["direction"] == "arriving":
                return {"direction": None, "how": "out_and_back", "camera": last, "confidence": 0.0, "cues": cues}
            return {"direction": "leaving", "how": "order", "camera": last, "confidence": CONF["order"], "cues": cues}
        if kinds[0] == kinds[-1] == "door":
            return {"direction": None, "how": "out_and_back", "camera": last, "confidence": 0.0, "cues": cues}
        return {"direction": None, "how": "order_unclear", "camera": last, "confidence": 0.0, "cues": cues}
    # one kind of camera: each track's own cues, in time order
    clear = [c for c in cues if c["direction"]]
    seq = _collapse([c["direction"] for c in clear])
    if not seq:
        return {"direction": None, "how": "unclear", "camera": last, "confidence": 0.0, "cues": cues}
    if "leaving" in seq and seq[-1] == "arriving":
        return {"direction": None, "how": "out_and_back", "camera": last, "confidence": 0.0, "cues": cues}
    end = clear[-1]
    return {"direction": end["direction"], "how": end["cue"], "camera": end["camera"], "confidence": end["confidence"], "cues": cues}


def _camera_order(visit: dict[str, Any], roles: dict[str, str]) -> list[str]:
    """The visit's cameras with a role, in the order someone was first seen on them: the tracks' clock times where every
    one has a track, else the order of Eufy's events."""
    cams = [c.get("sn") for c in visit.get("cameras") or [] if roles.get(c.get("sn"), "none") != "none"]
    first: dict[str, float] = {}
    for t in visit.get("person_tracks") or []:
        if t.get("sn") and t.get("first") is not None:
            first[t["sn"]] = min(first.get(t["sn"], t["first"]), t["first"])
    if cams and all(sn in first for sn in cams):
        return sorted(cams, key=lambda sn: first[sn])
    return cams


def infer(visit: dict[str, Any], roles: dict[str, str]) -> dict[str, Any]:
    """The whole visit's direction {direction: arriving|leaving|None, how, camera, confidence} - for a name that can't be
    tied to a track of its own."""
    names = {c.get("sn"): c.get("name") or c.get("sn") for c in visit.get("cameras") or []}
    cams = [c.get("sn") for c in visit.get("cameras") or []]
    used = _camera_order(visit, roles)
    last = names.get(used[-1]) if used else (names.get(cams[-1]) if cams else None)
    if visit.get("rang"):
        return {"direction": "arriving", "how": "ring", "camera": last, "confidence": CONF["ring"]}
    kinds = ["door" if roles.get(sn) == "door" else "outside" for sn in used]
    if "door" in kinds and "outside" in kinds:
        if kinds.index("outside") < kinds.index("door") and kinds[-1] == "door":
            return {"direction": "arriving", "how": "order", "camera": last, "confidence": CONF["order"]}
        if kinds.index("door") < kinds.index("outside") and kinds[-1] == "outside":
            return {"direction": "leaving", "how": "order", "camera": last, "confidence": CONF["order"]}
        return {"direction": None, "how": "order_unclear", "camera": last, "confidence": 0.0}
    # one camera with a role (or several of the same kind): the person's size on its clips
    for t in reversed(visit.get("tracks") or []):
        role = roles.get(t.get("sn"), "none")
        means = _towards_means(role)
        way = track_direction(t.get("areas") or [])
        if means and way:
            return {"direction": means if way == "towards" else _flip(means), "how": "size", "camera": names.get(t.get("sn")),
                    "confidence": CONF["size"]}
    return {"direction": None, "how": "unclear", "camera": last, "confidence": 0.0}


def _crossings(tracks: list[dict[str, Any]], lines: set) -> list[tuple[float, str, str]]:
    """Every crossing of the tracks on the cameras with a line: [(at, "out"|"in", sn)], oldest first."""
    out = []
    for t in tracks or []:
        if t.get("sn") not in lines:
            continue
        for c in t.get("crossings") or ([t["crossed"]] if t.get("crossed") else []):
            if (c or {}).get("dir") in ("out", "in"):
                out.append((c.get("at") or t.get("last") or 0, c["dir"], t.get("sn")))
    return sorted(out, key=lambda x: x[0])


def boundary(visit: dict[str, Any], tracks: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The boundary line on this visit for these tracks: None - no line in the house, or the line's cameras saw the tracks but
    the line couldn't be used on any of them (the old rules then); else {dir: "out"|"in"|None (no crossing), at, camera}."""
    lines = set(visit.get("boundary") or [])
    if not lines:
        return None
    on_line = [t for t in tracks or [] if t.get("sn") in lines]
    if on_line and not any(t.get("bounded") for t in on_line):
        return None  # (seen there, but no frame the line could be placed on)
    names = {c.get("sn"): c.get("name") or c.get("sn") for c in visit.get("cameras") or []}
    cr = _crossings(tracks, lines)
    if not cr:
        return {"dir": None, "at": None, "camera": None}
    at, d, sn = cr[-1]
    return {"dir": d, "at": at, "camera": names.get(sn) or sn}


def _bounded(info: dict[str, Any], b: dict[str, Any] | None, own: bool) -> dict[str, Any]:
    """A direction with the boundary line taken into account. Own tracks: their last crossing decides (out: leaving, in:
    arriving); no crossing makes a leaving nothing. Not their own (an untied name): a leaving needs someone's crossing out."""
    if not b:
        return info
    crossed = {"dir": b["dir"], "at": b["at"], "camera": b["camera"]} if b["dir"] else None
    if own and b["dir"] == "out":
        return {**info, "direction": "leaving", "how": "crossed", "camera": b["camera"], "confidence": CONF["crossed"], "crossed": crossed}
    if own and b["dir"] == "in":
        return {**info, "direction": "arriving", "how": "crossed", "camera": b["camera"], "confidence": CONF["crossed"], "crossed": crossed}
    if info.get("direction") == "leaving" and b["dir"] != "out":
        return {**info, "direction": None, "how": "no_crossing", "confidence": 0.0}
    return {**info, **({"crossed": crossed} if crossed else {})}


def person_info(visit: dict[str, Any], roles: dict[str, str], name: str, visit_info: dict[str, Any] | None = None) -> dict[str, Any]:
    """One named person's direction on this visit: their own tracks, else (no track tied to the name) the visit's."""
    names = {c.get("sn"): c.get("name") or c.get("sn") for c in visit.get("cameras") or []}
    tracks = visit.get("person_tracks") or []
    own, alone = _own(visit, name), _alone(visit)
    vi = visit_info if visit_info is not None else infer(visit, roles)
    # when it happened (ms): the person's last sighting, else the visit's end - what is newer, camera or phone, wins
    at = max((t.get("last") or 0 for t in own), default=0) or visit.get("end") or visit.get("start")
    vi = {**vi, "at": at}
    if not own:
        return {**_bounded(vi, boundary(visit, tracks), False), "tied": False}
    # out, in and then out again on one visit: what came before the last time in is over - only the way after it counts
    # (out and in, and no more: nothing here - device_tracker.py asks came_back() for someone who is away)
    line = _in_order(own, roles)
    back = _returned(line, roles)
    if back is not None:
        if not any(_kind(roles.get(t.get("sn"), "none")) == "outside" for t in line[back:]):
            return {"direction": None, "how": "out_and_back", "camera": names.get(line[-1].get("sn")), "confidence": 0.0, "tied": True, "at": at}
        own = line[back:]
    b = boundary(visit, own)
    d = _bounded({**person_direction(own, roles, names), "tied": True, "at": at}, b, True)
    if visit.get("rang") and d["direction"] != "leaving":
        return {**d, "direction": "arriving", "how": "ring", "confidence": CONF["ring"]}
    if d["direction"] == "leaving" and _maybe_back(tracks, own, roles, name):
        return {**d, "direction": None, "how": "maybe_back", "confidence": 0.0}
    if not d["direction"] and d["how"] not in ("out_and_back", "no_crossing") and alone and vi.get("direction"):
        # (alone, own tracks unclear: the cameras' order still says it - the line too)
        return {**_bounded(vi, b, True), "tied": True, "cues": d.get("cues")}
    return d


def at_door(visit: dict[str, Any], roles: dict[str, str], name: str) -> dict[str, Any] | None:
    """A surely named person whose last sighting on this visit is at the door, whichever way they seemed to go: {at, camera}.
    None: last seen outside, only "maybe", or a walk back that may be somebody else's. For someone who is away it means they
    are back (a case: outside saw a person without a name, the door knew her, two counted - "unclear", and she stayed away)."""
    p = next((p for p in visit.get("people") or [] if p and p.get("name") == name), None)
    if not p or p.get("maybe"):
        return None
    names = {c.get("sn"): c.get("name") or c.get("sn") for c in visit.get("cameras") or []}
    used = [t for t in visit.get("person_tracks") or [] if roles.get(t.get("sn"), "none") != "none"
            and (t.get("name") == name or (not t.get("name") and t.get("like") == name))]
    if used:
        last = max(used, key=lambda t: t.get("last") or t.get("first") or 0)
        if roles.get(last.get("sn")) != "door":
            return None
        return {"at": last.get("last") or last.get("first") or visit.get("end") or visit.get("start"), "camera": names.get(last.get("sn"))}
    # the face without a track of its own: only when the door is the only camera that saw anybody
    cams = {c.get("sn") for c in visit.get("cameras") or [] if roles.get(c.get("sn"), "none") != "none"}
    if cams and all(roles.get(sn) == "door" for sn in cams):
        return {"at": visit.get("end") or visit.get("start"), "camera": names.get(next(iter(cams)))}
    return None


def _returned(tracks: list[dict[str, Any]], roles: dict[str, str]) -> int | None:
    """Out and in again on one visit: the index (by time) of the door track that is the last coming back, or None. The
    door must see them after the last outside sighting, RETURN_S after they stepped out, and not walking away from it."""
    found, went = None, None  # went: when the walk outside began, outside_end: the last sighting out there
    outside_end, door = 0.0, False  # door: seen at the door before it (someone who comes from outside is just arriving)
    for i, t in enumerate(tracks):
        first, last = t.get("first") or 0, t.get("last") or t.get("first") or 0
        if _kind(roles.get(t.get("sn"), "none")) == "outside":
            if door:
                went, outside_end = (first if went is None else went), max(outside_end, last)
            continue
        door = True
        if went is not None and first >= outside_end and first - went >= RETURN_S * 1000 and track_way(t)[0] != "away":
            found, went, outside_end = i, None, 0.0
    return found


def came_back(visit: dict[str, Any], roles: dict[str, str], name: str) -> dict[str, Any] | None:
    """A surely named person who was outside and was last seen back at the door, on their own tracks: {at, camera}. They are
    home - also when the same visit had just set them away (a case: out, then in again 48 s later, and he stayed away)."""
    p = next((p for p in visit.get("people") or [] if p and p.get("name") == name), None)
    if not p or p.get("maybe"):
        return None
    own = _in_order(_own(visit, name), roles)
    i = _returned(own, roles)
    if i is None or any(_kind(roles.get(t.get("sn"), "none")) == "outside" for t in own[i:]):
        return None
    t = own[-1]
    names = {c.get("sn"): c.get("name") or c.get("sn") for c in visit.get("cameras") or []}
    return {"at": t.get("last") or t.get("first"), "camera": names.get(t.get("sn"))}


def _in_order(tracks: list[dict[str, Any]], roles: dict[str, str]) -> list[dict[str, Any]]:
    return sorted((t for t in tracks if roles.get(t.get("sn"), "none") != "none"), key=lambda t: t.get("first") or 0)


def _own(visit: dict[str, Any], name: str) -> list[dict[str, Any]]:
    """A named person's tracks: with their face, or an unnamed one the body re-ID says is surely them (the add-on's like);
    all of them when they were the only one on the visit."""
    tracks = visit.get("person_tracks") or []
    own = [t for t in tracks if t.get("name") == name or (not t.get("name") and t.get("like") == name)]
    return own or (list(tracks) if _alone(visit) else [])


def _alone(visit: dict[str, Any]) -> bool:
    return len([p for p in visit.get("people") or [] if p]) <= 1 and (visit.get("crowd") or 0) <= 1


def _maybe_back(tracks: list[dict[str, Any]], own: list[dict[str, Any]], roles: dict[str, str], name: str) -> bool:
    """Leaving, but after their last own sighting an unnamed person comes towards the house that the body re-ID can't tell
    apart from them (no print, too small, in between): it may be them coming back - never set away on that. Only one the
    re-ID calls clearly someone else ("different"), or that is surely another named person (like), lets the leaving stand."""
    end = max((t.get("last") or 0 for t in own), default=0)
    for t in tracks:
        if t.get("name") or (t.get("first") or 0) <= end or t.get("like") not in (None, name):
            continue
        means = _towards_means(roles.get(t.get("sn"), "none"))
        way, _cue, _conf = track_way(t)
        if not means or not way or (means if way == "towards" else _flip(means)) != "arriving":
            continue
        verdict = next((r.get("verdict") for r in t.get("reid") or [] if r.get("name") == name), None)
        if verdict != "different":
            return True
    return False


def changes(visit: dict[str, Any], roles: dict[str, str]) -> tuple[list[tuple[str, str, dict[str, Any]]], list[tuple[str, str]]]:
    """([(name, home|not_home, info)], [(name, why not)]) - only known names (not "maybe"), only a clear direction, each
    person by their own direction."""
    vi = infer(visit, roles)
    done, skipped, seen = [], [], set()
    for p in visit.get("people") or []:
        name = (p or {}).get("name")
        if not name or name in seen:
            continue  # an unknown person never gets a presence
        seen.add(name)
        if p.get("maybe"):
            skipped.append((name, "maybe"))
            continue
        info = person_info(visit, roles, name, vi)
        if not info["direction"]:
            skipped.append((name, info["how"]))
            continue
        done.append((name, "home" if info["direction"] == "arriving" else "not_home", info))
    return done, skipped
