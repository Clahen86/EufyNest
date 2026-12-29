"use strict";
/**
 * People on a visit seen by several cameras (or several clips of one): how many different ones. Each clip gives the
 * persons in its fullest frame (all different - they stood there at once) and, with body and clothes on, a re-ID print for each. A person on another
 * clip whose print is close enough is the same person (one at most per clip); the rest are someone else.
 * Without prints for every clip: the most persons in one frame on any camera (one person on two cameras is one person).
 * The prints are OSNet-AIN's on every level, not SigLIP2's: up to 6 crops a clip, on every clip with people - 0.2 s a crop
 * against SigLIP2's 1.1 s, and Let has no SigLIP2. Counting only needs "clearly someone else", which OSNet's tuned
 * thresholds below already give; SigLIP2 is kept for naming a person without a face (hints.js).
 */
const { cosine, LOOK } = require("./hints");

// Another camera sees a person from another side and distance: the doorbell's close-up against the drive's whole body
// gave 0.40-0.57 for the same person on real visits - as low as two different people often are. So a person counts as
// someone else only when they are unlike everyone on the other cameras (below LOOK.unlike); anything closer is the same
// person. Never fewer than today's count (the most at once on one camera) - sometimes the right number above it.
const SAME = LOOK.unlike;

/** seen: [{sn, n, looks: [print] | null}] -> the number of different people */
function countAcross(seen, same = SAME) {
  const list = (seen || []).filter((s) => s && s.n > 0);
  const most = list.reduce((m, s) => Math.max(m, s.n), 0);
  if (list.length < 2 || list.some((s) => !Array.isArray(s.looks) || !s.looks.length)) return most;
  // every person with a print is a person; persons past the printed ones (more than 4 at once) are others on top
  let extra = 0;
  const people = [];
  for (const s of list) {
    const k = people.length;  // (the clip: persons of one frame are never one person)
    s.looks.slice(0, s.n).forEach((look) => people.push({ clip: k, look }));
    extra += Math.max(0, s.n - s.looks.length);
  }
  // the closest pairs first: a person joins a group that has nobody from their own clip
  const pairs = [];
  for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
    if (people[i].clip === people[j].clip) continue;
    const c = cosine(people[i].look, people[j].look);
    if (c >= same) pairs.push([c, i, j]);
  }
  pairs.sort((a, b) => b[0] - a[0]);
  const group = people.map((_p, i) => i);
  const root = (i) => (group[i] === i ? i : (group[i] = root(group[i])));
  const cams = people.map((p) => new Set([p.clip]));
  for (const [, i, j] of pairs) {
    const a = root(i), b = root(j);
    if (a === b || [...cams[a]].some((c) => cams[b].has(c))) continue;
    group[b] = a;
    for (const c of cams[b]) cams[a].add(c);
  }
  const n = new Set(people.map((_p, i) => root(i))).size + extra;
  return Math.max(most, n);
}

/**
 * The different people of one clip from its tracks (tracks.personTracks) and a body print for each. One camera, one
 * clip: on this household's clips the same person's tracks were 0.52-0.86 alike (front and back, a dog in the box at the
 * low end), different people 0.37-0.58 - they overlap. So a track counts as someone else only when it is clearly unlike
 * (below ONE_CLIP against one of a group's tracks); the frame with most persons stays the floor (pipeline) for people
 * standing together. Time isn't trusted: a track can jump from one person to another (a child passing the adult).
 * -> {n, looks} (a print per person: its largest track's)
 */
const ONE_CLIP = 0.45;
function clipPeople(tracks, prints, same = ONE_CLIP) {
  const list = (tracks || []).map((t, i) => ({ ...t, look: prints && prints[i] })).filter((t) => Array.isArray(t.look) && t.look.length);
  if (!list.length) return { n: 0, looks: [] };
  let groups = list.map((t) => [t]);
  // the closest two groups join while all their pairs are alike enough (complete linkage: no chaining A~X~B into one)
  for (;;) {
    let best = null;
    for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) {
      let low = 1;
      for (const x of groups[a]) for (const y of groups[b]) low = Math.min(low, cosine(x.look, y.look));
      if (low >= same && (!best || low > best[0])) best = [low, a, b];
    }
    if (!best) break;
    groups[best[1]].push(...groups[best[2]]);
    groups = groups.filter((_g, k) => k !== best[2]);
  }
  const people = groups.map((g) => g.reduce((m, t) => (t.area > m.area ? t : m)).look);
  return { n: people.length, looks: people };
}

module.exports = { countAcross, clipPeople, SAME, ONE_CLIP };
