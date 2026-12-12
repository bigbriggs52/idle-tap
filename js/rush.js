// Assembly Line Rush: the mini game in the old "Coming soon" spot. Parts ride down a conveyor; swipe each one into
// its bin (left, down or right) before it falls off the end. v0.59.0: no lives; a wrong bin or a dropped part scores
// nothing and ends the streak, and the run always lasts to the end. Exactly B.RUSH.PARTS parts come down, closer
// together as the run goes on. The score picks a timed income boost for every lab (see B.RUSH and SVT.finishRush).
window.SVT = window.SVT || {};

(function () {
  const B = SVT.B;
  const PARTS = [
    { id: "battery", icon: "🔋", name: "Batteries", dir: "left" },
    { id: "chip", icon: "💾", name: "Chips", dir: "down" },
    { id: "gear", icon: "⚙️", name: "Gears", dir: "right" },
  ];
  const KEYS = { ArrowLeft: "left", ArrowDown: "down", ArrowRight: "right", a: "left", s: "down", d: "right" };
  // Belt pace (v0.59.0): the PARTS parts are spread over the run, about 0.85 s apart at the start and 0.45 s at the
  // end (spawnAt); a part takes 2.2 s to ride the belt at the start, down to 1.2 s. The last part leaves the belt
  // before time runs out, so every part can be sorted.
  const RIDE0 = 2.2, RIDE1 = 1.2;
  const rideTime = (t) => RIDE0 - (RIDE0 - RIDE1) * Math.min(1, t / B.RUSH.SECONDS);
  SVT.rushSpawnAt = (i) => { const n = B.RUSH.PARTS, end = B.RUSH.SECONDS - RIDE1 - 0.3; return 0.4 + (end - 0.4) * Math.pow(i / (n - 1), 0.75); };

  let box = null, game = null;
  const ui = () => SVT.ui;
  // m:ss, or h:mm:ss from an hour up (v0.47: boosts last 24 hours)
  const clock = (s) => { s = Math.ceil(s); const hr = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0"); return hr ? hr + ":" + String(m).padStart(2, "0") + ":" + sec : m + ":" + sec; };
  // "10 min", "2 h", "24 h"
  const dur = (min) => (min >= 60 ? +(min / 60).toFixed(1) + " h" : min + " min");
  SVT.boostDur = dur;
  // compact label for the bottom bar and bubbles: hours left ("23h") from an hour up, else m:ss
  SVT.boostShort = (s) => (s >= 3600 ? Math.floor(s / 3600) + "h" : clock(s));

  function close() {
    if (game) game.stop();
    game = null;
    if (box) box.remove();
    box = null;
    document.removeEventListener("keydown", onKey);
  }
  function onKey(e) {
    if (e.key === "Escape") { close(); return; }
    if (game && KEYS[e.key]) { e.preventDefault(); game.swipe(KEYS[e.key]); }
  }

  function shell(...kids) {
    const { h } = ui();
    if (box) box.remove();
    box = h("div", { class: "rush", id: "rush", role: "dialog", "aria-label": "Assembly Line Rush" },
      h("div", { class: "rush-head" },
        h("span", { class: "rush-logo", "aria-hidden": "true", text: "🏭" }),
        h("h2", { text: "Assembly Line Rush" }),
        h("button", { class: "x-btn", "aria-label": "Close", onclick: close, text: "✕" })),
      ...kids);
    document.body.append(box);
    document.addEventListener("keydown", onKey);
  }

  function rewardTable(hit) {
    const { h } = ui();
    return h("div", { class: "rush-tiers" }, B.RUSH.TIERS.map((x) =>
      h("div", { class: "rush-tier" + (hit && hit.mult === x.mult ? " hit" : "") },
        h("b", { text: "×" + x.mult }), h("span", { text: x.score + "+ parts" }), h("small", { text: dur(x.minutes) }))));
  }

  // Start screen: rules, rewards, the current boost and the cooldown.
  function openRush() {
    const { h } = ui();
    close();
    const R = SVT.state().rush;
    const status = h("p", { class: "rush-status" });
    const play = h("button", { class: "btn fund-cta big rush-play", onclick: () => { if (!SVT.rushWait()) startRun(); } });
    shell(h("div", { class: "rush-body" },
      h("p", { class: "rush-lede", text: "Parts ride down the belt. Swipe each one into its bin before it drops off the end. " + B.RUSH.PARTS + " parts come down in " + B.RUSH.SECONDS + " seconds, faster and faster. A wrong bin or a dropped part just scores nothing: the run always goes to the end." }),
      h("div", { class: "rush-bins legend" }, PARTS.map((p) => h("div", { class: "rush-bin b-" + p.dir },
        h("span", { class: "bin-ic", text: p.icon }), h("small", { text: (p.dir === "left" ? "⬅ " : p.dir === "down" ? "⬇ " : "➡ ") + p.name })))),
      h("p", { class: "muted small", text: "Sort enough parts in " + B.RUSH.SECONDS + " seconds to boost the income of every lab and the Turbo Mine. One run every " + B.RUSH.COOLDOWN / 60 + " minutes." }),
      rewardTable(),
      R.best ? h("p", { class: "muted small", text: "Your best: " + R.best + " parts" }) : null,
      status),
      h("div", { class: "rush-foot" }, play));
    const tick = () => {
      if (!box || game) return;
      const wait = SVT.rushWait(), left = SVT.rushLeft();
      status.textContent = left > 0 ? "⚡ ×" + R.mult + " boost active: " + clock(left) + " left" : "";
      play.textContent = wait > 0 ? "Next run in " + clock(wait) : "Start the line!";
      play.disabled = wait > 0;
      setTimeout(tick, 250);
    };
    tick();
  }

  // One run.
  function startRun() {
    const { h } = ui();
    const belt = h("div", { class: "rush-belt" }, h("div", { class: "rush-rail" }));
    const score = h("b", { class: "rush-score", text: "0" });
    const lives = h("span", { class: "rush-lives rush-goal" });
    const timeFill = h("i", { class: "rush-time-fill" });
    const combo = h("span", { class: "rush-combo" });
    const bins = {};
    // v0.36.1: a bin sorts the moment the finger lands (pointerdown), not on the click the browser fires after
    // the finger lifts, which iPhones drop when a quick tap moves a little. data-hold keeps the tap helper off;
    // keyboard and screen-reader clicks (detail 0) still work.
    const binRow = h("div", { class: "rush-bins" }, PARTS.map((p) => (bins[p.dir] = h("button", { class: "rush-bin b-" + p.dir, "aria-label": p.name + " bin", "data-hold": "1",
      onpointerdown: (e) => { if (e.isPrimary && e.button <= 0) { e.preventDefault(); g.swipe(p.dir); } },
      onclick: (e) => { if (e.detail === 0) g.swipe(p.dir); } },
      h("span", { class: "bin-ic", text: p.icon }), h("small", { text: p.name })))));
    const stage = h("div", { class: "rush-stage" }, belt, binRow);
    shell(h("div", { class: "rush-hud" }, h("div", { class: "rush-time" }, timeFill), h("div", { class: "rush-stats" }, lives, combo, score)), stage);

    const g = (game = { parts: [], t: 0, spawned: 0, score: 0, missed: 0, streak: 0, over: false, raf: 0 });
    let last = performance.now(), x0 = null, y0 = 0;
    // v0.46.2: the belt height is measured once (and on resize), not every frame; reading layout each frame after the
    // part moves forced a full relayout per frame, which stuttered on phones.
    let beltH = 0;
    const H = () => beltH || (beltH = belt.clientHeight || 400);
    const onResize = () => { beltH = 0; };
    window.addEventListener("resize", onResize);
    // Instead of lives: the next boost to aim for, and how many parts are still to come.
    const drawLives = () => { const nx = B.RUSH.TIERS.find((x) => x.score > g.score); lives.textContent = (nx ? "×" + nx.mult + " at " + nx.score : "×" + B.RUSH.TIERS[B.RUSH.TIERS.length - 1].mult + " won!") + " · " + (B.RUSH.PARTS - g.spawned + g.parts.length) + " left"; };
    drawLives();

    const spawn = () => {
      const p = PARTS[Math.floor(Math.random() * PARTS.length)];
      const el = h("div", { class: "rush-part p-" + p.id, "data-dir": p.dir, text: p.icon });
      belt.append(el);
      g.parts.push({ p, el, y: -60, v: (H() + 60) / rideTime(g.t) });
    };
    const flash = (dir, ok) => {
      const b = bins[dir];
      if (!b) return;
      b.classList.remove("ok", "bad"); void b.offsetWidth; b.classList.add(ok ? "ok" : "bad");
    };
    const lose = () => {
      g.missed++; g.streak = 0; combo.textContent = ""; drawLives();
      stage.classList.remove("hurt"); void stage.offsetWidth; stage.classList.add("hurt");
      if (navigator.vibrate) navigator.vibrate(40);
    };
    // Sort the part nearest the bins.
    g.swipe = (dir) => {
      if (g.over) return;
      const part = g.parts.filter((x) => !x.done).sort((a, b) => b.y - a.y)[0];
      if (!part) return;
      part.done = true;
      const ok = part.p.dir === dir;
      part.el.classList.add(ok ? "fly-" + dir : "wrong");
      setTimeout(() => part.el.remove(), 380);
      g.parts = g.parts.filter((x) => x !== part);
      flash(dir, ok);
      if (ok) {
        g.score++; g.streak++;
        score.textContent = String(g.score);
        score.classList.remove("pop"); void score.offsetWidth; score.classList.add("pop");
        combo.textContent = g.streak >= 5 ? "🔥 " + g.streak : "";
        drawLives();
      } else lose();
    };
    g.stop = () => { g.over = true; cancelAnimationFrame(g.raf); window.removeEventListener("resize", onResize); };
    g.end = end;
    function end() {
      if (g.over && g.ended) return;
      g.stop(); g.ended = true;
      const res = SVT.finishRush(g.score);
      setTimeout(() => results(g.score, res), 450);
    }
    function frame(now) {
      if (g.over) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      g.t += dt;
      while (g.spawned < B.RUSH.PARTS && g.t >= SVT.rushSpawnAt(g.spawned)) { spawn(); g.spawned++; drawLives(); }
      const bottom = H() - 30;
      for (const x of g.parts.slice()) {
        x.y += x.v * dt;
        x.el.style.transform = "translate3d(-50%," + x.y.toFixed(1) + "px,0)";
        if (x.y > bottom) {
          x.done = true;
          x.el.classList.add("drop");
          setTimeout(() => x.el.remove(), 380);
          g.parts = g.parts.filter((y) => y !== x);
          lose();
        }
      }
      const nearest = g.parts.reduce((a, b) => (!a || b.y > a.y ? b : a), null);
      if (nearest !== g.nearest) { if (g.nearest) g.nearest.el.classList.remove("next"); if (nearest) nearest.el.classList.add("next"); g.nearest = nearest; }
      timeFill.style.transform = "scaleX(" + Math.max(0, 1 - g.t / B.RUSH.SECONDS).toFixed(4) + ")";
      if (g.t >= B.RUSH.SECONDS || (g.spawned >= B.RUSH.PARTS && !g.parts.length)) { end(); return; }
      g.raf = requestAnimationFrame(frame);
    }
    // Swipes anywhere on the play area. A short tap does nothing (the bins are buttons for tapping).
    stage.addEventListener("pointerdown", (e) => { if (e.target.closest(".rush-bin")) { x0 = null; return; } x0 = e.clientX; y0 = e.clientY; });
    stage.addEventListener("pointerup", (e) => {
      if (x0 == null) return;
      const dx = e.clientX - x0, dy = e.clientY - y0;
      x0 = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 30) return;
      g.swipe(Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy > 0 ? "down" : null);
    });
    stage.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false }); // keep the page from scrolling
    g.raf = requestAnimationFrame(frame);
  }

  function results(n, res) {
    const { h } = ui();
    if (!box) return;
    const tier = res.tier;
    const next = B.RUSH.TIERS.find((x) => x.score > n);
    shell(h("div", { class: "rush-body rush-result" },
      h("div", { class: "rush-big", text: String(n) }),
      h("p", { class: "rush-sub", text: "of " + B.RUSH.PARTS + " parts sorted" }),
      tier
        ? h("p", { class: "rush-win", text: res.applied ? "⚡ ×" + tier.mult + " income in every lab for " + dur(tier.minutes) + "!" : "⚡ You earned ×" + tier.mult + ", but your current boost is bigger, so it stays." })
        : h("p", { class: "rush-miss", text: "No boost this time. Sort " + B.RUSH.TIERS[0].score + " parts for ×" + B.RUSH.TIERS[0].mult + "." }),
      tier && next ? h("p", { class: "muted small", text: next.score - n + " more for ×" + next.mult + "." }) : null,
      rewardTable(tier)),
      h("div", { class: "rush-foot" }, h("button", { class: "btn fund-cta big", onclick: close, text: "Back to the lab" })));
    if (tier && res.applied) SVT.ui.toast("⚡ ×" + tier.mult + " income boost for " + dur(tier.minutes) + "!", "big");
  }

  SVT.openRush = openRush;
  SVT.closeRush = close;
  SVT.rushGame = () => game;
  SVT.rushClock = clock;
})();
