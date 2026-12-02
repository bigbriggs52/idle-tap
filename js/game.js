// Game state, simulation tick, player actions, save/load and offline earnings.
window.SVT = window.SVT || {};

(function () {
  const B = SVT.B;
  const SAVE_KEY = "svt-save";
  const listeners = [];

  SVT.on = (fn) => listeners.push(fn);
  // v0.52.2 (user: "a lot of lag when I click buy 25 or click update"): a bulk action (Hire max, Max all) used to fire
  // an event per hire or level, and each one redrew the whole screen (25 redraws for one Hire max, hundreds of unlock
  // toasts for one Max all). SVT.quietly holds them back and replays only the last of each kind at the end.
  let quiet = 0, held = null;
  const emit = (type, data) => {
    if (quiet) { held.set(type, data); return; }
    listeners.forEach((fn) => fn(type, data || {}));
  };
  SVT.quietly = (fn) => {
    if (!quiet++) held = new Map();
    try { return fn(); } finally {
      if (!--quiet) { const h = held; held = null; h.delete("change"); h.forEach((d, type) => emit(type, d)); emit("change"); }
    }
  };

  // ---------- number formatting: K, M, B, T, then aa, ab, ac ... ----------
  const SUF = ["", "K", "M", "B", "T"];
  SVT.fmt = function (x) {
    if (!isFinite(x)) return "∞";
    if (x < 0) return "-" + SVT.fmt(-x);
    if (x < 1000) return x < 10 ? (Math.floor(x * 10) / 10).toString() : Math.floor(x).toString();
    const e = Math.floor(Math.log10(x) / 3);
    let s;
    if (e < SUF.length) s = SUF[e];
    else {
      const k = e - SUF.length;
      s = String.fromCharCode(97 + Math.floor(k / 26)) + String.fromCharCode(97 + (k % 26));
    }
    const v = x / Math.pow(1000, e);
    return (v < 10 ? (Math.floor(v * 100) / 100).toFixed(2) : v < 100 ? (Math.floor(v * 10) / 10).toFixed(1) : Math.floor(v)) + s;
  };
  SVT.fmtTime = function (s) {
    s = Math.max(0, Math.ceil(s));
    if (s < 60) return s + "s";
    if (s < 3600) return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h + "h " + m + "m";
  };

  // ---------- state ----------
  const newFloor = () => ({ lvl: 1, stock: 0, left: 0 });
  const newNode = () => ({ lvl: 1, left: 0 });
  function newLab(id) {
    return {
      id, cash: B.START_CASH, lifetime: 0, round: 0,
      floors: [newFloor()],
      // Owned managers by id, which slot each one works ("floor:3", "freight", "commercial"), hires this round by role.
      managers: {}, assign: {}, hires: { floor: 0, freight: 0, commercial: 0 }, nextMgr: 1,
      freight: newNode(), commercial: newNode(), lobby: 0, rate: 0, lift: newLift(),
    };
  }
  // The lift's trip: y is its depth in floors (0 = surface). It goes down floor by floor, loads, and turns back when full.
  function newLift() { return { phase: "idle", y: 0, load: 0, timer: 0, at: 0 }; }
  function newRush() { return { mult: 1, until: 0, next: 0, best: 0, runs: 0 }; }
  // Tech Vault: coins per lab (earned by beating it), how many times each lab was beaten, the items rolled so far,
  // the pity counter (coins spent since the last Legendary or better), the lab being replayed, and the items Chip
  // wears on the home screen (slot -> item id).
  function newVault() { return { coins: {}, wild: B.VAULT.START_COINS, beats: {}, items: [], pity: 0, spent: 0, serial: 0, replay: null, show: {} }; }
  function newState() {
    return { rounds6: true, mgr5: true, mgr6: true, v: 3, activeLab: "garage", buy: "next", labs: { garage: newLab("garage") }, raid: newRaid(), hoard: newHoard(), rush: newRush(), bugs: newRush(), vault: newVault(), lastSeen: Date.now(), seenIntro: false };
  }

  let S = newState();
  SVT.state = () => S;
  SVT.playableLabs = () => SVT.LABS.filter((l) => !l.soon);
  SVT.labDef = (id) => (id === "raid" ? SVT.RAID.def(S.labs.raid ? S.labs.raid.stage : 1) : SVT.LABS.find((l) => l.id === id));
  SVT.lab = (id) => S.labs[id || S.activeLab];

  // Five labs are open at a time. Labs 2-5 open when the lab before raises Seed; from lab 6 on, beating a lab
  // (raising its IPO) opens the lab five places after it, so a finished lab hands its slot on.
  SVT.OPEN_LABS = 5;
  SVT.labUnlocked = (id) => !!S.labs[id];
  SVT.labIndex = (id) => SVT.LABS.findIndex((l) => l.id === id);
  SVT.labBeaten = (lab) => !!lab && !SVT.isRaid(lab) && lab.round >= B.ROUNDS.length;
  // Ever beaten (a replay in progress still counts); labBeaten means closed right now.
  SVT.labDone = (id) => (S.vault.beats[id] || 0) > 0;
  SVT.labReplaying = (lab) => !!lab && !!lab.replay && !SVT.labBeaten(lab);
  SVT.labsDone = () => SVT.LABS.filter((l) => SVT.labDone(l.id)).length;
  SVT.labGate = (id) => {
    const i = SVT.labIndex(id);
    if (i <= 0) return null;
    return i < SVT.OPEN_LABS ? { from: SVT.LABS[i - 1], round: 1 } : { from: SVT.LABS[i - SVT.OPEN_LABS], round: B.ROUNDS.length };
  };
  SVT.labRequirement = (id) => {
    const g = SVT.labGate(id);
    if (!g) return null;
    return g.round === 1 ? "Raise Seed funding in " + g.from.name : "Beat " + g.from.name + " (raise its IPO)";
  };
  // Opens every lab whose gate is met. Returns the labs it opened.
  function openLabs() {
    const opened = [];
    SVT.LABS.forEach((l) => {
      const g = SVT.labGate(l.id), from = g && S.labs[g.from.id];
      // A lab being replayed has started over, but it already met the gate once.
      if (g && !S.labs[l.id] && from && (from.round >= g.round || (g.round > 1 && SVT.labDone(from.id)))) { S.labs[l.id] = newLab(l.id); opened.push(l); }
    });
    // Every new location on the map pays wild Vault coins.
    if (opened.length && S.vault) S.vault.wild = (S.vault.wild || 0) + opened.length * B.VAULT.OPEN_COINS;
    return opened;
  }

  // ---------- difficulty ----------
  // Each lab multiplies its prices: floor n costs scale x grow^(n-1), hubs and managers cost scale x.
  SVT.labDiff = (lab) => (SVT.isRaid(lab) ? SVT.RAID.stage(lab.stage).diff : B.LAB_DIFF[lab && lab.id] || B.LAB_DIFF.garage);
  SVT.costScale = (lab, kind, n) => {
    const d = SVT.labDiff(lab);
    if (SVT.isRaid(lab) && kind === "floor") return d.scale * SVT.RAID.shaftBase(n, lab.stage) / B.floorBase(n); // v0.33.3 step per shaft, v0.42 grows with the stage
    return kind === "floor" ? d.scale * Math.pow(d.grow, n - 1) : d.scale * (d.hub ? d.hub[kind] : 1);
  };
  // Price growth per level: labs use the shared rates; Viking Raid has its own (see RAID.GROWTH).
  SVT.growthOf = (lab, kind) => (SVT.isRaid(lab) ? SVT.raidStage(lab).growth[kind] : B.growth(kind));
  SVT.newLab = newLab;

  // ---------- Assembly Line Rush ----------
  // The mini game's reward: a timed multiplier on every part of every lab (Viking Raid is left out).
  SVT.rushMult = (t) => (S.rush && S.rush.until > (t || now()) ? S.rush.mult : 1);
  SVT.rushLeft = () => Math.max(0, (S.rush.until || 0) - now());
  SVT.rushWait = () => Math.max(0, (S.rush.next || 0) - now());
  SVT.rushTier = (score) => B.RUSH.TIERS.filter((x) => score >= x.score).pop() || null;
  // Ends a run: starts the cooldown and gives the boost the score earned. Returns { tier, applied }.
  SVT.finishRush = (score) => {
    const R = S.rush, t = now(), tier = SVT.rushTier(score);
    R.next = t + B.RUSH.COOLDOWN;
    R.best = Math.max(R.best || 0, score);
    R.runs = (R.runs || 0) + 1;
    let applied = false;
    if (tier && (SVT.rushMult(t) < tier.mult || (SVT.rushMult(t) === tier.mult && R.until < t + tier.minutes * 60))) {
      R.mult = tier.mult; R.until = t + tier.minutes * 60; applied = true;
    }
    emit("rush", { score, tier, applied });
    save();
    return { tier, applied };
  };

  // ---------- Bug Hunt (v0.37) ----------
  // The second mini game. Same shape as Rush (S.bugs), a separate timed multiplier that stacks with it in SVT.boostMult.
  SVT.bugsMult = (t) => (S.bugs && S.bugs.until > (t || now()) ? S.bugs.mult : 1);
  SVT.bugsLeft = () => Math.max(0, (S.bugs.until || 0) - now());
  SVT.bugsWait = () => Math.max(0, (S.bugs.next || 0) - now());
  SVT.bugsTier = (score) => B.BUGS.TIERS.filter((x) => score >= x.score).pop() || null;
  SVT.finishBugs = (score) => {
    const R = S.bugs, t = now(), tier = SVT.bugsTier(score);
    R.next = t + B.BUGS.COOLDOWN;
    R.best = Math.max(R.best || 0, score);
    R.runs = (R.runs || 0) + 1;
    let applied = false;
    if (tier && (SVT.bugsMult(t) < tier.mult || (SVT.bugsMult(t) === tier.mult && R.until < t + tier.minutes * 60))) {
      R.mult = tier.mult; R.until = t + tier.minutes * 60; applied = true;
    }
    emit("bugs", { score, tier, applied });
    save();
    return { tier, applied };
  };

  // ---------- Tech Vault coins and lab replay ----------
  // Coins stamped with a lab, or every coin (wild ones included) with no id. Wild coins (the starter 50) roll at
  // any open lab, so SVT.vaultSpendable(id) is what one lab can roll with.
  SVT.vaultCoins = (id) => (id ? S.vault.coins[id] || 0 : Object.values(S.vault.coins).reduce((a, b) => a + b, 0) + (S.vault.wild || 0));
  SVT.vaultWild = () => S.vault.wild || 0;
  SVT.vaultSpendable = (id) => (S.vault.coins[id] || 0) + (S.labs[id] ? S.vault.wild || 0 : 0);
  // Takes n coins for a lab: its own coins first, then wild ones. Returns false (and takes nothing) if short.
  SVT.vaultSpend = (id, n) => {
    if (SVT.vaultSpendable(id) < n) return false;
    const own = Math.min(n, S.vault.coins[id] || 0);
    if (own) S.vault.coins[id] -= own;
    if (n - own) S.vault.wild -= n - own;
    return true;
  };
  // Income bonus from the items Chip wears: their boosts add up (uncapped since v0.45). Cached; call vaultRecalc after
  // a change to S.vault.show or S.vault.items.
  let vaultMult = 1;
  SVT.vaultMult = () => vaultMult;
  SVT.vaultRecalc = () => {
    let x = 1;
    for (const k in S.vault.show) { const it = S.vault.items.find((i) => i.id === S.vault.show[k]); if (it && it.boost > 1) x += it.boost - 1; }
    x += (S.vault.bound || 0) * B.VAULT.BIND_ADD + (S.vault.boundOld || 0) * B.VAULT.BIND_OLD; // v0.48: top-rarity items bound to Chip for good
    vaultMult = Math.min(B.VAULT.MAX_BONUS, Math.round(x * 100) / 100);
    return vaultMult;
  };
  // Beating a lab pays COIN_PER_BEAT coins stamped with that lab. Labs beaten before the Vault existed pay on load.
  function payCoin(id) {
    S.vault.coins[id] = (S.vault.coins[id] || 0) + B.VAULT.COIN_PER_BEAT;
    S.vault.beats[id] = (S.vault.beats[id] || 0) + 1;
  }
  // Replay: a beaten lab starts over from scratch in its own bonus slot (one replay at a time) and pays another
  // coin when its IPO is raised again. The trophy stays: the lab counts as done the whole time.
  SVT.canReplay = (id) => SVT.labBeaten(S.labs[id]) && (!S.vault.replay || !SVT.labReplaying(S.labs[S.vault.replay]));
  SVT.replayLab = (id) => {
    if (!SVT.canReplay(id)) return false;
    const lab = newLab(id);
    lab.replay = true;
    S.labs[id] = lab;
    S.vault.replay = id;
    S.activeLab = id;
    emit("switch");
    save();
    return true;
  };

  // ---------- Viking Raid ----------
  // Island progress: stages cleared, Viking tokens (separate from Vault coins) and the boat Chip chose (null = best).
  function newRaid() { return { cleared: 0, tokens: 0, boat: null, v2: true }; }
  // Viking Hoard (v0.35): relics owned by id, tokens spent on spins (boats go by tokens ever earned), pity, find count.
  function newHoard() { return { owned: {}, spent: 0, pity: 0, serial: 0, ship: [] }; }
  SVT.isRaid = (lab) => !!lab && lab.id === "raid";
  // v0.53.7: what the hub formulas take for a raid lab (the stage's lift and warehouse scaling), false in the labs.
  SVT.hubRaid = (lab) => (SVT.isRaid(lab) ? SVT.raidStage(lab).hubK : false);
  SVT.vikingTokens = () => (S.raid && S.raid.tokens) || 0;
  // Boats unlocked by tokens: boat k (1-based) opens at RAID.boatCost(k). Chip sails the best one unless he picked another.
  SVT.boatsUnlocked = () => { let n = 0; for (let k = 1; k <= SVT.RAID.BOATS; k++) if (SVT.vikingTokens() >= SVT.RAID.boatCost(k)) n = k; return n; };
  SVT.boatIndex = () => { const best = SVT.boatsUnlocked(), pick = S.raid && S.raid.boat; return pick && pick <= best ? pick : best; };
  SVT.pickBoat = (k) => { if (!(k >= 1 && k <= SVT.boatsUnlocked())) return false; S.raid.boat = k === SVT.boatsUnlocked() ? null : k; save(); emit("change"); return true; };
  SVT.raidStage = (lab) => SVT.RAID.stage(lab.stage);
  SVT.raidNext = () => Math.min(SVT.RAID.STAGES, S.raid.cleared + 1);
  // Raid shafts, lift and warehouse stop at the stage's max level; labs use the normal caps.
  // v0.46: in the raid the lift and warehouse can only be levelled as far as the shafts have got. v0.46.1 (user:
  // "won't let me upgrade shaft or warehouse"): the gate follows the best opened shaft (hub max x its level / shaft
  // max, at least 10). Before, unopened shafts counted as Lv 0, which held the lift at Lv 10 on a 6-shaft stage with
  // one shaft open, so income was too low to ever open shaft 2.
  // v0.53.7 (user: "make the mines and warehouse and lift make sense when leveling up"): the gate is what the shafts
  // dig, not their level. Hub capacity grows by a factor a level and shaft output by a step, so a gate tied to the
  // best shaft's level held the lift far below what the shafts needed late in a stage. Now the lift and warehouse
  // go up to the first level that carries RAID.HUB_GATE x what the open shafts dig at their current levels.
  SVT.hubGate = (lab, kind) => {
    const st = SVT.raidStage(lab), m = st.max, k = kind === "commercial" ? "commercial" : "freight", depth = Math.max(1, lab.floors.length);
    let dig = 0;
    lab.floors.forEach((f, i) => (dig += B.floorOutput(i + 1, Math.min(m.floor, f.lvl)) * (i ? Math.pow(SVT.RAID.valueStep(lab.stage) / 6, i) : 1)));
    const want = SVT.RAID.HUB_GATE * dig, cap = (L) => (k === "freight" ? B.freightCap(L, depth, st.hubK) : B.commercialCap(L, st.hubK));
    let lo = 1, hi = m[k];
    if (cap(hi) < want) return hi;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cap(mid) >= want) hi = mid; else lo = mid + 1; }
    return Math.min(m[k], Math.max(10, lo));
  };
  SVT.maxLevel = (lab, kind) => (SVT.isRaid(lab) ? (kind === "floor" ? SVT.raidStage(lab).max.floor : Math.min(SVT.raidStage(lab).max[kind], SVT.hubGate(lab, kind))) : B.maxLevel(kind));
  // The level a node can finally reach (the stage max in the raid, ignoring the shaft gate).
  SVT.finalLevel = (lab, kind) => (SVT.isRaid(lab) ? SVT.raidStage(lab).max[kind] : B.maxLevel(kind));
  SVT.gated = (lab, kind) => SVT.isRaid(lab) && kind !== "floor" && SVT.levelOf(lab, kind, 0) >= SVT.maxLevel(lab, kind) && SVT.maxLevel(lab, kind) < SVT.finalLevel(lab, kind);
  // A stage is cleared by opening every shaft and taking every shaft, the lift and the warehouse to max level.
  SVT.raidProgress = (lab) => {
    const st = SVT.raidStage(lab), m = st.max, total = st.floors * (m.floor - 1) + (m.freight - 1) + (m.commercial - 1) + (st.floors - 1);
    let done = lab.floors.length - 1 + Math.min(m.freight, lab.freight.lvl) - 1 + Math.min(m.commercial, lab.commercial.lvl) - 1;
    lab.floors.forEach((f) => (done += Math.min(m.floor, f.lvl) - 1));
    return { done, total, p: done / total };
  };
  // v0.42 (user: "a reset Viking mine only button so I can start my Viking journey over"): back to stage 1 with no
  // stages cleared, no Viking tokens (so boats go back to the first one) and an empty Hoard, since relics were bought
  // with those tokens. The labs, the Vault, Rush and Bug Hunt are untouched.
  SVT.resetRaid = () => {
    S.raid = newRaid();
    S.hoard = newHoard();
    if (S.labs.raid && SVT.superUnseatLab) SVT.superUnseatLab(S.labs.raid);
    delete S.labs.raid;
    if (S.activeLab === "raid") S.activeLab = Object.keys(S.labs)[0] || "garage";
    emit("switch");
    save();
    return true;
  };
  // Starts a stage from scratch. Only cleared stages and the next one can be raided.
  SVT.startRaid = (s) => {
    if (!(s >= 1 && s <= SVT.raidNext())) return false;
    if (S.labs.raid && SVT.superUnseatLab) SVT.superUnseatLab(S.labs.raid); // v0.53.4: a new stage starts with no one seated
    const lab = newLab("raid");
    lab.stage = s; lab.won = false;
    lab.cash = B.START_CASH; // v0.53.7 (user: "the Viking mine should not start with money on each level")
    S.labs.raid = lab;
    S.activeLab = "raid";
    emit("switch");
    // v0.51.1 (user: "It kept my money in the Viking mine to the next one"): it doesn't; say what the cash is.
    if (SVT.toast) SVT.toast("⚔️ Fresh stage: every stage starts from $" + SVT.fmt(lab.cash) + ".", "big");
    save();
    return true;
  };

  // ---------- derived values ----------
  const now = () => Date.now() / 1000;
  SVT.now = now;
  SVT.prestigeMult = (lab) => {
    return lab.round > 0 ? B.ROUNDS[Math.min(lab.round, B.ROUNDS.length) - 1].total : 1;
  };
  SVT.rank = (id) => B.RANKS.find((r) => r.id === id) || B.VAULT.RARITIES.find((r) => r.id === id); // supers use the Vault's 16 rarities
  SVT.ability = (role, id) => B.ABILITIES[role].find((a) => a.id === id);
  const roleOf = (kind) => (kind === "floor" ? "floor" : kind);

  SVT.slotKey = (kind, n) => (kind === "floor" ? "floor:" + n : kind);
  SVT.slotName = (key) => (key.startsWith("floor:") ? "Floor " + key.slice(6) : key === "freight" ? "Lift" : "Warehouse");
  SVT.mgrOf = (lab, kind, n) => {
    // v0.53: a super manager seated here (js/supers.js) runs the seat ahead of any normal manager.
    const sup = SVT.superAt ? SVT.superAt(lab, SVT.slotKey(kind, n)) : null;
    if (sup) return sup;
    const id = lab.assign[SVT.slotKey(kind, n)];
    return id ? lab.managers[id] || null : null;
  };
  SVT.slotOfMgr = (lab, id) => Object.keys(lab.assign).find((k) => lab.assign[k] === id) || null;
  // Owned managers for a role, best rarity first, then newest.
  const RANK_ORDER = {};
  B.RANKS.forEach((r, i) => (RANK_ORDER[r.id] = i));
  SVT.RANK_ORDER = RANK_ORDER;
  SVT.owned = (lab, role) => Object.values(lab.managers).filter((m) => !role || m.role === role)
    .sort((a, b) => RANK_ORDER[a.rank] - RANK_ORDER[b.rank] || b.id - a.id);
  SVT.nodeOf = (lab, kind, n) => (kind === "floor" ? lab.floors[n - 1] : lab[kind]);
  SVT.levelOf = (lab, kind, n) => SVT.nodeOf(lab, kind, n).lvl;

  // Working right now: a manager keeps it going; otherwise one tap runs one cycle (one trip for the lift).
  SVT.running = (lab, kind, n) => {
    if (SVT.mgrOf(lab, kind, n)) return true;
    if (kind === "freight") return !!lab.lift && (lab.lift.phase !== "idle" || !!lab.lift.go);
    return (SVT.nodeOf(lab, kind, n).left || 0) > 0;
  };
  SVT.cycleTime = (kind) => (kind === "floor" ? B.FLOOR_CYCLE : B.WH_TRIP);
  // ---------- manager effects (v0.30) ----------
  // Effective stat = base stat x passive multiplier x active multiplier. Passives come from a super manager assigned
  // to the node (or, for revenue and cooldowns, anywhere in the lab); actives from the running ability. Timers
  // (activeUntil, cdUntil, lift.warpAt) are absolute times stored in the save, so they carry across reloads.
  // v0.46.3: a manager from an old save with a rarity or ability this version no longer has falls back to Common Speed
  // instead of throwing (which stopped the whole game step).
  SVT.statsOf = (m, ab) => { const r = B.ABILITY_STATS[m.rank] || B.ABILITY_STATS.common; return r[ab.kind] || r.speed; };
  SVT.abilityOf = (m) => (m.sup ? SVT.superDef(m) : SVT.ability(m.role, m.ability) || B.ABILITIES[m.role][0]);
  SVT.isSuper = (m) => !!m && (!!m.sup || SVT.abilityOf(m).kind === "special");
  SVT.isActive = (m, t) => !!m && m.activeUntil > (t || now());
  // Active seconds, cooldown seconds and headline numbers of a manager's ability.
  SVT.abilityStats = (m) => {
    const ab = SVT.abilityOf(m);
    if (ab.kind === "special") return { active: ab.active, cooldown: ab.cooldown, mult: ab.speed || ab.direct || ab.cash || 1, off: ab.allDiscount || 0 };
    const st = SVT.statsOf(m, ab);
    return { active: st.active, cooldown: st.cooldown, mult: st.mult || 1, off: st.off || 0 };
  };
  // The super manager on a node, if any: { ab, m, live }.
  const superOn = (lab, kind, n, t) => {
    const m = SVT.mgrOf(lab, kind, n);
    return SVT.isSuper(m) ? { ab: SVT.abilityOf(m), m, live: SVT.isActive(m, t) } : null;
  };
  // Lab-wide multipliers from outside the manager system: omens in Viking Raid, Rush and Vault bonuses in the labs.
  // v0.33: every multiplier counts in Viking Raid too (omens on top of Rush and Chip's items).
  // Viking Raid income also carries the longship bonus from equipped Hoard relics (v0.36, js/hoard.js).
  // v0.36.1 (user ask): Rush, Vault and longship boosts no longer inflate what every node carries; they multiply the
  // cash at the warehouse instead (a x3 boost turns a $20 delivery into $60). Omens still change node loads.
  const worldMult = (lab, kind, n) => (SVT.isRaid(lab) ? SVT.raidStage(lab).mult[kind] * (kind === "floor" ? SVT.shaftValue(lab, n) : 1) : 1);
  // v0.51 (user: "After 2nd mine is open it's pretty much too easy"): Viking shafts used the labs' 6x per floor but
  // cost only 1.3-1.5x more each, so every new shaft paid for the rest at once. Now each is worth RAID.valueStep x
  // the one above, the same step as its price.
  SVT.shaftValue = (lab, n) => (SVT.isRaid(lab) && n > 1 && SVT.RAID.valueStep ? Math.pow(SVT.RAID.valueStep(lab.stage) / 6, n - 1) : 1);
  // v0.53: a seated Gamer super manager makes a running Rush or Bug Hunt boost stronger in its lab.
  const gamer = (lab, t) => { const g = SVT.rushMult(t) * SVT.bugsMult(t); return g > 1 ? g * (1 + SVT.labPassive(lab, "gamer")) : g; };
  SVT.boostMult = (lab, t) => gamer(lab, t) * vaultMult * (SVT.isRaid(lab) && SVT.hoardMult ? SVT.hoardMult() : 1);
  // Passives of the node's super manager (always on while assigned): speed, load and that node's price cut.
  SVT.passives = (lab, kind, n) => {
    const s = superOn(lab, kind, n), p = (s && s.ab.passive) || {};
    return { speed: 1 + (p.speed || 0), load: 1 + (p.load || 0), discount: p.discount || 0 };
  };
  // Lab-wide passives: +revenue (The Unicorn) and shorter cooldowns (The Venture Capitalist). The best one counts.
  const labPassive = (lab, key) => {
    let best = 0;
    for (const k in lab.assign) { const m = lab.managers[lab.assign[k]]; if (m && SVT.isSuper(m)) best = Math.max(best, (SVT.abilityOf(m).passive || {})[key] || 0); }
    if (SVT.supersIn) SVT.supersIn(lab).forEach((m) => { best = Math.max(best, (SVT.abilityOf(m).passive || {})[key] || 0); });
    return best;
  };
  SVT.revenueMult = (lab) => 1 + labPassive(lab, "revenue");
  SVT.labPassive = labPassive;
  SVT.cooldownMult = (lab) => 1 - labPassive(lab, "cooldowns");
  // The ability running on a node right now, or null. Regular: { kind, mult } plus speed/load/off; special: kind
  // "special" with id, icon and its effects (speed, load, direct = sell from the floor at x cash, cash = x on
  // deliveries, vacuum = the lift empties crates in one go, warp = seconds between floor-to-surface jumps, off =
  // lab-wide price cut).
  SVT.activeAbility = (lab, kind, n, t) => {
    const m = SVT.mgrOf(lab, kind, n);
    if (!SVT.isActive(m, t)) return null;
    const ab = SVT.abilityOf(m);
    if (ab.kind === "special") {
      return { kind: "special", id: ab.id, name: ab.name, icon: ab.icon, mult: ab.speed || ab.load || ab.direct || ab.cash || ab.allDiscount || 1, speed: ab.speed || 1, load: ab.load || 1,
        direct: ab.direct || 0, cash: ab.cash || 1, vacuum: !!ab.vacuum, warp: ab.warp || 0, off: ab.allDiscount || 0 };
    }
    const st = SVT.statsOf(m, ab);
    return { kind: ab.kind, id: ab.id, name: ab.name, icon: B.ABILITY_KINDS[ab.kind].icon, mult: ab.kind === "discount" ? st.off : st.mult,
      speed: ab.kind === "speed" ? st.mult : 1, load: ab.kind === "storage" ? st.mult : 1, direct: 0, cash: 1, vacuum: false, warp: 0, off: ab.kind === "discount" ? st.off : 0 };
  };
  // How much faster the node runs: passive speed x active speed. Cycles, trips and animations all follow it.
  SVT.speedMult = (lab, kind, n, t) => {
    const a = SVT.activeAbility(lab, kind, n, t);
    return SVT.passives(lab, kind, n).speed * (a ? a.speed : 1);
  };
  // How much more each cycle, trip or cart carries: passive load x active load x world multipliers.
  SVT.loadMult = (lab, kind, n, t) => {
    const a = SVT.activeAbility(lab, kind, n, t);
    return SVT.passives(lab, kind, n).load * (a ? a.load : 1) * worldMult(lab, kind, n);
  };
  // Throughput multiplier of a node: speed x load.
  SVT.nodeMult = (lab, kind, n, t) => SVT.speedMult(lab, kind, n, t) * SVT.loadMult(lab, kind, n, t);
  // Cash multiplier on everything the lab earns: the Unicorn's +25%, and x3 on deliveries while the Overclocker runs.
  SVT.cashMult = (lab, t, delivered) => {
    let x = SVT.revenueMult(lab) * SVT.boostMult(lab, t);
    if (delivered) { const a = SVT.activeAbility(lab, "commercial", 0, t); if (a) x *= a.cash; }
    return x;
  };
  // Price cut on a node: its own Price ability or the lab-wide Venture Capitalist cut (the bigger one), on top of the
  // super manager's passive cut. 0.4 means 40% off.
  SVT.labDiscount = (lab, t) => { const a = SVT.activeAbility(lab, "commercial", 0, t); return a ? a.off : 0; };
  SVT.discount = (lab, kind, n, t) => {
    const a = SVT.activeAbility(lab, kind, n, t);
    const own = a && a.kind === "discount" ? a.off : 0;
    const active = Math.max(own, SVT.labDiscount(lab, t));
    return 1 - (1 - SVT.passives(lab, kind, n).discount) * (1 - active);
  };

  // Rates in $/s (what each node could move if running).
  // `real` (v0.50, used by Max all): the warehouse at what it really ships. The cart takes up to WH_HEAVY loads a
  // trip (v0.46.4), so it moves up to WH_HEAVY times its listed capacity, and the lift's round trip (down to the
  // deepest floor at its speed, a stop at every floor, filling up, and the drop-off at the top) is what it can bring.
  SVT.rates = (lab, t, real) => {
    t = t || now();
    const P = SVT.prestigeMult(lab), depth = lab.floors.length;
    const floors = lab.floors.map((f, i) => B.floorOutput(i + 1, f.lvl) * P * SVT.nodeMult(lab, "floor", i + 1, t));
    // Floors selling straight from the floor (Dropshipper, Unicorn) bypass the lift and the warehouse.
    let build = 0, direct = 0;
    floors.forEach((r, i) => { const a = SVT.activeAbility(lab, "floor", i + 1, t); if (a && a.direct) direct += r * a.direct; else build += r; });
    const freight = B.freightCap(lab.freight.lvl, depth, SVT.hubRaid(lab)) * P * SVT.nodeMult(lab, "freight", 0, t);
    const commercial = B.commercialCap(lab.commercial.lvl, SVT.hubRaid(lab)) * P * SVT.nodeMult(lab, "commercial", 0, t) * (real ? B.WH_HEAVY : 1);
    const min = Math.min(build, freight, commercial);
    const limit = min === build ? "build" : min === freight ? "freight" : "commercial";
    const income = min * SVT.cashMult(lab, t, true) + direct * SVT.cashMult(lab, t);
    return { floors, build, freight, commercial, direct, income, limit };
  };

  // ---------- lift ----------
  // Like Idle Miner's elevator: a tap sends it on one trip (a manager keeps sending it), and a trip always finishes.
  // Down one floor every 1/speed s, stop at each floor with stock and pour it in at the loading speed until the floor
  // is empty or the car is full, turn back once full or past the last floor, then empty it over UNLOAD_TIME at the top.
  // Average throughput matches B.freightCap.
  SVT.liftCapacity = (lab, t) => B.freightLoad(lab.freight.lvl, SVT.hubRaid(lab)) * SVT.prestigeMult(lab) * SVT.loadMult(lab, "freight", 0, t);
  SVT.liftLoadRate = (lab, t) => SVT.liftCapacity(lab, t) / B.liftFillTime(lab.freight.lvl) * SVT.speedMult(lab, "freight", 0, t);
  // The next floor below the car with something waiting. v0.48.1 (user: "Lift is now having the same issues not
  // picking up"): the car's height adds up in small steps, so it could sit at 2.9999999999 just above floor 3, and
  // the old floor(y + 1e-9) + 1 rounded that past floor 3: the car turned back empty, skipping the floor it was about
  // to reach. Now the search starts at the floor the car hasn't passed yet (ceil), and after the floor it last
  // stopped at (`at`, reset at the start of each trip).
  function nextStop(lab, from, at) {
    for (let k = Math.max((at || 0) + 1, Math.ceil(from - 1e-6)); k <= lab.floors.length; k++) if (k >= 1 && lab.floors[k - 1].stock > 0) return k;
    return 0;
  }
  function stepLift(lab, dt, t) {
    const L = lab.lift || (lab.lift = newLift());
    // A speed ability runs the whole trip faster: the car, the stops, loading and unloading.
    const sp = SVT.speedMult(lab, "freight", 0, t), speed = B.freightSpeed(lab.freight.lvl) * sp;
    const STOP_TIME = B.LIFT_STOP / sp, UNLOAD_TIME = B.LIFT_UNLOAD / sp;
    let guard = 20;
    while (dt > 1e-9 && guard-- > 0) {
      if (L.phase === "idle") {
        if (!SVT.mgrOf(lab, "freight", 0) && !L.go) return;
        if (!nextStop(lab, 0)) { L.go = false; return; }
        L.go = false; L.phase = "down"; L.at = 0;
      } else if (L.phase === "down") {
        const k = nextStop(lab, L.y, L.at);
        if (!k) { L.phase = "up"; continue; }
        const need = (k - L.y) / speed;
        if (need > dt) { L.y += speed * dt; return; }
        dt -= need; L.y = k; L.at = k; L.phase = "load"; L.timer = STOP_TIME;
      } else if (L.phase === "load") {
        if (L.timer > 0) { if (L.timer > dt) { L.timer -= dt; return; } dt -= L.timer; L.timer = 0; }
        const f = lab.floors[L.at - 1], cap = SVT.liftCapacity(lab, t), rate = SVT.liftLoadRate(lab, t);
        const hyper = SVT.activeAbility(lab, "freight", 0, t);
        if (hyper && hyper.vacuum && f) { L.load += f.stock; f.stock = 0; L.phase = "down"; continue; } // The Hyperloop: the whole crate in one go
        // v0.48.2 (user: "Lift goes to slow. I want it to pick up up to the limit"): one load per trip again (v0.48.1's
        // up-to-10-loads trips are gone); the skipped-floor fix in nextStop stays.
        const want = Math.min(cap - L.load, f ? f.stock : 0);
        if (want > 1e-9) {
          const used = Math.min(dt, want / rate), take = Math.min(want, rate * used);
          f.stock -= take; L.load += take; dt -= used;
          if (take < want - 1e-9) return;
        }
        L.phase = L.load >= cap - 1e-9 ? "up" : "down";
      } else if (L.phase === "up") {
        const need = L.y / speed;
        if (need > dt) { L.y -= speed * dt; return; }
        dt -= need; L.y = 0; L.phase = "unload"; L.timer = UNLOAD_TIME;
      } else if (L.phase === "unload") {
        if (L.timer > dt) { const out = L.load * dt / L.timer; lab.lobby += out; L.load -= out; L.timer -= dt; return; }
        dt -= L.timer;
        lab.lobby += L.load; L.load = 0; L.phase = "idle";
      }
    }
  }

  // ---------- simulation ----------
  // Floors build in cycles: one cycle adds a cycle's worth of products to the crate when it ends.
  // The warehouse ships in trips: a cart loads up to a trip's worth at the top of the shaft, is paid when it reaches the
  // warehouse halfway through, and rolls back empty.
  // A tap runs one cycle or trip; a manager starts the next one straight away.
  // `left` counts down in base seconds (a full cycle is FLOOR_CYCLE, a trip WH_TRIP) and runs sp times faster
  // under a speed ability, so the countdown bars, the cart and the workers all visibly speed up.
  // Returns the cash a floor sold directly (Dropshipper / Unicorn active: the cycle's output skips the lift and the
  // warehouse and is paid at x value straight away).
  function stepFloor(lab, f, n, dt, t) {
    const mgr = !!SVT.mgrOf(lab, "floor", n), T = B.FLOOR_CYCLE, sp = SVT.speedMult(lab, "floor", n, t);
    dt *= sp;
    let guard = 50, earned = 0;
    while (dt > 1e-9 && guard-- > 0) {
      if (!(f.left > 0)) { if (!mgr) return earned; f.left = T; }
      if (f.left > dt) { f.left -= dt; return earned; }
      dt -= f.left; f.left = 0;
      const out = B.floorOutput(n, f.lvl) * SVT.prestigeMult(lab) * SVT.loadMult(lab, "floor", n, t) * T;
      const a = SVT.activeAbility(lab, "floor", n, t);
      if (a && a.direct) { const cash = out * a.direct * SVT.cashMult(lab, t); lab.cash += cash; lab.lifetime += cash; earned += cash; }
      else f.stock += out;
    }
    return earned;
  }
  function stepWarehouse(lab, dt, t) {
    const c = lab.commercial, mgr = !!SVT.mgrOf(lab, "commercial", 0);
    // v0.46.3: heal a cart or lobby left in a broken state by an old save (NaN or Infinity stopped every trip)
    if (!Number.isFinite(c.left) || c.left > B.WH_TRIP) { c.left = 0; c.loaded = false; c.carry = 0; }
    if (!Number.isFinite(lab.lobby) || lab.lobby < 0) lab.lobby = 0;
    const sp = SVT.speedMult(lab, "commercial", 0, t);
    dt *= Number.isFinite(sp) && sp > 0 ? sp : 1;
    let earned = 0, guard = 50;
    while (dt > 1e-9 && guard-- > 0) {
      if (!(c.left > 0)) {
        if (!mgr || !(lab.lobby > 0)) return earned;
        SVT.startShip(lab, t);
      }
      // The empty cart reaches the lift and loads there, then is paid back at the warehouse. v0.46.2 (user: "warehouse
      // isn't always picking up money"): it loads as it leaves the lift (55% of the trip, where the picture has it
      // pull away) instead of the moment it arrives.
      const half = B.WH_TRIP * 0.45;
      // v0.47.1: `>=`, so a cart stopped exactly at the halfway mark still loads (it used to drive off empty).
      if (!c.loaded && c.left > half - 1e-9) {
        if (c.left - half > dt) { c.left -= dt; return earned; }
        dt -= c.left - half; c.left = half;
        const cap = SVT.shipLoad(lab, t);
        // v0.47.1 (user: "I don't want it to wait. If there is available money to pick up it should pick it up"): no
        // more waiting for the lift to finish pouring; the cart takes what is there when it arrives.
        // v0.46.4 (user: "warehouse ... not picking up all the time"): one lift drop is often several cart loads (the
        // lift's trip is longer than the cart's), so a full cart left the rest of the pile at the top. The cart takes
        // the whole pile, up to HEAVY loads. v0.46.5 (user: "now it goes slower than it should"): at normal speed.
        const take = Math.min(lab.lobby, cap * B.WH_HEAVY);
        lab.lobby -= take; c.carry = take; c.loaded = true;
        continue;
      }
      if (c.left > dt) { c.left -= dt; return earned; }
      dt -= c.left; c.left = 0;
      const pay = (c.carry || 0) * SVT.cashMult(lab, t, true); // v0.30: Unicorn +25%, Overclocker x3 on deliveries
      earned += pay; lab.cash += pay; lab.lifetime += pay; c.carry = 0;
      c.trips = (c.trips || 0) + 1; // v0.55: the warehouse scene plays one shipment per delivery
    }
    return earned;
  }
  SVT.shipLoad = (lab, t) => B.commercialCap(lab.commercial.lvl, SVT.hubRaid(lab)) * SVT.prestigeMult(lab) * SVT.loadMult(lab, "commercial", 0, t) * B.WH_TRIP;
  // A trip starts at the warehouse: the worker pushes the empty cart to the lift, loads up, and pushes it back.
  SVT.startShip = (lab) => {
    const c = lab.commercial;
    c.carry = 0; c.loaded = false; c.left = B.WH_TRIP; delete c.slow;
  };
  function tickLab(lab, dt, t) {
    let earned = 0;
    lab.floors.forEach((f, i) => { earned += stepFloor(lab, f, i + 1, dt, t); });
    // The Quantum Courier: every `warp` seconds, everything on every floor jumps to the top of the shaft.
    const warp = SVT.activeAbility(lab, "freight", 0, t);
    if (warp && warp.warp) {
      const L = lab.lift || (lab.lift = newLift());
      if (!(L.warpAt > t)) { lab.floors.forEach((f) => { lab.lobby += f.stock; f.stock = 0; }); L.warpAt = t + warp.warp; lab.warped = t; }
    }
    stepLift(lab, dt, t);
    earned += stepWarehouse(lab, dt, t);
    const a = Math.min(1, dt / 8); // income arrives per trip, so smooth over a few trips
    lab.rate = lab.rate * (1 - a) + (earned / dt) * a;
    if (SVT.isRaid(lab) && !lab.won && SVT.raidProgress(lab).p >= 1) {
      lab.won = true;
      const first = lab.stage > S.raid.cleared, pay = first ? SVT.raidStage(lab).tokens : SVT.RAID.TOKENS.replay;
      S.raid.cleared = Math.max(S.raid.cleared, lab.stage);
      S.raid.tokens = (S.raid.tokens || 0) + pay;
      if (first && SVT.superCoinsAdd) SVT.superCoinsAdd(SVT.SUPER.RAID_COINS);
      emit("raidClear", { stage: lab.stage, tokens: pay, first });
    }
    return earned;
  }
  // Long gaps (app in background) are replayed in 1-second steps so nothing is lost.
  SVT.lastError = null;
  SVT.reportError = (e, where) => {
    const msg = (e && e.message) || String(e), first = !SVT.lastError || SVT.lastError.msg !== msg;
    SVT.lastError = { msg, where: where || "", at: Date.now(), stack: (e && e.stack) || "" };
    if (first) { console.error("SVT error in " + (where || "?"), e); emit("error", SVT.lastError); }
  };
  SVT.tick = (dt) => {
    const t = now();
    for (const id in S.labs) {
      if (SVT.labBeaten(S.labs[id])) continue; // beaten labs are closed
      // v0.46.3: one broken lab must not stop the others (or the warehouse after it) from running; the error is kept
      // and shown once so it can be reported.
      try { for (let s = dt; s > 0; s -= 1) tickLab(S.labs[id], Math.min(1, s), t - s + Math.min(1, s)); } catch (e) { SVT.reportError(e, id); }
      if (SVT.superAuto) SVT.superAuto(S.labs[id]); // v0.53: Early Bird super managers use their power when ready
    }
    S.lastSeen = Date.now();
  };

  // Offline: only nodes with a manager keep running; capped at OFFLINE_CAP seconds.
  function applyOffline() {
    const away = Math.min((Date.now() - S.lastSeen) / 1000, B.OFFLINE_CAP);
    if (!(away > 30)) return null;
    const result = {};
    const step = 5, t0 = now() - away;
    for (const id in S.labs) {
      const lab = S.labs[id];
      if (SVT.labBeaten(lab)) continue;
      let earned = 0;
      for (let s = 0; s < away; s += step) earned += tickLab(lab, Math.min(step, away - s), t0 + s);
      const owl = labPassive(lab, "offline"); // v0.53: Night Owl super manager
      if (owl > 0 && earned > 0) { lab.cash += earned * owl; lab.lifetime += earned * owl; earned *= 1 + owl; }
      lab.rate = 0;
      if (earned > 0) result[id] = earned;
    }
    return { seconds: away, earned: result, capped: (Date.now() - S.lastSeen) / 1000 > B.OFFLINE_CAP };
  }

  // ---------- actions ----------
  SVT.tap = (kind, n) => {
    const lab = SVT.lab();
    if (SVT.mgrOf(lab, kind, n)) return;
    // One tap, one cycle: ignored while that cycle (or lift trip) is still going.
    if (SVT.running(lab, kind, n)) return;
    if (kind === "freight") {
      if (!lab.floors.some((f) => f.stock > 0)) { SVT.toast && SVT.toast("Nothing waiting on the floors yet"); return; }
      lab.lift.go = true;
    } else if (kind === "commercial") {
      if (!(lab.lobby > 0)) { SVT.toast && SVT.toast("Nothing at the top of the shaft to ship yet"); return; }
      SVT.startShip(lab);
    } else SVT.nodeOf(lab, kind, n).left = B.FLOOR_CYCLE;
    emit("tap", { kind, n });
  };

  // ×10 rounds up to the next multiple, like Idle Miner: Lv 56 ×10 buys 4 (to 60), Lv 60 ×10 buys 10 (to 70).
  // Max buys as much as the cash affords, landing on a multiple of 50 when it can (see B.bulk).
  SVT.stepTo = (lv, step) => step - (lv % step);
  // "next" buys up to the next unlock: unlocks come every 5 levels (and the big milestones 10, 25, 50... are on them).
  SVT.buyAmount = (lv) => (S.buy === "max" ? Infinity : S.buy === "next" ? SVT.stepTo(lv || 0, 5) : S.buy === 1 ? 1 : SVT.stepTo(lv || 0, S.buy));
  // v0.36.1: Next jumped to the cap, else the next multiple of 100 or 50, else the next unlock.
  // v0.55 (user: "Next should auto do the highest multiple of 5 for upgrades, then do max"): Next buys up to the
  // highest multiple of 5 the cash reaches, and the level cap once everything left is affordable. When even the next
  // multiple of 5 is out of reach it shows that one (what to save for).
  SVT.nextAmount = (lab, kind, n, L) => {
    const max = SVT.maxLevel(lab, kind), room = max - L;
    if (room <= 0) return 0;
    const can = B.bulk(kind, n, L, Infinity, lab.cash, SVT.discount(lab, kind, n), SVT.costScale(lab, kind, n), max, SVT.growthOf(lab, kind));
    const afford = lab.cash >= can.cost ? can.count : 0;
    if (afford >= room) return room;
    const k = Math.floor((L + afford) / 5) * 5 - L;
    return k > 0 ? k : Math.min(room, SVT.stepTo(L, 5));
  };
  SVT.quote = (lab, kind, n) => {
    const L = SVT.levelOf(lab, kind, n);
    const want = S.buy === "next" ? SVT.nextAmount(lab, kind, n, L) : SVT.buyAmount(L);
    return B.bulk(kind, n, L, want, lab.cash, SVT.discount(lab, kind, n), SVT.costScale(lab, kind, n), SVT.maxLevel(lab, kind), SVT.growthOf(lab, kind));
  };

  SVT.upgrade = (kind, n) => {
    const lab = SVT.lab();
    return SVT.upgradeBy(lab, kind, n, SVT.quote(lab, kind, n));
  };
  // Buy a quoted bundle { count, cost } on a node (the quote comes from SVT.quote or B.bulk).
  SVT.upgradeBy = (lab, kind, n, q) => {
    if (!q || q.count <= 0 || lab.cash < q.cost) return false;
    const node = SVT.nodeOf(lab, kind, n);
    const before = node.lvl;
    lab.cash -= q.cost;
    node.lvl += q.count;
    // Report every 5-level unlock crossed (big milestones flagged).
    const ms = kind === "floor" ? B.FLOOR_MILESTONES : B.HUB_MILESTONES;
    const step = kind === "floor" ? B.FLOOR_STEP : B.HUB_STEP;
    let crossed = [];
    for (let l = Math.floor(before / 5) * 5 + 5; l <= node.lvl; l += 5) crossed.push({ lvl: l, mult: ms[l] || step, big: !!ms[l] });
    if (crossed.length) emit("unlock", { kind, n, crossed });
    emit("change");
    return true;
  };

  SVT.nextFloor = (lab) => {
    const n = lab.floors.length + 1;
    if (n > (SVT.isRaid(lab) ? SVT.raidStage(lab).floors : B.FLOORS)) return null;
    const wall = SVT.isRaid(lab) ? undefined : B.WALLS[n];
    const blocked = wall !== undefined && lab.round <= wall;
    return { n, cost: SVT.isRaid(lab) ? SVT.raidUnlock(lab, n) : B.unlockCost(n) * SVT.costScale(lab, "floor", n), blocked, round: blocked ? B.ROUNDS[wall] : null };
  };
  // Viking Raid (v0.33.3, user's call: opening mines was far cheaper than upgrading them or hiring): a new shaft costs
  // as much as taking the shaft above it from Lv 1 to the stage's max level. v0.51: to RAID.UNLOCK_LV only.
  SVT.raidUnlock = (lab, n) => {
    const m = Math.max(1, n - 1), cap = SVT.maxLevel(lab, "floor"), to = Math.min(cap, SVT.RAID.UNLOCK_LV || cap);
    return B.bulk("floor", m, 1, to - 1, 0, 0, SVT.costScale(lab, "floor", m), cap, SVT.growthOf(lab, "floor")).cost;
  };

  SVT.unlockFloor = () => {
    const lab = SVT.lab();
    const nf = SVT.nextFloor(lab);
    if (!nf || nf.blocked || lab.cash < nf.cost) return false;
    lab.cash -= nf.cost;
    lab.floors.push(newFloor());
    emit("floor", { n: nf.n });
    emit("change");
    return true;
  };

  // v0.41 (user: "a max purchase for mines, buy as many mines as the money allows"): open shafts (or floors) one after
  // another while the cash lasts, stopping at a tech-era wall or the last one. Returns the count opened.
  SVT.unlockMany = () => {
    let n = 0;
    while (n < 60 && SVT.unlockFloor()) n++;
    return n;
  };
  // How many Unlock max would open right now and what they cost together (no side effects).
  SVT.unlockManyQuote = (lab) => {
    const saved = lab.floors, cash = lab.cash;
    let count = 0, cost = 0;
    lab.floors = saved.slice();
    for (let i = 0; i < 60; i++) {
      const nf = SVT.nextFloor(lab);
      if (!nf || nf.blocked || cash - cost < nf.cost) break;
      cost += nf.cost; count++; lab.floors.push(newFloor());
    }
    lab.floors = saved;
    return { count, cost };
  };

  // One independent roll per hire against the rarity odds (rarest first).
  SVT.rollRank = (rnd) => {
    let roll = rnd === undefined ? Math.random() : rnd;
    for (const r of B.RANKS) { if (roll < r.odds) return r.id; roll -= r.odds; }
    return "common";
  };
  // v0.42: one price list for every mine, labs and Viking Raid alike (see B.hireCost).
  SVT.hireCost = (lab, role) => B.hireCost(role, (lab.hires && lab.hires[role]) || 0);
  // Hiring adds a manager to the Owned list; the player chooses where it works.
  SVT.hire = (role) => {
    const lab = SVT.lab();
    const cost = SVT.hireCost(lab, role);
    if (lab.cash < cost) return false;
    lab.cash -= cost;
    const rank = SVT.rollRank(), r = SVT.rank(rank);
    // Epic and Legendary hires are the role's named super manager; the rest roll one of the three regular abilities.
    const ability = B.ABILITIES[role][0].id; // v0.42: every manager is a Speed manager; the rarity sets its strength
    void r;
    const names = SVT.isRaid(lab) && SVT.VIKING_NAMES ? SVT.VIKING_NAMES : SVT.MANAGER_NAMES; // v0.43: Norse names in the raid
    const mgr = { id: lab.nextMgr++, role, rank, ability, name: names[Math.floor(Math.random() * names.length)], paid: cost, activeUntil: 0, cdUntil: 0 };
    lab.managers[mgr.id] = mgr;
    lab.hires[role]++;
    emit("hire", { mgr });
    emit("change");
    return mgr;
  };

  // v0.39 (user ask): hire for every empty seat of a role while the cash lasts. Floors: one per floor without a
  // manager (the hires go straight onto those floors, rarest deepest); lift and warehouse: the one seat if empty.
  SVT.seatsOpen = (lab, role) => {
    if (role === "floor") return lab.floors.filter((f, i) => !lab.assign[SVT.slotKey("floor", i + 1)]).length;
    return lab.assign[SVT.slotKey(role, 0)] ? 0 : 1;
  };
  // v0.40.1 (user: "make hire max hire max; it says full but I want it to hire"): seats or no seats, Hire max keeps
  // hiring while the cash lasts, up to HIRE_MAX_PRESS a press. The best hires then take the seats: floors through
  // Auto-assign (rarest deepest), the lift or warehouse seat goes to a rarer hire unless the sitter is mid-ability.
  SVT.HIRE_MAX_PRESS = 25;
  SVT.hireMany = (role, limit) => SVT.quietly(() => hireMany(role, limit));
  function hireMany(role, limit) {
    const lab = SVT.lab(), t = now();
    let open = limit === undefined ? SVT.HIRE_MAX_PRESS : Math.min(limit, SVT.HIRE_MAX_PRESS);
    const hired = [];
    while (open > 0 && lab.cash >= SVT.hireCost(lab, role)) {
      const m = SVT.hire(role);
      if (!m) break;
      hired.push(m); open--;
    }
    if (hired.length) {
      if (role === "floor") SVT.autoAssign();
      else {
        const best = SVT.owned(lab, role)[0], cur = SVT.mgrOf(lab, role, 0);
        const busy = cur && (cur.activeUntil > t || cur.cdUntil > t);
        if (best && (!cur || (!busy && RANK_ORDER[best.rank] < RANK_ORDER[cur.rank]))) SVT.assign(best.id, role, 0);
      }
    }
    return hired;
  }
  // How many hires "Hire max" would make right now (same rule, no side effects).
  SVT.hireManyQuote = (lab, role) => {
    let open = SVT.HIRE_MAX_PRESS, cash = lab.cash, k = lab.hires[role] || 0, n = 0;
    const costAt = (kk) => { const saved = lab.hires[role]; lab.hires[role] = kk; const c = SVT.hireCost(lab, role); lab.hires[role] = saved; return c; };
    while (open > 0 && cash >= costAt(k)) { cash -= costAt(k); k++; open--; n++; }
    return n;
  };
  // v0.39 (user ask): Max all. Buys levels until nothing is affordable.
  // v0.40.2 (user: "make the max upgrade apply the best possible upgrade for backlogging"): no fixed order any more.
  // Every buy goes to the upgrade that raises the lab's income the most per dollar, which is whatever is backing up:
  // floors piling up behind a slow lift get a lift level, a lift waiting on the warehouse gets a warehouse level,
  // hubs idling over weak floors get floor levels. Levels are bought up to the next unlock (every 5) so milestone
  // multipliers count, the lab is re-measured after each buy, and it repeats while anything is affordable.
  // Returns { levels, spent, nodes, order }. SVT.upgradeOrder (deepest floor, lift, warehouse, then up) only breaks ties.
  SVT.UPGRADE_MAX_STEPS = 2000;
  SVT.upgradeOrder = (lab) => {
    const F = lab.floors.length, list = [];
    if (F) list.push(["floor", F]);
    list.push(["freight", 0], ["commercial", 0]);
    for (let n = F - 1; n >= 1; n--) list.push(["floor", n]);
    return list;
  };
  // The next bundle to buy on a node: up to the next unlock, or whatever the cash affords; null when nothing is.
  SVT.upgradeChunk = (lab, kind, n) => {
    const L = SVT.levelOf(lab, kind, n), max = SVT.maxLevel(lab, kind);
    if (L >= max) return null;
    const args = [kind, n, L, 0, lab.cash, SVT.discount(lab, kind, n), SVT.costScale(lab, kind, n), max, SVT.growthOf(lab, kind)];
    args[3] = Math.min(SVT.stepTo(L, 5), max - L);
    let q = B.bulk(...args);
    if (lab.cash < q.cost) { args[3] = Infinity; q = B.bulk(...args); }
    return q.count > 0 && lab.cash >= q.cost ? q : null;
  };
  // The best next buy right now: the node whose next bundle adds the most $/s per dollar spent.
  // v0.49.1 (user: "quit upgrading the warehouse if the lift is still going to be slower because it has to go down
  // farther"): the hubs are compared on what they really move, the lift's round trip down to the deepest floor
  // included (SVT.rates), with manager abilities left out (a running Speed ability made the lift look fast for a
  // moment). The warehouse is never bought while it already ships at least what the lift brings up, and the lift is
  // never bought while it already beats both the floors and the warehouse, even when Max all is only spending down.
  // v0.50 (user: "Max upgrade on lift is still having the lift be overall slower than the warehouse"): the warehouse
  // counts at what it really ships (up to WH_HEAVY loads a trip), so the lift keeps getting levels until its whole
  // round trip keeps up with the cart, not just with the cart's listed load.
  SVT.bestUpgrade = (lab, t) => {
    t = (t || now()) + 1e9; // far past every running ability: steady-state rates
    const r0 = SVT.rates(lab, t, true), base = r0.income;
    // v0.52.2 (user: "a lot of lag when I click ... update"): one node changes per try, so the income after a buy is
    // worked out from r0 by swapping that node's own number (multipliers don't depend on level) instead of re-running
    // SVT.rates for every node on every step. Same result, about 30x faster on a 30-floor lab.
    const raid = SVT.hubRaid(lab), depth = lab.floors.length, P = SVT.prestigeMult(lab);
    const cm = SVT.cashMult(lab, t, true), extra = r0.direct * SVT.cashMult(lab, t);
    const quickIncome = (kind, n, L) => {
      let b = r0.build, f = r0.freight, c = r0.commercial;
      if (kind === "floor") { const L0 = lab.floors[n - 1].lvl, o0 = B.floorOutput(n, L0); b += o0 > 0 ? r0.floors[n - 1] * (B.floorOutput(n, L) / o0 - 1) : B.floorOutput(n, L) * P * SVT.nodeMult(lab, "floor", n, t); }
      else if (kind === "freight") f *= B.freightCap(L, depth, raid) / B.freightCap(lab.freight.lvl, depth, raid);
      else c *= B.commercialCap(L, raid) / B.commercialCap(lab.commercial.lvl, raid);
      return [Math.min(b, f, c) * cm + extra, soft(b, f, c)];
    };
    // v0.53.5: a soft minimum breaks ties. When nothing raises income right now (the bottleneck's next level is out of
    // reach), the spare cash goes to whatever is closest to being the bottleneck instead of the first node in the list.
    const soft = (b, f, c) => Math.pow(Math.pow(b, -8) + Math.pow(f, -8) + Math.pow(c, -8), -1 / 8);
    const soft0 = soft(r0.build, r0.freight, r0.commercial);
    let best = null;
    for (const [kind, n] of SVT.upgradeOrder(lab)) {
      if (kind === "commercial" && r0.commercial >= r0.freight) continue;
      if (kind === "freight" && r0.freight >= r0.commercial && r0.freight >= r0.build) continue;
      const q = SVT.upgradeChunk(lab, kind, n);
      if (!q) continue;
      const node = SVT.nodeOf(lab, kind, n);
      const [inc, sf] = quickIncome(kind, n, SVT.levelOf(lab, kind, n) + q.count), gain = inc - base;
      const score = gain / q.cost, tie = (sf - soft0) / q.cost;
      if (!best || score > best.score || (score === best.score && tie > best.tie)) best = { kind, n, q, gain, score, tie, base };
    }
    // v0.53.5: opening the next floor is a buy too. Once the floors are maxed it's the only thing that raises income,
    // and Max all used to pour that money into lift and warehouse levels nothing could use.
    const nf = SVT.nextFloor(lab);
    if (nf && !nf.blocked && nf.cost > 0 && lab.cash >= nf.cost) {
      const add = B.floorOutput(depth + 1, 1) * P * SVT.nodeMult(lab, "floor", depth + 1, t);
      const b = r0.build + add, f = r0.freight * B.freightCap(lab.freight.lvl, depth + 1, raid) / B.freightCap(lab.freight.lvl, depth, raid), c = r0.commercial;
      const gain = Math.min(b, f, c) * cm + extra - base, score = gain / nf.cost, tie = (soft(b, f, c) - soft0) / nf.cost;
      if (gain > 0 && (!best || score > best.score || (score === best.score && tie > best.tie))) best = { kind: "unlock", n: nf.n, q: { count: 1, cost: nf.cost }, gain, score, tie, base };
    }
    return best;
  };
  SVT.cheapestUpgrade = (lab) => {
    let best = null;
    for (const [kind, n] of SVT.upgradeOrder(lab)) {
      const q = SVT.upgradeChunk(lab, kind, n);
      if (q && (!best || q.cost < best.q.cost)) best = { kind, n, q };
    }
    return best;
  };
  // v0.53.5 (user: "Make the max all button max the most efficiently"): Max all first plans the whole spend. Income is
  // the smallest of what the floors build, the lift carries and the warehouse ships, so the best use of the cash is the
  // highest income X that all three can reach together: the lift and the warehouse each go to the lowest level that
  // moves X, and the floors get the cheapest levels (best output per dollar, up to each 5-level unlock) until they
  // build X. X is found by binary search on what that costs. Buying one bundle at a time (the old way) overshot: a lift
  // bundle could pass the floors by far, and when the bottleneck's next bundle was out of reach the rest went to
  // levels that added nothing. Whatever is left after the plan still goes to the best (then cheapest) single buys.
  SVT.planUpgrades = (lab, t) => {
    t = (t || now()) + 1e9; // steady state, no running abilities
    const r0 = SVT.rates(lab, t, true), raid = SVT.hubRaid(lab), depth = lab.floors.length, cash = lab.cash;
    if (!depth || !(cash > 0)) return null;
    const quote = (kind, n, L, to) => B.bulk(kind, n, L, to - L, 0, SVT.discount(lab, kind, n), SVT.costScale(lab, kind, n), SVT.maxLevel(lab, kind), SVT.growthOf(lab, kind));
    // `extra` floors: 0, or 1 when the plan also opens the next floor (a deeper lift trip, one more floor to level).
    const nf = SVT.nextFloor(lab), canOpen = nf && !nf.blocked && nf.cost > 0 ? 1 : 0;
    const P = SVT.prestigeMult(lab);
    const hub = (kind, extra) => {
      const L0 = SVT.levelOf(lab, kind, 0), max = SVT.maxLevel(lab, kind), now0 = kind === "freight" ? r0.freight : r0.commercial;
      const cap = kind === "freight" ? (L, d) => B.freightCap(L, d, raid) : (L) => B.commercialCap(L, raid);
      const c0 = cap(L0, depth);
      return { kind, L0, max, at: (L) => now0 * cap(L, depth + extra) / c0 };
    };
    const hubSets = [0, canOpen].map((e) => [hub("freight", e), hub("commercial", e)]);
    // the lowest level reaching x (null if even the max can't), by binary search on the level
    const levelFor = (h, x) => {
      if (h.at(h.L0) >= x) return h.L0;
      if (h.at(h.max) < x) return null;
      let lo = h.L0, hi = h.max;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (h.at(mid) >= x) hi = mid; else lo = mid; }
      return hi;
    };
    const fmax = SVT.maxLevel(lab, "floor");
    const floorsFor = (x, budget, extra) => {
      const lv = lab.floors.map((f) => f.lvl), out = r0.floors.slice();
      const per = lv.map((L, i) => (B.floorOutput(i + 1, L) > 0 ? out[i] / B.floorOutput(i + 1, L) : 0));
      if (extra) { const m = P * SVT.nodeMult(lab, "floor", depth + 1, t); lv.push(1); out.push(B.floorOutput(depth + 1, 1) * m); per.push(m); }
      let b = out.reduce((a, v) => a + v, 0), spent = 0;
      while (b < x) {
        let best = null;
        for (let i = 0; i < lv.length; i++) {
          if (lv[i] >= fmax || !per[i]) continue;
          const to = Math.min(fmax, lv[i] + SVT.stepTo(lv[i], 5)), q = quote("floor", i + 1, lv[i], to);
          const gain = per[i] * B.floorOutput(i + 1, to) - out[i], score = gain / q.cost;
          if (q.count > 0 && (!best || score > best.score)) best = { i, to, q, gain, score };
        }
        if (!best) return null;
        spent += best.q.cost;
        if (spent > budget) return null;
        out[best.i] += best.gain; b += best.gain; lv[best.i] = best.to;
      }
      return { spent, lv };
    };
    const variant = (x, extra) => {
      let spent = extra ? nf.cost : 0;
      const lv = hubSets[extra].map((h) => { const L = levelFor(h, x); if (L === null) return null; spent += L > h.L0 ? quote(h.kind, 0, h.L0, L).cost : 0; return L; });
      if (lv.includes(null) || spent > cash) return null;
      const fl = floorsFor(x, cash - spent, extra);
      return fl ? { x, open: !!extra, hubs: lv, floors: fl.lv, spent: spent + fl.spent } : null;
    };
    const plan = (x) => {
      const a = variant(x, 0), b = canOpen ? variant(x, 1) : null;
      return a && b ? (b.spent < a.spent ? b : a) : a || b;
    };
    let lo = Math.min(r0.build, r0.freight, r0.commercial), best = plan(lo);
    if (!best) return null;
    let hi = lo * 2;
    for (let g = 0; g < 200 && plan(hi); g++) { lo = hi; hi *= 2; }
    for (let it = 0; it < 40 && hi / lo > 1 + 1e-6; it++) { const mid = Math.sqrt(lo * hi); if (plan(mid)) lo = mid; else hi = mid; }
    best = plan(lo);
    return best;
  };
  SVT.upgradeAll = () => SVT.quietly(upgradeAll);
  function upgradeAll() {
    const lab = SVT.lab(), t = now();
    let levels = 0, spent = 0, nodes = 0;
    const order = [];
    const p = SVT.planUpgrades(lab, t);
    if (p) {
      const oc = p.open ? SVT.nextFloor(lab).cost : 0;
      if (p.open && SVT.unlockFloor()) { nodes++; spent += oc; order.push("open" + lab.floors.length); }
      const buy = (kind, n, to) => {
        const L = SVT.levelOf(lab, kind, n);
        if (to <= L) return;
        const q = B.bulk(kind, n, L, to - L, 0, SVT.discount(lab, kind, n), SVT.costScale(lab, kind, n), SVT.maxLevel(lab, kind), SVT.growthOf(lab, kind));
        if (SVT.upgradeBy(lab, kind, n, q)) { levels += q.count; spent += q.cost; nodes++; order.push(kind + (kind === "floor" ? n : "")); }
      };
      // the backlog first: whichever part holds income back now gets its levels first
      const r = SVT.rates(lab, t + 1e9, true);
      [["freight", r.freight, () => buy("freight", 0, p.hubs[0])], ["commercial", r.commercial, () => buy("commercial", 0, p.hubs[1])],
        ["floor", r.build, () => p.floors.map((to, i) => [to, i]).sort((a, b) => b[0] - SVT.levelOf(lab, "floor", b[1] + 1) - (a[0] - SVT.levelOf(lab, "floor", a[1] + 1))).forEach(([to, i]) => buy("floor", i + 1, to))]]
        .sort((a, b) => a[1] - b[1]).forEach((x) => x[2]());
    }
    for (let step = 0; step < SVT.UPGRADE_MAX_STEPS; step++) {
      // v0.50.1 (user: "buys everything that it can until there's no more money that can be actually spent at all"):
      // the lift-first order still decides what comes first, but once it has nothing left to buy (the lift is maxed
      // or too dear), the cheapest affordable upgrade anywhere is bought, so no spendable cash is left over.
      const b = SVT.bestUpgrade(lab, t) || SVT.cheapestUpgrade(lab);
      // v0.46.1 (user: "If I click max all I want it to max as much as it can until I have no money left"): it keeps
      // buying the best-value upgrade until nothing is affordable (v0.45 stopped early to save for the next shaft).
      if (!b || !(b.kind === "unlock" ? SVT.unlockFloor() : SVT.upgradeBy(lab, b.kind, b.n, b.q))) break;
      levels += b.kind === "unlock" ? 0 : b.q.count; spent += b.q.cost; nodes++;
      order.push(b.kind + (b.kind === "floor" || b.kind === "unlock" ? b.n : ""));
    }
    if (levels) emit("change");
    return { levels, spent, nodes, order };
  }
  // Roughly how many levels Max all could buy right now (each node quoted against the full cash; no side effects).
  SVT.upgradeAllQuote = (lab) => {
    let can = 0;
    for (const [kind, n] of SVT.upgradeOrder(lab)) {
      const L = SVT.levelOf(lab, kind, n), max = SVT.maxLevel(lab, kind);
      if (L >= max) continue;
      const q = B.bulk(kind, n, L, Infinity, lab.cash, SVT.discount(lab, kind, n), SVT.costScale(lab, kind, n), max, SVT.growthOf(lab, kind));
      if (q.count > 0 && lab.cash >= q.cost) can += q.count;
    }
    return can;
  };

  // Put an owned manager to work in a slot. Whoever was there goes back to the Owned list.
  SVT.assign = (id, kind, n) => {
    const lab = SVT.lab();
    const m = lab.managers[id];
    if (!m || m.role !== roleOf(kind)) return false;
    const from = SVT.slotOfMgr(lab, id);
    if (from) delete lab.assign[from];
    // v0.53.3 (user: "I want them to unassign the other. The issue was they weren't swapping when I clicked assign"):
    // one manager per seat. Assigning a regular manager sends the seat's super manager back to the team (and seating a
    // super manager benches the regular one, js/supers.js).
    const sup = SVT.superAt ? SVT.superAt(lab, SVT.slotKey(kind, n)) : null;
    if (sup) SVT.superUnseat(sup.id, true);
    lab.assign[SVT.slotKey(kind, n)] = id;
    emit("assign", { id });
    emit("change");
    return true;
  };
  // v0.31: Auto-assign, floors only (v0.31.1: the lift and the warehouse are left alone). The best owned Floor Leads
  // go in from the bottom up: the rarest manager runs the deepest floor, the next rarest the floor above, and so on.
  // A manager whose ability is running or cooling down stays exactly where it is and is never moved or seated.
  SVT.autoAssign = () => {
    const lab = SVT.lab(), t = now();
    const busy = (m) => m.activeUntil > t || m.cdUntil > t;
    const pool = SVT.owned(lab, "floor").filter((m) => !busy(m)); // rarest first, newest first within a rarity
    let moved = 0, i = 0;
    for (let n = lab.floors.length; n >= 1; n--) {
      const key = SVT.slotKey("floor", n), cur = lab.managers[lab.assign[key]];
      if (SVT.superAt && SVT.superAt(lab, key)) continue; // v0.53: a seated super manager keeps its floor
      if (cur && busy(cur)) continue; // leave a cooling-down manager on its floor
      const m = pool[i++];
      if (!m) { if (cur) { delete lab.assign[key]; moved++; } continue; }
      if (lab.assign[key] === m.id) continue;
      const from = SVT.slotOfMgr(lab, m.id);
      if (from) delete lab.assign[from];
      lab.assign[key] = m.id; moved++;
    }
    emit("assign", { auto: true });
    emit("change");
    return { floor: moved, skipped: SVT.owned(lab, "floor").length - pool.length };
  };
  SVT.unassign = (id) => {
    if (typeof id === "string" && SVT.superUnseat) return SVT.superUnseat(id);
    const lab = SVT.lab();
    const from = SVT.slotOfMgr(lab, id);
    if (!from) return false;
    delete lab.assign[from];
    emit("assign", { id });
    emit("change");
    return true;
  };
  // v0.31.2: managers cannot be sold (user rule); benched managers simply wait in the Owned list.

  SVT.activate = (kind, n, labArg, chained) => {
    const lab = labArg || SVT.lab();
    const m = SVT.mgrOf(lab, kind, n);
    const t = now();
    if (!m || m.cdUntil > t || m.activeUntil > t) return false;
    const st = SVT.abilityStats(m); // v0.30: the tier (or the super manager's special) sets both timers
    m.activeUntil = t + st.active;
    m.cdUntil = m.activeUntil + st.cooldown * SVT.cooldownMult(lab);
    // v0.53 super manager perks: Lucky Break may skip the cooldown; Chain Reaction fires every ready manager in the lab.
    const pas = (m.sup && SVT.abilityOf(m).passive) || {};
    if (pas.lucky && Math.random() < pas.lucky) { m.cdUntil = m.activeUntil; m.lucky = t; }
    if (pas.chain && !chained) {
      SVT.activate("freight", 0, lab, true); SVT.activate("commercial", 0, lab, true);
      lab.floors.forEach((f, i) => SVT.activate("floor", i + 1, lab, true));
    }
    emit("ability", { kind, n, lab: lab.id, sup: m.sup ? m : null, chained: !!chained });
    emit("change");
    return true;
  };

  // Funding rounds: the prestige reset. Each round needs a floor reached and resets the lab, managers included.
  SVT.nextRound = (lab) => (!SVT.isRaid(lab) && lab.round < B.ROUNDS.length ? B.ROUNDS[lab.round] : null);
  SVT.canRaise = (lab) => {
    const r = SVT.nextRound(lab);
    return !!r && lab.floors.length >= r.needFloor && (!r.maxed || SVT.labProgress(lab).p >= 1);
  };
  // How close the lab is to fully maxed (every floor open and at FLOOR_MAX, both hubs at HUB_MAX): the IPO's gate.
  SVT.labProgress = (lab) => {
    const fm = B.maxLevel("floor"), hm = B.maxLevel("freight");
    const total = B.FLOORS * (fm - 1) + 2 * (hm - 1) + (B.FLOORS - 1);
    let done = lab.floors.length - 1 + Math.min(hm, lab.freight.lvl) - 1 + Math.min(hm, lab.commercial.lvl) - 1;
    lab.floors.forEach((f) => (done += Math.min(fm, f.lvl) - 1));
    return { done, total, p: done / total };
  };
  SVT.raise = () => {
    const lab = SVT.lab();
    if (!SVT.canRaise(lab)) return false;
    const r = SVT.nextRound(lab);
    lab.round++;
    lab.cash = B.START_CASH;
    lab.floors = [newFloor()];
    lab.lobby = 0;
    lab.lift = newLift();
    lab.freight.lvl = 1; lab.freight.left = 0;
    lab.commercial.lvl = 1; lab.commercial.left = 0; lab.commercial.carry = 0; lab.commercial.loaded = false;
    lab.managers = {}; lab.assign = {}; lab.hires = { floor: 0, freight: 0, commercial: 0 };
    lab.rate = 0;
    // v0.53: every round pays Hero coins for Headhunter Slots (more for the IPO, plus any Headhunter perk here).
    // Super managers keep their seats through a round; they leave a lab only when it is beaten.
    if (SVT.superPay) SVT.superPay(lab, r);
    // v0.53.4 (user: "My super manager keeps randomly assigning itself"): a super manager used to keep its seat through
    // a round, so one left on floor 12 popped back up the moment floor 12 reopened. Now every round sends super managers
    // back to the team too, like regular managers; seat them again from any seat.
    if (SVT.superUnseatLab) SVT.superUnseatLab(lab);
    // v0.26: every round and the IPO pay wild Vault coins, on top of the beat and new-lab coins.
    if (S.vault) S.vault.wild = (S.vault.wild || 0) + B.VAULT.ROUND_COINS;
    emit("raise", { round: r, mult: SVT.prestigeMult(lab), coins: B.VAULT.ROUND_COINS });
    // Seed (labs 1-4) or IPO (any lab) can open a new location on the map.
    openLabs().forEach((l) => emit("labUnlocked", { lab: l }));
    // Raising the IPO beats the lab: it closes for good (🏆 on the map) and play moves to another open lab.
    if (SVT.labBeaten(lab)) {
      const replay = !!lab.replay;
      delete lab.replay;
      if (S.vault.replay === lab.id) S.vault.replay = null;
      payCoin(lab.id);
      if (SVT.superUnseatLab) SVT.superUnseatLab(lab);
      const next = SVT.LABS.find((l) => S.labs[l.id] && !SVT.labBeaten(S.labs[l.id]));
      if (next) S.activeLab = next.id;
      emit("labBeaten", { lab: SVT.labDef(lab.id), replay, coins: SVT.vaultCoins(lab.id) });
    }
    emit("change");
    save();
    return true;
  };

  SVT.switchLab = (id) => {
    if (!S.labs[id] || SVT.labBeaten(S.labs[id])) return false;
    S.activeLab = id;
    emit("switch");
    save();
    return true;
  };
  SVT.setBuy = (b) => { S.buy = b; emit("change"); };

  // ---------- save / load ----------
  function save() {
    try {
      S.lastSeen = Date.now();
      localStorage.setItem(SAVE_KEY, JSON.stringify(S));
    } catch (e) { /* storage unavailable: play continues without saving */ }
  }
  SVT.save = save;
  SVT.reset = () => {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    S = newState();
    emit("switch");
  };
  // v0.2-v0.4 saves kept one manager per node; move them into the Owned list, still assigned.
  const OLD_RANKS = { junior: "common", senior: "rare", vp: "epic" };
  function migrateV2(d) {
    for (const id in d.labs) {
      const lab = d.labs[id];
      lab.managers = {}; lab.assign = {}; lab.hires = { floor: 0, freight: 0, commercial: 0 }; lab.nextMgr = 1;
      const add = (m, role, key) => {
        if (!m) return;
        m.rank = OLD_RANKS[m.rank] || m.rank;
        const mm = Object.assign({ id: lab.nextMgr++, role, name: SVT.MANAGER_NAMES[(lab.nextMgr * 7) % SVT.MANAGER_NAMES.length], paid: B.hireCost(role, 0) }, m);
        lab.managers[mm.id] = mm; lab.assign[key] = mm.id; lab.hires[role]++;
      };
      Object.keys(lab.floorMgr || {}).forEach((n) => add(lab.floorMgr[n], "floor", "floor:" + n));
      add(lab.freight && lab.freight.mgr, "freight", "freight");
      add(lab.commercial && lab.commercial.mgr, "commercial", "commercial");
      delete lab.floorMgr; delete lab.floorHires;
      if (lab.freight) { delete lab.freight.mgr; delete lab.freight.hires; }
      if (lab.commercial) { delete lab.commercial.mgr; delete lab.commercial.hires; }
    }
    d.v = 3;
    return d;
  }

  SVT.load = () => {
    let raw = null;
    try { raw = localStorage.getItem(SAVE_KEY); } catch (e) {}
    if (raw) {
      try {
        const d = JSON.parse(raw);
        if (d && d.v === 2 && d.labs && d.labs.garage) S = migrateV2(d);
        else if (d && d.v === 3 && d.labs && d.labs.garage) S = d;
      } catch (e) {}
    }
    if (!S.mgr5) { // v0.30: five tiers. Super managers become Legendary; Epic and Legendary managers get their role's special.
      for (const id in S.labs) for (const mid in S.labs[id].managers) {
        const m = S.labs[id].managers[mid];
        if (m.rank === "super") m.rank = "legendary";
        const r = SVT.rank(m.rank);
        if (r && r.super) { const sp = B.ABILITIES[m.role].find((a) => a.kind === "special" && a.rank === m.rank); if (sp) m.ability = sp.id; }
        else if (r && (B.ABILITIES[m.role].find((a) => a.id === m.ability) || {}).kind === "special") m.ability = B.ABILITIES[m.role][0].id;
      }
      S.mgr5 = true;
    }
    // v0.42: Storage, Price and the Epic/Legendary specials are gone; every manager keeps its rarity and becomes that
    // role's Speed manager. A running special just ends.
    if (!S.mgr6) {
      for (const id in S.labs) {
        const lab = S.labs[id];
        for (const mid in lab.managers || {}) {
          const m = lab.managers[mid], ab = B.ABILITIES[m.role] && B.ABILITIES[m.role].find((a) => a.id === m.ability);
          if (!ab) { m.ability = B.ABILITIES[m.role][0].id; m.activeUntil = 0; }
        }
        if (lab.lift) lab.lift.warpAt = 0;
      }
      S.mgr6 = true;
    }
    if (S.buy === 100 || S.buy === 50) S.buy = "max"; // v0.20.1 drops the ×50 chip (and v0.6 dropped ×100): Max rounds to 50s
    if (!S.raid) S.raid = newRaid(); // v0.12 adds the Viking Raid island
    // v0.33: the island is rebuilt (250 stages in 5 batches, tokens, boats); old raid progress starts over.
    if (!S.raid.v2) {
      S.raid = newRaid();
      delete S.labs.raid;
      if (S.activeLab === "raid") S.activeLab = "garage";
    }
    if (!S.rush) S.rush = newRush(); // v0.16 adds Assembly Line Rush
    if (!S.bugs) S.bugs = newRush(); // v0.37 adds Bug Hunt
    if (!S.vault) S.vault = newVault(); // v0.17 adds the Tech Vault
    if (!S.hoard) S.hoard = newHoard(); // v0.35 adds the Viking Hoard
    if (!S.hoard.ship) S.hoard.ship = []; // v0.36: relics equipped on the longship
    if (!S.vault.show || typeof S.vault.show !== "object") S.vault.show = {};
    if (!(S.vault.bound >= 0)) S.vault.bound = 0;
    // v0.52.3: rarities above Ascended are gone. Those items become Ascended (with Ascended's bonus), and Singularity
    // binds made before keep their old +3 each.
    if (!S.vault.r11) {
      const top = B.VAULT.RARITIES.length - 1, R = B.VAULT.RARITIES[top];
      S.vault.items.forEach((it) => { if (it.rar > top) { it.rar = top; it.rarity = R.id; it.boost = B.VAULT.BONUS[top].mult; } });
      S.vault.boundOld = (S.vault.boundOld || 0) + (S.vault.bound || 0); S.vault.bound = 0; S.vault.r11 = true;
    }
    // v0.19: items can carry an income boost; items from before get theirs rolled now.
    S.vault.items.forEach((it) => { if (it.boost === undefined) { const b = B.VAULT.BONUS[it.rar]; it.boost = Math.random() < b.chance ? b.mult : 1; } });
    SVT.vaultRecalc();
    if (S.vault.wild === undefined) { // v0.18: 50 starter coins, and beats pay 10 instead of 1 (top up past beats)
      S.vault.wild = B.VAULT.START_COINS;
      for (const id in S.vault.beats) S.vault.coins[id] = (S.vault.coins[id] || 0) + S.vault.beats[id] * (B.VAULT.COIN_PER_BEAT - 1);
    }
    for (const id in S.labs) {
      const lab = S.labs[id];
      lab.id = id;
      if (lab.commercial.carry > 0 && lab.commercial.loaded === undefined) lab.commercial.loaded = true; // pre-v0.12.1 trip in flight
    }
    if (!S.labs[S.activeLab]) S.activeLab = "garage";
    // Labs beaten before v0.17 pay their coin now.
    for (const id in S.labs) if (SVT.labBeaten(S.labs[id]) && !SVT.labDone(id)) payCoin(id);
    if (S.vault.replay && !SVT.labReplaying(S.labs[S.vault.replay])) S.vault.replay = null;
    openLabs();
    if (SVT.labBeaten(S.labs[S.activeLab])) { const l = SVT.LABS.find((x) => S.labs[x.id] && !SVT.labBeaten(S.labs[x.id])); if (l) S.activeLab = l.id; }
    // v0.20: every new lab opening pays OPEN_COINS wild coins; labs already open get theirs once.
    if (!S.vault.openPaid) {
      S.vault.openPaid = true;
      S.vault.wild += Object.keys(S.labs).filter((id) => id !== "garage" && id !== "raid").length * B.VAULT.OPEN_COINS;
    }
    if (SVT.vaultFixSlots) SVT.vaultFixSlots(); // v0.20 slot categories
    // v0.26: six funding rounds (one every 5 floors) instead of five. Old round numbers map onto the new ladder so
    // nobody loses floors they had opened: old Series B (floors to 18) becomes Series D (floors to 25), old
    // Series C becomes the fifth round, old IPO stays IPO. Levels above the new caps are clamped.
    if (!S.rounds6) {
      S.rounds6 = true;
      const MAP = [0, 1, 2, 4, 5, 6];
      for (const id in S.labs) {
        const L = S.labs[id];
        if (id === "raid") continue;
        L.round = MAP[Math.min(5, L.round || 0)];
        L.floors.forEach((f) => { f.lvl = Math.min(f.lvl, B.FLOOR_MAX); });
        L.freight.lvl = Math.min(L.freight.lvl, B.HUB_MAX); L.commercial.lvl = Math.min(L.commercial.lvl, B.HUB_MAX);
      }
    }
    if (S.supers && SVT.superTidy) SVT.superTidy(); // v0.53.4: drop stale super manager seats from older saves
    return applyOffline();
  };

  // Debug and test hooks (used by the browser test).
  SVT.debug = {
    addCash: (x) => { SVT.lab().cash += x; emit("change"); },
    setState: (d) => { S = d; emit("switch"); },
  };

  // SVT.step() advances the game by the real time since the last step. The UI calls it every animation frame;
  // a slow timer keeps it going when frames stop (hidden tab).
  let last = 0;
  SVT.step = () => {
    const t = performance.now();
    if (!last) last = t;
    const dt = Math.min(B.OFFLINE_CAP, (t - last) / 1000);
    if (dt <= 0) return;
    last = t;
    SVT.tick(dt);
  };
  // v0.57: Battery Saver (⚙ Settings) runs the screen at 15 fps and turns off animations, glows and screen effects.
  SVT.saverOn = () => !!S.saver;
  SVT.setSaver = (on) => { S.saver = !!on; document.documentElement.classList.toggle("saver", !!on); save(); emit("change"); };
  SVT.start = () => {
    last = performance.now();
    document.documentElement.classList.toggle("saver", !!S.saver);
    // v0.57: nothing runs while the app is in the background. On the way back, the time away is replayed from the
    // wall clock (performance.now() can stand still while iOS has the app suspended), capped like offline earnings.
    let hiddenAt = 0;
    setInterval(() => { if (!document.hidden && performance.now() - last > 400) SVT.step(); }, 1000);
    setInterval(() => { if (!document.hidden) save(); }, 10000);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { SVT.step(); hiddenAt = Date.now(); save(); return; }
      const away = hiddenAt ? Math.min(B.OFFLINE_CAP, (Date.now() - hiddenAt) / 1000) : 0;
      hiddenAt = 0;
      last = performance.now();
      if (away > 0) { try { SVT.tick(away); } catch (e) { SVT.reportError(e, "step"); } emit("change"); }
    });
    window.addEventListener("pagehide", save);
  };
})();
