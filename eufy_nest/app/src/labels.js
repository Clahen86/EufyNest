"use strict";
/**
 * From the model's boxes to what a person wants to know: person, car or animal - each with its best frame.
 *
 * The model (SSD MobileNet v1, COCO) gives a class id, a score and a box per thing it sees. Only these classes count; the
 * rest of COCO (chairs, plants, ...) is left out. Each label has its own threshold: animals are guessed more often in the
 * dark (a person crouching read as a dog at 0.61 on a real clip), so they need more.
 */
const CLASSES = {
  1: "person",
  2: "car", 3: "car", 4: "car", 6: "car", 8: "car",              // bicycle, car, motorcycle, bus, truck
  16: "animal", 17: "animal", 18: "animal", 19: "animal", 20: "animal", 21: "animal",  // bird, cat, dog, horse, sheep, cow
};
const THRESHOLDS = { person: 0.5, car: 0.55, animal: 0.65 };
const ORDER = ["person", "car", "animal"];  // which label's frame becomes the visit's picture first

/** One frame's detections -> [{label, score, area, box}] over the thresholds. Boxes are [ymin, xmin, ymax, xmax] 0..1. */
function frameHits(classes, scores, boxes, num, thresholds = THRESHOLDS) {
  const out = [];
  for (let k = 0; k < num; k++) {
    const label = CLASSES[Math.round(classes[k])];
    if (!label || !(scores[k] >= (thresholds[label] ?? 1))) continue;
    const b = [boxes[4 * k], boxes[4 * k + 1], boxes[4 * k + 2], boxes[4 * k + 3]];
    const area = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
    out.push({ label, score: scores[k], area, box: b });
  }
  return out;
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

module.exports = { CLASSES, THRESHOLDS, ORDER, frameHits, best, labelsOf };
