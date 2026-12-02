// Checks the v0.56 mine scale: lab N's prices are B.MINE_STEP^(N-1), so an efficient player should IPO lab N in about
// 2.1h x MINE_STEP^(N-1). Prints sim time against that target for each lab (or the ids given) and exits 1 if any lab
// is more than 10% off. Usage: node tests/lab-goals.mjs [garage,arcade,...]
import { loadGame, play } from "./pace.mjs";
const SVT = loadGame(), B = SVT.B;
const labs = SVT.playableLabs();
const ids = process.argv[2] ? process.argv[2].split(",") : labs.map((l) => l.id);
const BASE_H = 2.1;
let bad = 0;
for (const id of ids) {
  const i = labs.findIndex((l) => l.id === id), T = BASE_H * Math.pow(B.MINE_STEP, i) * 3600;
  const t = play(SVT, SVT.newLab(id), (lab) => lab.round >= B.ROUNDS.length, T * 3).t;
  const off = Math.abs(t / T - 1) > 0.1;
  if (off) bad++;
  console.log(String(i + 1).padStart(2), id.padEnd(12), "scale", B.LAB_DIFF[id].scale.toFixed(2).padStart(7), "target", (T / 3600).toFixed(1).padStart(6) + "h", "sim", (t / 3600).toFixed(2).padStart(7) + "h", off ? "OFF" : "ok");
}
process.exit(bad ? 1 : 0);
