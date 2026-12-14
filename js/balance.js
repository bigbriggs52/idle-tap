// Balance model. Every tuning number lives here; see the GDD (v0.2) for the reasoning.
window.SVT = window.SVT || {};

(function () {
  const FLOOR_MILESTONES = { 10: 2, 25: 2, 50: 2, 100: 3, 150: 2, 200: 3, 300: 2, 400: 2, 500: 3, 600: 2, 800: 3 };
  const HUB_MILESTONES = { 10: 1.5, 25: 1.5, 50: 2, 100: 2, 150: 1.5, 200: 2, 300: 2, 400: 2, 500: 2, 600: 2, 800: 2 };
  for (let l = 1000; l <= 2400; l += 200) HUB_MILESTONES[l] = 2;

  // Product of every unlock reached: a big milestone where defined, otherwise the small 5-level step.
  function stepMultiplier(milestones, step) {
    const cache = [1];
    return function (L) {
      if (L < 0) return 1;
      for (let l = cache.length; l <= L; l++) {
        cache[l] = cache[l - 1] * (l % 5 === 0 ? (milestones[l] || step) : 1);
      }
      return cache[L];
    };
  }

  const B = {
    VERSION: "0.60.0",
    // Release time in UTC, set with each release. Shown after the version in the player's local time.
    BUILT: "2026-12-14T21:21Z",
    FLOORS: 30,
    // v0.26: lower caps, because the IPO needs every floor, the lift and the warehouse at max level. The hubs cap at
    // Lv 400: that is the income every lab ends with, so the deep floors must stay affordable against it, and
    // tests/lab-probe.mjs showed Lv 300 cannot carry floor 30 in the later labs while Lv 600 can never be reached (hub
    // prices outgrow hub capacity). v0.28: floors cap at Lv 100 (was 10); to keep 100 levels of 30 floors payable
    // against Lv 400 hubs, a floor level costs 5% more than the last (was 12%) and each deeper floor 6x the one above.
    FLOOR_MAX: 100,
    HUB_MAX: 400,
    FLOOR_GROWTH: 1.05,
    HUB_GROWTH: 1.14,
    FLOOR_STEP: 1.10, // small unlock every 5 levels on floors
    HUB_STEP: 1.02,   // small unlock every 5 levels on hubs
    FLOOR_MILESTONES,
    HUB_MILESTONES,
    FLOOR_CYCLE: 3, // seconds per build cycle; a tap runs one, a manager keeps them going
    WH_TRIP: 4,     // seconds per warehouse trip: cart to the warehouse and back
    WH_HEAVY: 10,   // v0.46.4: the cart takes up to this many loads at once (v0.46.5: at normal speed)
    OFFLINE_CAP: 2 * 3600,
    START_CASH: 10,

    floorValue: (n) => 0.5 * Math.pow(6, n - 1),
    unlockCost: (n) => (n === 1 ? 0 : 60 * Math.pow(10, n - 2)),
    floorBase: (n) => (n === 1 ? 4 : 0.12 * B.unlockCost(n)),
    freightBase: 10,
    commercialBase: 12,

    // Floors that need a funding round before they can be unlocked (prestige walls). v0.26: a round every 5 floors.
    WALLS: { 6: 0, 11: 1, 16: 2, 21: 3, 26: 4 },
    // The last round (IPO) also needs every floor, the lift and the warehouse at max level (SVT.canRaise).
    // v0.56 (user: "Research how idle miner tycoon does their progressions"): a round sets the lab's income multiplier
    // to Idle Miner's prestige ladder for a mine (x4, x20, x30, x45, x60, x145 for prestige 1 to 6, per the Idle Miner
    // wiki), so the first round is the big jump and later ones add less. Was x2, x4, x8, x24, x72, x288. `mult` is the
    // step from the round before, `total` the lab's multiplier after it.
    ROUNDS: [
      // v0.59.0 (user: "progression is uneven"): with Idle Miner's x4/x20/x30/x45/x60 ladder the rounds took 12, 12,
      // 10, 13, 18 and 68 minutes in Garage HQ, and in later labs Seed took 3x as long as Series D. The ladder below
      // (x3, x7.5, x16, x40, x150) is fitted with tests/pace.mjs so every round takes about the same time in every lab
      // and the IPO (every floor and hub maxed) about twice that. The IPO's x600 only shows on the ladder.
      { name: "Seed", total: 3, needFloor: 5 },
      { name: "Series A", total: 7.5, needFloor: 10 },
      { name: "Series B", total: 16, needFloor: 15 },
      { name: "Series C", total: 40, needFloor: 20 },
      { name: "Series D", total: 150, needFloor: 25 },
      { name: "IPO", total: 600, needFloor: 30, maxed: true },
    ],

    // v0.30: five tiers. Since v0.42 every tier runs the same Speed ability; the tier sets its strength, active time
    // and cooldown (ABILITY_STATS). The v0.30 Storage/Price abilities and Epic/Legendary specials were removed.
    RANKS: [
      // Rarest first. Every hire rolls independently against these odds.
      // v0.44 (user: "harder to get legendary and each one slightly better, Common at 40%").
      { id: "legendary", name: "Legendary", odds: 0.005 },
      { id: "epic", name: "Epic", odds: 0.045 },
      { id: "rare", name: "Rare", odds: 0.15 },
      { id: "uncommon", name: "Uncommon", odds: 0.40 },
      { id: "common", name: "Common", odds: 0.40 },
    ],
    // Regular abilities by tier: mult (speed or load), off (price cut), active seconds, cooldown seconds after the run.
    // v0.42 (user: "all managers only speed, with different rarities in the speed type: faster at running, loading,
    // etc., and the rarity is also the time length; no more money or the other one"): Storage and Price abilities and
    // the named Epic/Legendary specials are gone. Every manager is a Speed manager: while its ability runs, its node
    // works faster (floors build, the lift travels and loads, carts load and ship). Rarity sets how much faster and for
    // how long. Cooldowns: 1/3/5 min for Common to Rare (v0.39), Epic and Legendary keep 15 and 30 min.
    // v0.44 (user: "each one slightly better"): even steps of +0.5x speed per rarity, and longer runs, so every tier is
    // a little better than the one below on average (about 1.33x, 1.38x, 1.57x, 1.71x, 1.86x over a full cycle).
    ABILITY_STATS: {
      common: { speed: { mult: 2, active: 30, cooldown: 60 } },
      uncommon: { speed: { mult: 2.5, active: 60, cooldown: 180 } },
      rare: { speed: { mult: 3, active: 120, cooldown: 300 } },
      epic: { speed: { mult: 3.5, active: 360, cooldown: 900 } },
      legendary: { speed: { mult: 4, active: 720, cooldown: 1800 } },
    },
    // Assembly Line Rush (mini game): a sorting run. The score picks a timed income boost for every lab and the Turbo
    // Mine. One run per cooldown; a new boost replaces the old one only if it is bigger.
    // v0.59.0 (user: "if you misselect or miss something, I don't want it to be 3 strikes you're out, it should be until
    // the end ... sometimes the bugs and stuff don't add up to above the necessary number ... make it shorter"): no
    // lives (a wrong bin or a dropped part just scores nothing and ends the streak), 30 s instead of 45, and exactly
    // PARTS parts come down every run, so the top tier (90% of them) can always be reached.
    RUSH: {
      SECONDS: 30,
      PARTS: 50,
      COOLDOWN: 15 * 60,
      // v0.47 (user: "I want the rush and bug bonuses to last for like 24 hours"): every tier lasts 24 hours (was 10
      // to 30 min). A better run within those 24 hours still upgrades the boost; the same tier refreshes the clock.
      TIERS: [
        { score: 20, mult: 2, minutes: 1440 },
        { score: 30, mult: 3, minutes: 1440 },
        { score: 38, mult: 4, minutes: 1440 },
        { score: 45, mult: 5, minutes: 1440 },
      ],
    },
    // Bug Hunt (second mini game, v0.37): whack-a-mole on a 3x3 server rack. Its boost is a separate timed multiplier
    // that stacks with the Rush boost (both multiply the cash at the warehouse). v0.59.0: no lives (a gem tap or an
    // escaped bug just scores nothing), 20 s instead of 30, and exactly BUGS bugs (plus GEMS decoys) pop every run, so
    // the top tier (about 90% of the bugs) can always be reached.
    BUGS: {
      SECONDS: 20,
      BUGS: 36,
      GEMS: 8,
      COOLDOWN: 15 * 60,
      TIERS: [ // v0.47: 24 hours each, like Rush
        { score: 14, mult: 1.5, minutes: 1440 },
        { score: 22, mult: 2, minutes: 1440 },
        { score: 28, mult: 2.5, minutes: 1440 },
        { score: 32, mult: 3, minutes: 1440 },
      ],
    },
    // Tech Vault (collectible roll): a new player starts with START_COINS wild coins (good at any open lab), and
    // beating a lab (IPO), first time or replay, pays COIN_PER_BEAT coins stamped with that lab. Coins roll one of
    // the lab's 30 products with a rarity, color, finish, size and mods. More coins in one roll lift the whole odds
    // table: ODDS[stake] lists Common..Mythic shares. PITY counts coins spent since the last Legendary or better:
    // from SOFT each extra coin adds SOFT_STEP to the Legendary share, HARD guarantees it.
    VAULT: {
      START_COINS: 50,
      OPEN_COINS: 50, // wild coins each time a new lab opens on the map
      COIN_PER_BEAT: 10,
      ROUND_COINS: 5, // wild coins every time a lab raises a funding round or its IPO (v0.26)
      RARITIES: [
        { id: "common", name: "Common", mods: 0 },
        { id: "uncommon", name: "Uncommon", mods: 1 },
        { id: "rare", name: "Rare", mods: 1 },
        { id: "epic", name: "Epic", mods: 2 },
        { id: "legendary", name: "Legendary", mods: 3 },
        { id: "mythic", name: "Mythic", mods: 3 },
        // v0.46 (user: "add in another 10 rarities after mythic with merging allowed"): merge-only, never rolled.
        // Three of one rarity merge into one of the next. v0.52.3 (user: "Get rid of every rarity above ascended. Too
        // many"): the five above Ascended (Transcendent..Singularity) are gone; saved ones became Ascended.
        { id: "divine", name: "Divine", mods: 3 },
        { id: "celestial", name: "Celestial", mods: 3 },
        { id: "cosmic", name: "Cosmic", mods: 3 },
        { id: "eternal", name: "Eternal", mods: 3 },
        { id: "ascended", name: "Ascended", mods: 3 },
      ],
      ROLLED: 6, // rarities a roll can give (Common..Mythic); the rest come only from merging
      STAKES: [1, 3, 5, 10],
      ODDS: {
        1: [0.50, 0.28, 0.14, 0.06, 0.018, 0.002],
        3: [0.30, 0.32, 0.22, 0.11, 0.042, 0.008],
        5: [0.12, 0.30, 0.30, 0.19, 0.075, 0.015],
        10: [0, 0.15, 0.35, 0.32, 0.15, 0.03],
      },
      PITY: { SOFT: 50, SOFT_STEP: 0.012, HARD: 75 },
      FIRST_ROLL_MIN: 2, // index into RARITIES: the first roll ever is at least Rare
      // Some items boost lab income while Chip wears them. BONUS[rarity index] = { chance the item has one, its
      // multiplier }. Worn bonuses add up (x1.2 and x1.5 make x1.7). v0.45 (user: "shouldn't this be more than 3x" with
      // 9 of 9 slots at x1.5): no cap any more, so 9 Mythic items make x5.5. Counts in the Turbo Mine too.
      BONUS: [{ chance: 0.2, mult: 1.05 }, { chance: 0.35, mult: 1.1 }, { chance: 0.5, mult: 1.15 }, { chance: 0.7, mult: 1.25 }, { chance: 1, mult: 1.35 }, { chance: 1, mult: 1.5 },
        // the merge-only rarities: +0.25 each, Divine x1.75 up to Ascended x2.75
        { chance: 1, mult: 1.75 }, { chance: 1, mult: 2 }, { chance: 1, mult: 2.25 }, { chance: 1, mult: 2.5 }, { chance: 1, mult: 2.75 }],
      MAX_BONUS: Infinity,
      // v0.48 (user: "a permanent upgrade to bind the item with chip and then do it again. With no max to the amount of
      // upgrades he can have. Only the highest rarity can bind to chip"): a Singularity item can be bound to Chip. It is
      // used up, and Chip keeps its +3 (what a worn x4 Singularity adds) for good, freeing the slot. No limit.
      // v0.52.3: Ascended is the top now, so a bind adds +1.75 (what a worn x2.75 Ascended adds). Singularity binds made
      // before keep their +3 (BIND_OLD, counted in vault.boundOld).
      BIND_ADD: 1.75,
      BIND_OLD: 3,
      // v0.50 (user: "Allow selling of rarity tokens to a vendor ... 500 coins for divine 100 for legendary and figure
      // out the math for everything else"): the vendor buys any item for wild coins. Divine (three Mythics merged) pays
      // more than the three Mythics would, and each merge tier above it pays about 3.2x the one below, so merging up
      // before selling always pays. v0.50.1 (user picked "Lower rollable prices"): the six rarities a roll can give
      // sell for less than any stake pays on average (stake 1 gets back ~0.75 coins, stake 10 ~5.4), so rolling and
      // selling can't make coins.
      // v0.50.2 (user picked "Divine 100, then x3 per tier"): rolling cheap items and merging them up to Divine cost
      // about 120-230 coins a Divine, so 500 made free coins. Now three of a tier sell for exactly one of the next.
      SELL: [0, 0, 1, 4, 15, 50, 100, 300, 900, 2700, 8100],
    },
    // Regular abilities (Common to Rare): "speed" runs the node faster (shorter cycles, a quicker lift and cart),
    // "storage" makes every cycle, lift trip and cart load carry more, "discount" cuts that node's upgrade prices.
    // Super managers (Epic, Legendary) each have one named special with its own active and a passive that is always
    // on while they are assigned. Timers are absolute times in the save, so they survive a reload.
    ABILITIES: {
      floor: [{ id: "crunch", name: "Crunch Time", kind: "speed" }],
      freight: [{ id: "express", name: "Express Lift", kind: "speed" }],
      commercial: [{ id: "blitz", name: "Launch Blitz", kind: "speed" }],
    },
    ABILITY_KINDS: { speed: { icon: "⚡", name: "Speed" } },
    ROLE_NAMES: { floor: "Floor Lead", freight: "Logistics Lead", commercial: "Commercial Director" },
  };

  B.ROUNDS.forEach((r, i) => { r.mult = r.total / (i ? B.ROUNDS[i - 1].total : 1); });
  B.floorMult = stepMultiplier(FLOOR_MILESTONES, B.FLOOR_STEP);
  B.hubMult = stepMultiplier(HUB_MILESTONES, B.HUB_STEP);

  B.floorOutput = (n, L) => (L > 0 ? B.floorValue(n) * L * B.floorMult(L) : 0);
  // v0.49 (user: "Lift doesn't ever get strong enough to go below level 23"): each floor is worth 6x the one above,
  // but the hubs grew far slower, so at Lv 400 the lift could carry floors 1-23 and nothing deeper (floor 30 at
  // Lv 100 out-built it 700,000x). From Lv 300 the hubs gain an extra x1.5M spread over the last 100 levels (x1.15 a
  // level), so a maxed lift and warehouse carry all 30 floors at Lv 100 with room to spare, and the early and middle
  // game is unchanged.
  // v0.53.7: sized so a Lv 400 lift and warehouse carry all 30 maxed floors with ~30% to spare (the warehouse needs
  // less: its cart is cheaper to move than a 30-floor lift trip). Was 1.5M for both, 2-7x more than needed, so the
  // last levels before the IPO bought capacity nothing used.
  B.HUB_BOOST = { freight: 9e5, commercial: 3e5 };
  // v0.53.7 (user: "I want them to be in line the whole time"): the boost no longer arrives all at once from Lv 300
  // (x1.15 a level on top, which made the hubs race ahead of the floors there). It grows smoothly from Lv 1 to 400
  // (B^((L-1)/399)^2: x1.2 by Lv 50, x28 by Lv 200, x1.5M at 400), and hub prices carry the same factor, so a dollar
  // buys the same lift or warehouse capacity, relative to the floors, at every stage of a lab.
  // Turbo Mine levels pass their own scaling (TURBO.stage(l).hubK, from Viking Raid v0.53.7): a steady factor a level that brings the
  // stage's max-level lift and warehouse to just what all its maxed shafts dig, so they stay in step with the shafts.
  B.hubBoost = (L, raid, kind) => {
    const x = Math.max(0, L - 1);
    if (raid) return raid[kind || "freight"] ? Math.pow(raid[kind || "freight"], x / Math.max(1, raid.max - 1)) : 1;
    return Math.pow(B.HUB_BOOST[kind || "freight"], Math.pow(x / (B.HUB_MAX - 1), 2));
  };
  B.freightLoad = (L, raid) => 8 * Math.pow(1.11, L - 1) * B.hubMult(L) * B.hubBoost(L, raid, "freight");
  B.freightSpeed = (L) => 1 + 0.02 * (L - 1);
  // The car stops briefly at each floor and pours money in at the loading speed: a full car fills in liftFillTime.
  B.LIFT_STOP = 0.15;
  B.LIFT_UNLOAD = 1;
  B.liftFillTime = (L) => 1.5 / B.freightSpeed(L);
  B.freightTrip = (L, depth) => (2 * depth) / B.freightSpeed(L) + B.LIFT_STOP * depth + B.liftFillTime(L) + B.LIFT_UNLOAD;
  B.freightCap = (L, depth, raid) => B.freightLoad(L, raid) / B.freightTrip(L, depth);
  B.commercialCap = (L, raid) => 2 * Math.pow(1.11, L - 1) * B.hubMult(L) * B.hubBoost(L, raid, "commercial");

  // Cost of one level from L to L+1.
  B.levelCost = (kind, n, L, growth) => {
    if (kind === "floor") return B.floorBase(n) * Math.pow(growth || B.FLOOR_GROWTH, L - 1);
    const base = kind === "freight" ? B.freightBase : B.commercialBase;
    return base * Math.pow(growth || B.HUB_GROWTH, L - 1) * B.hubPriceBoost(kind, L, growth);
  };
  // v0.53.5 (user: "Fix the inconsistency from floor 22 on it is way to easily upgradable after that"): from Lv 300
  // the lab hubs gain HUB_BOOST over the last 100 levels (x1.15 a level) but their prices kept the usual x1.14, so a
  // hub level suddenly bought ~1.28x capacity for 1.14x the price. Hubs pass Lv 300 around floor 19-22, and from there
  // the hubs stopped holding anything back: floors 19-30 opened and maxed in minutes when each earlier floor took
  // 10-20. Hub prices now rise by the same boost, so capacity per dollar keeps its earlier curve all the way to Lv 400
  // and the late floors keep the pace of the early ones. v0.53.7: the boost is now smooth from Lv 1 (see B.hubBoost),
  // and prices follow it at every level. Turbo Mine hubs (own growth) price without it.
  B.hubPriceBoost = (kind, L, growth) => (kind === "floor" || (growth && growth !== B.HUB_GROWTH) ? 1 : B.hubBoost(L, false, kind));
  B.growth = (kind) => (kind === "floor" ? B.FLOOR_GROWTH : B.HUB_GROWTH);
  B.maxLevel = (kind) => (kind === "floor" ? B.FLOOR_MAX : B.HUB_MAX);

  // Geometric-series bulk buy. Returns { count, cost } for buying up to `want` levels. Infinity = the most levels the
  // cash affords, rounded down so the new level is a multiple of 50 (Lv 56 with cash for 140 goes to 100); when no
  // multiple of 50 is affordable (or the cap gets in the way) it buys everything affordable.
  B.ROUND_TO = 50;
  // P[L] = sum of HUB_GROWTH^(l-1) x hubBoost(l) for l < L (levels 1..HUB_MAX), built once.
  const hubP = {};
  const hubPrefix = (kind) => {
    if (hubP[kind]) return hubP[kind];
    const P = (hubP[kind] = [0, 0]);
    for (let l = 1; l <= B.HUB_MAX; l++) P[l + 1] = P[l] + Math.pow(B.HUB_GROWTH, l - 1) * B.hubBoost(l, false, kind);
    return P;
  };
  B.bulk = (kind, n, L, want, cash, discount, scale, max, growth) => {
    const r = growth || B.growth(kind);
    const first = B.levelCost(kind, n, L, growth) * (1 - discount) * (scale || 1);
    const cap = (max || B.maxLevel(kind)) - L;
    if (cap <= 0) return { count: 0, cost: 0 };
    // Boosted lab hubs (v0.53.7): prices follow r^L x hubBoost(L), summed from a prefix table; everything else is one
    // geometric run.
    const boosted = B.hubPriceBoost(kind, 2, growth) > 1 && L + cap <= B.HUB_MAX;
    let costOf, most;
    if (boosted) {
      const P = hubPrefix(kind), unit = first / (P[L + 1] - P[L]);
      costOf = (m) => unit * (P[L + m] - P[L]);
      most = (c) => { let lo = 0, hi = cap; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (costOf(mid) <= c * (1 + 1e-12)) lo = mid; else hi = mid - 1; } return lo; };
    } else {
      costOf = (m) => (m > 0 ? (first * (Math.pow(r, m) - 1)) / (r - 1) : 0);
      most = (c) => Math.max(0, Math.floor(Math.log(1 + (c * (r - 1)) / first) / Math.log(r)));
    }
    let k;
    if (want === Infinity) {
      k = most(cash);
      k = Math.max(1, Math.min(k, cap));
      const round = k - ((L + k) % B.ROUND_TO);
      if (round >= 1 && k < cap) k = round;
    } else {
      k = Math.min(want, cap);
    }
    const cost = costOf(k);
    return { count: k, cost };
  };

  // Manager hire cost. v0.42 (user: "in all the mines the managers should always be the same price and increase the
  // same, first 250, then up at an increasing rate without making it too hard or easy"): every role, every lab and
  // every Viking mine prices hires the same way, $250 for the first and 30% more for each one after (k = managers of
  // that role hired in this mine; a lab's count restarts with each funding round). Was 40/200/250 x 2.5^k times the
  // lab's price scale, and Viking hires followed the shaft prices.
  // v0.42.1 (user: "I'm getting too many managers too quickly, make the curve harder"): each hire costs 80% more
  // than the one before (was 30%): the 5th is about $2.6k, the 10th $50k, the 20th $9M.
  // v0.52.2 (user: "Make the manager slightly more expensive to buy ... Start cost should be 500"): $500 first.
  B.HIRE = { first: 500, grow: 1.8 };
  B.hireCost = (role, k) => B.HIRE.first * Math.pow(B.HIRE.grow, k || 0);

  // Per-lab price scaling (see SVT.costScale). v0.56 set lab N's prices to 1.07^(N-1) (Idle Miner's fixed step per
  // mine). v0.59.0 (user: "it still feels like the progression is uneven as I go through, rerun the calculations"): a
  // fixed % step compounds: lab 30 took 15 h, lab 50 57 h, lab 90 35 days and lab 130 over a year, so every map felt
  // far steeper than the one before. Now every mine takes the same extra time as the one before it:
  //   IPO time of lab N = LAB_BASE_H + LAB_STEP_H x (N-1) for an efficient player (tests/pace.mjs)
  // so Garage HQ 2.1 h, lab 10 4.4 h, lab 30 9.4 h, lab 60 16.9 h, lab 90 24.4 h, lab 130 34.4 h. IPO time is
  // close to SCALE_FIX + SCALE_H x the price scale, so the scale is (time - SCALE_FIX) / SCALE_H.
  B.LAB_BASE_H = 2.1;
  B.LAB_STEP_H = 0.25;
  B.SCALE_H = 1.38;
  B.SCALE_FIX = 0.4; // hours a lab takes whatever its prices (trips, travel, the first floors)
  B.labHours = (i) => B.LAB_BASE_H + B.LAB_STEP_H * i; // i = 0 for the first lab
  B.LAB_DIFF = {};
  SVT.LABS.forEach((l, i) => { B.LAB_DIFF[l.id] = { scale: (B.labHours(i) - B.SCALE_FIX) / B.SCALE_H, grow: 0.6 }; });

  B.tierOf = (n) => SVT.TIERS.findIndex((t) => n >= t.from && n <= t.to);

  SVT.B = B;
})();
