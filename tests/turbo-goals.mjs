// Prints the Turbo Mine price scale per level (v0.59.0): the pacing sim (tests/pace.mjs) plays each level until every
// shaft, the lift and the warehouse are at max level, with a steady TURBO.SIM_BOOST cash boost, and the scale is fitted
// so that takes the level's target time. Paste the output into SCALES in js/turbo.js.
// Usage: node tests/turbo-goals.mjs   (CHECK=1 only prints sim against target and exits 1 if any level is 15% off)
import { loadGame, play } from "./pace.mjs";

const SVT = loadGame();
const T = SVT.TURBO, scales = [];
const plain = SVT.boostMult; SVT.boostMult = (l, t) => plain(l, t) * (SVT.isTurbo(l) ? T.SIM_BOOST : 1);
const clear = (l) => {
  const lab = SVT.newLab("turbo");
  lab.stage = l; lab.cash = SVT.B.START_CASH;
  return play(SVT, lab, (x) => SVT.turboProgress(x).p >= 1, T.time(l) * 20).t;
};
let bad = 0;
const FROM = +(process.env.FROM || 1), TO = +(process.env.TO || T.STAGES);
for (let l = FROM; l <= TO; l++) {
  const st = T.stage(l), goal = T.time(l);
  let k = st.diff.scale, t = clear(l);
  if (!process.env.CHECK) for (let pass = 0; pass < 12 && Math.abs(t / goal - 1) > 0.03; pass++) { k *= goal / t; st.diff.scale = k; t = clear(l); }
  if (Math.abs(t / goal - 1) > 0.15) bad++;
  scales.push(Number(k.toPrecision(2)));
  console.error("level", l, st.name, st.floors + " shafts", "Lv " + st.max.floor + "/" + st.max.freight, (goal / 60).toFixed(1) + " min target", (t / 60).toFixed(1) + " min sim", "scale " + Number(k.toPrecision(2)));
}
if (process.env.CHECK) process.exit(bad ? 1 : 0);
console.log(scales.join(", "));
