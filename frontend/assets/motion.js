/* FS AI NetMonitor — visible smooth motion (2026-12-17, Fahad's order).
   Libraries: animejs 5.1.0 (entrances/stagger), motion 15.0.3 mini
   (nav indicator + view/tool transitions), ola 1.2.2 (gauge needle smoothing).
   Bundled in assets/motion-lib.js; this file is our own code.
   Measurement Truth: motion never invents or alters a measured value.
   Numbers are always set to the exact measured value instantly; only
   entrances, highlights, the nav indicator and the gauge ARC (needle)
   move. The gauge number is the latest measured sample, unsmoothed.
   prefers-reduced-motion: every animation below is skipped. */
(function(){
"use strict";
var lib = window.NMMotionLib || {};
var M = window.NMMotion = {};
M.reduced = function(){
  try{ return window.matchMedia("(prefers-reduced-motion: reduce)").matches; }
  catch(e){ return false; }
};
function ok(){ return !M.reduced() && lib.animeAnimate && lib.motionAnimate && lib.Ola; }
M.enabled = ok;

/* ---------- dashboard first-screen entrance (animejs stagger) ---------- */
var dashboardEntered = false;
M.enterDashboard = function(){
  if(!ok() || dashboardEntered) return;
  dashboardEntered = true;
  var sec = document.getElementById("view-dashboard");
  if(!sec) return;
  var items = sec.querySelectorAll(
    "#greetHead, .lede, .hero, .card.kpi, .card.recent");
  if(items.length){
    lib.animeAnimate(items, {
      opacity: [0, 1],
      translateY: [22, 0],
      scale: [0.97, 1],
      duration: 560,
      delay: lib.stagger(50),
      ease: "outCubic"
    });
  }
  /* brand mark gentle pop so the eye lands on the product name */
  var mark = document.querySelector(".brand .mark");
  if(mark) lib.animeAnimate(mark, { scale: [0.6, 1], rotate: [-8, 0], duration: 700, ease: "outBack" });
};

/* ---------- view switch transition (motion) ---------- */
M.enterView = function(sec){
  if(!ok() || !sec) return;
  if(sec.id === "view-dashboard" && !dashboardEntered){ M.enterDashboard(); return; }
  var kids = sec.children;
  if(!kids.length) return;
  lib.motionAnimate(sec, { opacity: [0, 1], transform: ["translateY(14px)", "translateY(0px)"] },
    { duration: 0.38, easing: [0.22, 1, 0.36, 1] });
};

/* ---------- sliding nav indicator (motion) ----------
   Bottom icon nav (all widths, design-pack MATCH): a pill that slides
   horizontally behind the active tab. No sidebar exists anymore. */
function makeIndicator(parent, cls){
  var el = document.createElement("div");
  el.className = cls; el.setAttribute("aria-hidden", "true");
  parent.appendChild(el);
  return el;
}
var sideInd = null, mnavInd = null, indReady = false;
M.moveNavIndicator = function(view, instant){
  var side = document.querySelector("aside.side nav");
  var mnav = document.querySelector(".mnav");
  if(side && !sideInd) sideInd = makeIndicator(side, "nav-indicator");
  if(mnav && !mnavInd) mnavInd = makeIndicator(mnav, "mnav-indicator");
  function place(container, ind, link, axis){
    if(!container || !ind) return;
    if(!link){ ind.style.opacity = "0"; return; } /* module/directory views have no bottom-nav tab */
    var cr = container.getBoundingClientRect(), lr = link.getBoundingClientRect();
    if(lr.width === 0) return; /* hidden (mobile sidebar / desktop bottom nav) */
    var x = lr.left - cr.left + container.scrollLeft;
    var y = lr.top - cr.top + container.scrollTop;
    var inset = container.classList.contains("mnav") ? 4 : 0;
    ind.style.width = (lr.width - inset * 2) + "px";
    ind.style.height = (lr.height - inset * 2) + "px";
    x += inset; y += inset;
    var to = "translate(" + x + "px," + y + "px)";
    if(instant || !ok() || !indReady){
      ind.style.transform = to; ind.style.opacity = "1";
    } else {
      lib.motionAnimate(ind, { transform: [ind.style.transform || to, to], opacity: [1, 1] },
        { duration: 0.45, easing: [0.34, 1.4, 0.4, 1] });
      ind.style.transform = to;
    }
  }
  place(side, sideInd, side && side.querySelector('[data-nav="' + view + '"]'));
  place(mnav, mnavInd, mnav && mnav.querySelector('[data-nav="' + view + '"]'));
  indReady = true;
};
window.addEventListener("resize", function(){
  var on = document.querySelector(".mnav a.on, .navlink.on");
  if(on) M.moveNavIndicator(on.getAttribute("data-nav"), true);
});

/* ---------- KPI / health change highlight (animejs) ----------
   The number itself is set instantly to the exact measured value by app.js;
   this only pops the card so the eye catches the new result. */
M.kpiChanged = function(el){
  if(!ok() || !el) return;
  var card = el.closest ? el.closest(".card") : null;
  lib.animeAnimate(el, { scale: [1.18, 1], duration: 480, ease: "outBack" });
  if(card) lib.animeAnimate(card, {
    boxShadow: ["0 0 0 3px rgba(28,95,214,.55)", "0 0 0 0 rgba(28,95,214,0)"],
    duration: 900, ease: "outCubic"
  });
};
M.healthChanged = function(pill){
  if(!ok() || !pill) return;
  lib.animeAnimate(pill, { scale: [1.12, 1], duration: 520, ease: "outBack" });
  var dot = pill.querySelector(".dot");
  if(dot) lib.animeAnimate(dot, { scale: [2.2, 1], duration: 650, ease: "outCubic" });
};

/* ---------- tool card open/close (motion) ---------- */
M.toolToggled = function(art, body, opening){
  if(!ok() || !art) return;
  var chev = art.querySelector(".chev");
  if(chev) lib.motionAnimate(chev,
    { transform: opening ? ["rotate(0deg)", "rotate(180deg)"] : ["rotate(180deg)", "rotate(0deg)"] },
    { duration: 0.32, easing: [0.22, 1, 0.36, 1] });
  if(opening && body){
    lib.motionAnimate(body, { opacity: [0, 1], transform: ["translateY(-8px)", "translateY(0px)"] },
      { duration: 0.34, easing: [0.22, 1, 0.36, 1] });
  }
};

/* ---------- gauge needle smoothing (ola) ----------
   The ARC eases toward the latest measured sample like a real needle
   (250 ms). The NUMBER is set by app.js to the exact measured sample
   immediately — never smoothed, never interpolated, never invented. */
M.gaugeSmoother = function(arcEl){
  if(!arcEl || !lib.Ola) return null;
  var pos = lib.Ola({ frac: 0 }, 250);
  var raf = null, target = 0;
  function frame(){
    var f = pos.frac;
    arcEl.style.strokeDashoffset = String(264 - 264 * f);
    if(Math.abs(f - target) > 0.0005){ raf = requestAnimationFrame(frame); }
    else { arcEl.style.strokeDashoffset = String(264 - 264 * target); raf = null; }
  }
  return {
    set: function(frac){
      target = frac;
      if(M.reduced()){ pos.set({ frac: frac }); arcEl.style.strokeDashoffset = String(264 - 264 * frac); return; }
      pos.set({ frac: frac });
      if(!raf) raf = requestAnimationFrame(frame);
    }
  };
};
})();
