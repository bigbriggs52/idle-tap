// Turbo Mine (v0.59.0, user: "add in a new special mine that when you complete the 30 levels, you win different x2, x4,
// x6 and time warp tokens you can apply in the main map. The multipliers can be for 1 hr, 4 hr and 8 hr"). It replaces
// Viking Raid (user: "get rid of the viking mine and viking stuff, it isn't great").
// A separate mine of 30 levels on the same engine as the labs (shafts, lift, warehouse, managers, abilities, Rush, Bug
// Hunt and Chip's items all count; tokens don't). No funding rounds. v0.60.0 (user: "I want at least 10 to start, then
// 15 after like 10 levels, then 20, and so on until 30, then do it again"): levels 1-6 have 10 shafts, 7-12 15, 13-18
// 20, 19-24 25 and 25-30 30 (was 1 to 10). After level 30 the mine starts over at level 1 (a new cycle) and every
// level pays its first-clear prize again.
// A level is cleared by opening every shaft and taking every shaft, the lift and the warehouse to the level's max.
// Every first clear pays the tokens in PRIZES (better ones deeper in, the most for level 30); a replay pays REPLAY.
// Tokens are kept in S.turbo.tokens and used from the Tokens sheet on the main map:
//   boost x2/x4/x6 for 1/4/8 h: cash from every lab's warehouse. Only the strongest boost with time left runs; the
//     others wait (nothing is wasted), and the same boost again adds its hours.
//   Time Warp 1/4/8 h: the lab you are in earns that many hours of its current income at once.
window.SVT = window.SVT || {};

(function () {
  const NAMES = ["Spark Plug", "Copper Pit", "Coil Cave", "Static Den", "Volt Vault", "Amp Alley", "Ohm Hollow", "Dynamo Dig", "Flux Field", "Surge Shaft",
    "Circuit Canyon", "Ion Inlet", "Tesla Tunnel", "Magnet Mine", "Arc Abyss", "Reactor Ridge", "Plasma Pit", "Quantum Quarry", "Photon Falls", "Turbine Trench",
    "Lightning Lode", "Nova Nook", "Fusion Fault", "Hyper Hollow", "Warp Well", "Chrono Cavern", "Overdrive Deep", "Singularity Seam", "Time Rift", "The Core"];
  const PRODUCTS = ["Copper coils", "Capacitors", "Batteries", "Resistors", "Spark plugs", "Fuses", "Relays", "Transformers", "Solar cells", "Dynamos",
    "Turbine blades", "Fuel cells", "Power cores", "Magnet coils", "Tesla coils", "Ion drives", "Plasma tubes", "Laser diodes", "Arc reactors", "Fusion cells",
    "Overclock chips", "Quantum bits", "Photon cannons", "Gravity wells", "Warp coils", "Time crystals", "Antimatter pods", "Dark matter", "Star cores", "Big Bang sparks"];
  const TIERS = ["Low Voltage", "High Voltage", "Fusion Core"]; // shafts 1-10, 11-20, 21-30
  const TEAMS = ["Sparks", "Volts", "Megawatts"];
  // Token ids: "x<mult>_<hours>" for boosts, "warp_<hours>" for Time Warps.
  const P = (...ids) => ids;
  const T = {
    STAGES: 30,
    // v0.60.1 (user: "Turbo mine is way too easy"): the sim plays with a steady x50 cash boost (was x10). Rush x5 and
    // Bug Hunt x3 alone make x15, and Chip's items multiply on top, so real players cleared levels many times faster
    // than the targets. Targets doubled too.
    SIM_BOOST: 50,
    // Target clear time for an efficient player with SIM_BOOST: 10 minutes for level 1 up to 2 hours for level 30.
    time: (l) => 600 * Math.pow(12, (l - 1) / 29),
    shafts: (l) => Math.min(30, 10 + 5 * Math.floor((l - 1) / 6)),
    // Shafts go to Lv 25 (levels 1-10), 50 (11-20) or 75 (21-30); the lift and warehouse from Lv 50 (10 shafts) to
    // Lv 200 (30), and while you play only as far as the shafts need (SVT.hubGate).
    max: (l) => { const f = 25 * (1 + Math.floor((l - 1) / 10)), hub = 10 * Math.round((50 + (150 * (T.shafts(l) - 10)) / 20) / 10); return { floor: f, freight: hub, commercial: hub }; },
    GROWTH: { floor: SVT.B.FLOOR_GROWTH },
    STEP: 1.4, // each deeper shaft costs and earns 1.4x the one above
    valueStep: () => T.STEP,
    UNLOCK_LV: 10,
    HUB_SPARE: 1.3,
    HUB_GATE: 2,
    shaftBase: (n) => SVT.B.floorBase(1) * Math.pow(T.STEP, n - 1),
    PRIZES: [
      P("x2_1"), P("x2_1"), P("warp_1"), P("x2_1"), P("x2_4"),
      P("x4_1"), P("warp_1"), P("x2_4"), P("x4_1"), P("x4_4", "warp_1"),
      P("x2_8"), P("warp_1"), P("x4_1"), P("x4_4"), P("x6_1", "warp_4"),
      P("x4_4"), P("warp_4"), P("x6_1"), P("x4_8"), P("x6_4", "warp_4"),
      P("x6_1"), P("warp_4"), P("x4_8"), P("x6_4"), P("x6_4", "warp_8"),
      P("x6_4"), P("warp_8"), P("x4_8"), P("x6_8"), P("x6_8", "x4_8", "warp_8", "warp_8"),
    ],
    REPLAY: P("x2_1"),
    TOKENS: ["x2_1", "x2_4", "x2_8", "x4_1", "x4_4", "x4_8", "x6_1", "x6_4", "x6_8", "warp_1", "warp_4", "warp_8"],
    // Price scale per level, from tests/turbo-goals.mjs (the pacing sim fitted to each level's target time).
    SCALES: [81, 88, 96, 100, 110, 120, 100, 110, 120, 130, 130, 160, 140, 160, 170, 190, 210, 230, 200, 230, 250, 270, 310, 350, 320, 370, 420, 470, 580, 700],
  };
  T.token = (id) => {
    const m = /^(x(\d)|warp)_(\d)$/.exec(id || "");
    if (!m) return null;
    const hours = +m[3];
    return m[2] ? { id, kind: "boost", mult: +m[2], hours, icon: "⚡", name: "×" + m[2] + " boost · " + hours + " h" } : { id, kind: "warp", hours, icon: "⏩", name: "Time Warp · " + hours + " h" };
  };

  // Hub prices: the lift's and the warehouse's first level cost the same as shaft 1's first level, and their last level
  // the same as the deepest shaft's last level, with an even growth per level in between.
  function hubPrices(l) {
    const B = SVT.B, M = T.max(l), F = T.shafts(l);
    const start = B.floorBase(1), end = T.shaftBase(F) * Math.pow(T.GROWTH.floor, M.floor - 2);
    return {
      hub: { freight: start / B.freightBase, commercial: start / B.commercialBase },
      growth: { floor: T.GROWTH.floor, freight: Math.pow(end / start, 1 / (M.freight - 2)), commercial: Math.pow(end / start, 1 / (M.commercial - 2)) },
    };
  }
  const cache = {};
  T.stage = (l) => {
    if (cache[l]) return cache[l];
    const B = SVT.B, hp = hubPrices(l), M = T.max(l);
    const st = {
      n: l, name: NAMES[l - 1], growth: hp.growth, floors: T.shafts(l), max: M, time: T.time(l),
      prize: T.PRIZES[l - 1], mult: { floor: 1, freight: 1, commercial: 1 },
      diff: { scale: T.SCALES[l - 1] || 1, grow: 0.14, hub: hp.hub },
    };
    // The lift's and the warehouse's max level carries every maxed shaft with HUB_SPARE to spare.
    let need = 0;
    for (let n = 1; n <= st.floors; n++) need += B.floorOutput(n, M.floor) * (n > 1 ? Math.pow(T.STEP / 6, n - 1) : 1);
    st.hubK = { max: M.freight, freight: (T.HUB_SPARE * need) / B.freightCap(M.freight, st.floors, {}), commercial: (T.HUB_SPARE * need) / B.commercialCap(M.commercial, {}) };
    return (cache[l] = st);
  };
  // What the UI shows for the Turbo Mine, shaped like an entry in SVT.LABS.
  T.def = (l) => {
    const st = T.stage(l);
    return { id: "turbo", name: st.name, stageName: "Level " + l + ": " + st.name, theme: "Turbo Mine", icon: "⚡", crew: ["Spark", "Lift Tech", "Courier"], teams: TEAMS, tiers: TIERS, products: PRODUCTS, tierOf: (n) => Math.min(TIERS.length - 1, Math.floor((n - 1) / 10)) };
  };

  SVT.TURBO = T;
})();
