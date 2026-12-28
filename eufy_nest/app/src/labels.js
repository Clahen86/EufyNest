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
    const area = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
    out.push({ label, score: scores[k], area, box: b, ...(label === "animal" ? { species: SPECIES[Math.round(classes[k])] } : {}) });
  }
  // the car sanity check (a bicycle with its rider was taken for a car)
  const persons = out.filter((h) => h.label === "person");
  return out.map((h) => (h.label === "car" ? { ...h, label: carCheck(h, persons) } : h)).filter((h) => h.label);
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

module.exports = { CLASSES, THRESHOLDS, ORDER, frameHits, best, labelsOf, carCheck };
