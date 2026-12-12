// Checks the v0.59.0 mine scale: an efficient player should IPO lab N in about B.labHours(N-1) = 2.1 h + 0.25 h x (N-1),
// with every funding round taking about the same time and the IPO about twice that. Prints sim time against the target
// for each lab (or the ids given, or every STEP-th lab) and exits 1 if any lab is more than 10% off.
// Usage: node tests/lab-goals.mjs [garage,arcade,...]   STEP=10 node tests/lab-goals.mjs
import { loadGame, play } from "./pace.mjs";
const SVT = loadGame(), B = SVT.B;
const labs = SVT.playableLabs(), step = +(process.env.STEP || 1);
const ids = process.argv[2] ? process.argv[2].split(",") : labs.filter((l, i) => i % step === 0 || i === labs.length - 1).map((l) => l.id);
let bad = 0;
for (const id of ids) {
  const i = labs.findIndex((l) => l.id === id), T = B.labHours(i) * 3600;
  const r = play(SVT, SVT.newLab(id), (lab) => lab.round >= B.ROUNDS.length, T * 3), t = r.t;
  let p = 0;
  const segs = r.log.map(([at]) => { const s = at - p; p = at; return Math.round(s / 60); });
  const off = Math.abs(t / T - 1) > 0.1;
  if (off) bad++;
  console.log(String(i + 1).padStart(3), id.padEnd(14), "scale", B.LAB_DIFF[id].scale.toFixed(2).padStart(6), "target", (T / 3600).toFixed(1).padStart(5) + "h", "sim", (t / 3600).toFixed(2).padStart(6) + "h", "rounds (min)", segs.join("/"), off ? "OFF" : "ok");
}
process.exit(bad ? 1 : 0);
