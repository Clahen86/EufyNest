"use strict";
/**
 * From the model's boxes to what a person wants to know: person, car or animal - each with its best frame.
 *
 * The model (NanoDet-Plus, COCO's 80 classes, 0-79) gives a class id, a score and a box per thing it sees. Only these
 * classes count; the rest of COCO (chairs, plants, ...) is left out. Each label has its own threshold: animals are guessed
 * more often in the dark (a person crouching read as a dog at 0.61 on a real clip), so they need more.
 */
const CLASSES = {
  0: "person",
  1: "bicycle", 3: "motorcycle",
  2: "car", 5: "car", 7: "car",                                   // car, bus, truck
  14: "animal", 15: "animal", 16: "animal", 17: "animal", 18: "animal", 19: "animal",  // bird, cat, dog, horse, sheep, cow
};
// which animal (COCO): a cat or a dog suggests the kind when an animal is named
const SPECIES = { 14: "bird", 15: "cat", 16: "dog", 17: "horse", 18: "sheep", 19: "cow" };
const THRESHOLDS = { person: 0.5, car: 0.55, bicycle: 0.55, motorcycle: 0.55, animal: 0.65 };
const ORDER = ["person", "car", "bicycle", "motorcycle", "animal"];  // which label's frame becomes the visit's picture first

const FRAME_ASPECT = 16 / 9;  // (the cameras' pictures; boxes are 0..1 of each side)
const CAR_MIN_AREA = 0.004;   // a car smaller than this share of the picture is too far to be sure of (or not a car)
// A dog walking past is a box wider than tall; a person standing, walking or crouching is taller than wide (crouching ~0.8-1.1).
// A "person" box wider than WIDE x its height needs WIDE_EXTRA more score (0.5 -> 0.65, the animals' own threshold): a clear
// person (lying, bending over) still counts, the dog read as a person at 0.5-0.6 doesn't. A box cut off at the picture's top
// or bottom is left alone - a person right at the doorbell, only head and shoulders, is wide because the picture cuts them.
const WIDE = 1.2;
const WIDE_EXTRA = 0.15;
const EDGE = 0.02;

/**
 * A "car" that can't be one: too small, much taller than wide (a person, a bike seen from the front), or a narrow box
 * around a person riding it - that's a bicycle or motorcycle. -> the label it should have, or null to drop it.
 */
function carCheck(car, persons) {
  const [y0, x0, y1, x1] = car.box;
  const w = (x1 - x0) * FRAME_ASPECT, h = y1 - y0;
  if (car.area < CAR_MIN_AREA || w <= 0 || h <= 0) return null;
  const narrow = h > w * 1.3;
  const ridden = persons.some((p) => {
    const [py0, px0, py1, px1] = p.box;
    const ix = Math.max(0, Math.min(x1, px1) - Math.max(x0, px0));
    const overlapX = ix / Math.max(1e-6, x1 - x0);  // how much of the "car" is under the person, side to side
    // (and it is under them: its top below the head, its bottom by the feet - a person walking in front of a car far
    // behind reaches far lower than it, and the car higher than the head)
    const under = y0 > py0 && Math.abs(py1 - y1) < (py1 - py0) * 0.3;
    return overlapX > 0.6 && py1 > y0 && py0 < y1 && under && (x1 - x0) < (px1 - px0) * 1.8;
  });
  if (ridden) return "bicycle";
  if (narrow) return null;
  return "car";
}

/** One frame's detections -> [{label, score, area, box}] over the thresholds. Boxes are [ymin, xmin, ymax, xmax] 0..1. */
function frameHits(classes, scores, boxes, num, thresholds = THRESHOLDS) {
  const out = [];
  for (let k = 0; k < num; k++) {
    const label = CLASSES[Math.round(classes[k])];
    if (!label || !(scores[k] >= (thresholds[label] ?? 1))) continue;
    const b = [boxes[4 * k], boxes[4 * k + 1], boxes[4 * k + 2], boxes[4 * k + 3]];
    // (personFull: the person threshold the wide rule is measured from, when `person` is read lower - detect's low persons)
    if (label === "person" && wide(b) && !(scores[k] >= (thresholds.personFull ?? thresholds.person ?? 1) + WIDE_EXTRA)) continue;
    const area = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
    out.push({ label, score: scores[k], area, box: b, ...(label === "animal" ? { species: SPECIES[Math.round(classes[k])] } : {}) });
  }
  // the car sanity check (a bicycle with its rider was taken for a car)
  // (only persons over the usual threshold: a low one, not yet followed, never makes a car a bicycle)
  const persons = out.filter((h) => h.label === "person" && !(h.score < (thresholds.personFull ?? 0)));
  return out.map((h) => (h.label === "car" ? { ...h, label: carCheck(h, persons) } : h)).filter((h) => h.label);
}

/** A box wider than tall (in the picture's own pixels), not cut off at the top or bottom. */
function wide([y0, x0, y1, x1]) {
  const w = (x1 - x0) * FRAME_ASPECT, h = y1 - y0;
  return h > 0 && w / h > WIDE && y0 >= EDGE && y1 <= 1 - EDGE;
}

/**
 * A person and an animal on the same spot of one frame: NanoDet read the same thing twice (the household's dog as a person
 * and as a dog) - only the surer of the two stays. The same spot: the boxes overlap by more than half (IoU > 0.5), or the
 * animal is mostly (80 %) inside the person's box AND at least 40 % of its size. The size rule keeps a small dog carried in
 * someone's arms or walking in front of their legs (both real, the dog's box small inside the person's), and a child next to
 * a dog barely overlaps at all. -> the frame's hits without the weaker one of each such pair.
 */
function personOrAnimal(hits) {
  const persons = hits.filter((h) => h.label === "person"), animals = hits.filter((h) => h.label === "animal");
  if (!persons.length || !animals.length) return hits;
  const drop = new Set();
  for (const p of persons) for (const a of animals) {
    if (drop.has(p) || drop.has(a)) continue;
    const [py0, px0, py1, px1] = p.box, [ay0, ax0, ay1, ax1] = a.box;
    const inter = Math.max(0, Math.min(py1, ay1) - Math.max(py0, ay0)) * Math.max(0, Math.min(px1, ax1) - Math.max(px0, ax0));
    const pa = Math.max(0, py1 - py0) * Math.max(0, px1 - px0), aa = Math.max(0, ay1 - ay0) * Math.max(0, ax1 - ax0);
    const union = pa + aa - inter;
    const iou = union > 0 ? inter / union : 0;
    const inside = aa > 0 && inter / aa >= 0.8 && aa >= 0.4 * pa;
    if (iou > 0.5 || inside) drop.add(p.score >= a.score ? a : p);
  }
  return drop.size ? hits.filter((h) => !drop.has(h)) : hits;
}

/**
 * A horse, a cow or a sheep at a house's door is nearly always a person read wrong (a boy at the doorbell was a "horse" at
 * 0.66, on the same spot as his own person box). Such a large animal goes when it lies on a person of the same frame (a
 * third of either box shared) - whatever its score, so it never takes the person with it (personOrAnimal) - and, when a
 * person is anywhere in the clip, unless it is sure (LARGE_SURE). Without any person: as before. Cats, dogs and birds are
 * left alone (the dog at its owner's feet, the cat carried in the arms). `framesHits`: every frame's hits, changed in place.
 */
const LARGE_ANIMALS = new Set(["horse", "cow", "sheep", "bear", "elephant", "zebra", "giraffe"]);
const LARGE_SURE = 0.8;
const LARGE_OVERLAP = 0.3;
function largeAnimals(framesHits) {
  const anyone = framesHits.some((h) => h.some((x) => x.label === "person"));
  for (const h of framesHits) {
    const persons = h.filter((x) => x.label === "person");
    for (let i = h.length - 1; i >= 0; i--) {
      const a = h[i];
      if (a.label !== "animal" || !LARGE_ANIMALS.has(a.species)) continue;
      const onPerson = persons.some((p) => {
        const inter = overlap(p.box, a.box);
        return inter >= LARGE_OVERLAP * boxArea(a.box) || inter >= LARGE_OVERLAP * boxArea(p.box);
      });
      if (onPerson || (anyone && !(a.score >= LARGE_SURE))) h.splice(i, 1);
    }
  }
  return framesHits;
}
const boxArea = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/**
 * A person in the window of a parked car: the reflection of someone walking past (a boy's mirror image in a parked car got
 * its own person box beside his real one). A person box goes when it lies (REFLECT_INSIDE) inside the box of a car that stood
 * parked the whole clip (`parked[i]`: those cars' boxes in frame i), its feet don't show (its bottom well above the car's bottom and
 * away from the picture's bottom), it is small beside the car, and another person - one with feet, not in a window - stands
 * in the same frame: the one it mirrors. A driver in a car that drives in or out is never touched (that car isn't parked).
 * `framesHits`: every frame's hits, changed in place.
 */
const REFLECT_INSIDE = 0.85;  // of the person box inside the car's
const REFLECT_FEET = 0.2;     // the person's bottom at least this share of the car's height above the car's bottom
const REFLECT_SIZE = 0.5;     // the person box at most this share of the car box
const REFLECT_BOTTOM = 0.9;   // (feet this far down the picture: someone right at the camera, never a reflection)
function reflections(framesHits, parked) {
  const inCar = (p, c) => {
    const pa = boxArea(p), ca = boxArea(c), ch = c[2] - c[0];
    return pa > 0 && overlap(p, c) >= REFLECT_INSIDE * pa && pa <= REFLECT_SIZE * ca &&
      p[2] <= c[2] - REFLECT_FEET * ch && p[2] < REFLECT_BOTTOM;
  };
  framesHits.forEach((h, i) => {
    const cars = (parked || [])[i] || [];
    const persons = h.filter((x) => x.label === "person");
    if (!cars.length || persons.length < 2) return;
    const ghosts = new Set(persons.filter((p) => cars.some((c) => inCar(p.box, c))));
    if (!ghosts.size || ghosts.size === persons.length) return;  // (nobody outside the windows to mirror: left alone)
    for (let k = h.length - 1; k >= 0; k--) if (ghosts.has(h[k])) h.splice(k, 1);
  });
  return framesHits;
}

/** The best hit per label over all frames: the largest box first, then the highest score. */
function best(framesHits) {
  const out = {};
  framesHits.forEach((hits, frame) => {
    for (const h of hits) {
      const was = out[h.label];
      if (!was || h.area > was.area + 1e-6 || (Math.abs(h.area - was.area) <= 1e-6 && h.score > was.score)) out[h.label] = { ...h, frame };
    }
  });
  return out;
}

/** Labels in their order, from our model - plus Eufy's own "person" (it may see better at night). */
function labelsOf(bestByLabel, eufyKinds = []) {
  const set = new Set(Object.keys(bestByLabel));
  if (eufyKinds.includes("person")) set.add("person");
  if (eufyKinds.includes("pet")) set.add("animal");
  if (eufyKinds.includes("vehicle")) set.add("car");
  return ORDER.filter((l) => set.has(l));
}

module.exports = { CLASSES, THRESHOLDS, ORDER, frameHits, best, labelsOf, carCheck, personOrAnimal, largeAnimals, reflections, wide, WIDE_EXTRA,
                   LARGE_SURE };
