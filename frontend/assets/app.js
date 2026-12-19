/* FS AI NetMonitor — Phase 4 frontend shell (P4-T10) + P1 tool mounting (P4-T09).
   14 views (Modules 01–12 + All Tools + Settings), hash routing, Command Center
   aggregation (Module 01 aggregates Modules 02–11, no tools of its own), EN/BN
   toggle, Light/Dark/System theme, responsive layout, accessibility baseline.
   No auto-probe on load. Account + persistent history live in account.js
   (real API only, tab-scoped token). Engine A only (0 Neurons). */
(function(){
"use strict";
var NM = window.NM;
window.NMApp = {};
var App = window.NMApp;

/* ---------- language ---------- */
App.lang = "en";
try{ var l=localStorage.getItem("nm-lang"); if(l==="bn"||l==="en") App.lang=l; }catch(e){}
NM.t = function(k){ var d=window.NM_I18N[App.lang]||window.NM_I18N.en; return d[k]||window.NM_I18N.en[k]||k; };
App.setLang = function(lang){
  App.lang = lang==="bn"?"bn":"en";
  try{ localStorage.setItem("nm-lang", App.lang); }catch(e){}
  document.documentElement.lang = App.lang==="bn"?"bn":"en";
  var bb=NM.$("langBtn"), be=NM.$("langEnBtn");
  if(bb){ bb.classList.toggle("on", App.lang==="bn"); bb.setAttribute("aria-pressed", App.lang==="bn"?"true":"false"); }
  if(be){ be.classList.toggle("on", App.lang==="en"); be.setAttribute("aria-pressed", App.lang==="en"?"true":"false"); }
  App.applyI18n();
  if(App.onLangChange) App.onLangChange();
  App.renderAllTools(); /* tool titles/descriptions re-render in the new language */
  if(App.refreshCommandCenter) App.refreshCommandCenter();
};
App.applyI18n = function(){
  document.querySelectorAll("[data-i18n]").forEach(function(el){
    var k=el.getAttribute("data-i18n"); el.textContent=NM.t(k);
  });
  document.querySelectorAll("[data-i18n-ph]").forEach(function(el){
    var k=el.getAttribute("data-i18n-ph"); el.setAttribute("placeholder", NM.t(k));
  });
  document.querySelectorAll("[data-i18n-aria]").forEach(function(el){
    var k=el.getAttribute("data-i18n-aria"); el.setAttribute("aria-label", NM.t(k));
  });
  document.title = NM.t("pageTitle");
  var meta=document.querySelector('meta[name="description"]');
  if(meta) meta.setAttribute("content", NM.t("pageDesc"));
  var langSel=NM.$("langSelect"); if(langSel) langSel.value=App.lang;
};

/* ---------- theme (pre-paint script lives in index.html <head>) ---------- */
App.setTheme = function(mode){
  var root=document.documentElement;
  if(mode==="system"){
    try{ localStorage.removeItem("nm-theme"); }catch(e){}
    root.setAttribute("data-theme", window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");
  } else {
    try{ localStorage.setItem("nm-theme", mode); }catch(e){}
    root.setAttribute("data-theme", mode);
  }
  var lbl=NM.$("themeLabel");
  if(lbl) lbl.textContent = mode==="system"? NM.t("themeSystem") : mode==="dark"? NM.t("themeDark") : NM.t("themeLight");
  var sel=NM.$("themeSelect"); if(sel) sel.value=mode;
};
App.cycleTheme = function(){
  var cur=document.documentElement.getAttribute("data-theme");
  var saved=null; try{ saved=localStorage.getItem("nm-theme"); }catch(e){}
  if(!saved) App.setTheme("light");
  else if(saved==="light") App.setTheme("dark");
  else if(saved==="dark") App.setTheme("system");
  else App.setTheme("light");
};

/* ---------- routing: 14 views ---------- */
App.VIEWS = ["dashboard","diagnostics","performance","ipdns","discovery","device","packet","webmon","security","global","analytics","ai","alltools","settings","account"];
App.go = function(view){
  if(App.VIEWS.indexOf(view)<0) view="dashboard";
  App.VIEWS.forEach(function(v){
    var sec=NM.$("view-"+v); if(sec) sec.classList.toggle("on", v===view);
  });
  document.querySelectorAll("[data-nav]").forEach(function(a){
    a.classList.toggle("on", a.getAttribute("data-nav")===view);
  });
  if(location.hash!=="#"+view) history.replaceState(null,"","#"+view);
  var sec=NM.$("view-"+view);
  if(sec){ var h=sec.querySelector("h1"); if(h) h.setAttribute("tabindex","-1"); }
  window.scrollTo(0,0);
  if(view==="dashboard") App.refreshCommandCenter();
  if(window.NMMotion){ NMMotion.enterView(sec); NMMotion.moveNavIndicator(view); }
  if(view==="analytics") App.renderSessionReport();
  if(view==="account" && App.onAccountView) App.onAccountView();
};
window.addEventListener("hashchange", function(){
  App.go((location.hash||"#dashboard").slice(1));
});

/* ---------- Command Center (Module 01) — aggregates Modules 02–11 ---------- */
App._prevKpi = {};
App.refreshCommandCenter = function(){
  var S=NM.S;
  function set(id,v){ var el=NM.$(id); if(!el) return;
    var changed = App._prevKpi[id]!==undefined && App._prevKpi[id]!==v && v!=="—";
    el.textContent=v; App._prevKpi[id]=v;
    if(changed && window.NMMotion) NMMotion.kpiChanged(el); }
  var lastSpd=S.speeds.length? S.speeds[S.speeds.length-1]:null;
  var lastLat=S.latencies.length? S.latencies[S.latencies.length-1]:null;
  var lastJit=S.jitters.length? S.jitters[S.jitters.length-1]:null;
  set("kpiDown", lastSpd? lastSpd.down.toFixed(1)+" Mbps" : "—");
  set("kpiDownSub", lastSpd? NM.fmtClock(lastSpd.t) : NM.t("kpiNone"));
  set("kpiUp", lastSpd&&lastSpd.up!=null? lastSpd.up.toFixed(1)+" Mbps" : "—");
  set("kpiUpSub", lastSpd&&lastSpd.up!=null? NM.fmtClock(lastSpd.t) : NM.t("kpiNone"));
  set("kpiLat", lastLat? lastLat.avg.toFixed(1)+" ms" : "—");
  set("kpiLatSub", lastLat? NM.fmtClock(lastLat.t) : NM.t("kpiNone"));
  set("kpiJit", lastJit? (lastJit.jitter==null?"—":lastJit.jitter.toFixed(1)+" ms") : "—");
  set("kpiJitSub", lastJit? NM.tx("failed probes ","ব্যর্থ প্রোব ")+lastJit.failed+"/"+lastJit.total+" · "+NM.fmtClock(lastJit.t) : NM.t("kpiNone"));
  var pill=NM.$("healthPill"), txt=NM.$("healthText"), why=NM.$("healthWhy");
  var kind="unknown", label=NM.t("healthUnknown");
  if(S.diag){ kind=S.diag.kind; label = kind==="ok"? NM.t("healthOk") : kind==="warn"? NM.t("healthWarn") : NM.t("healthDown"); }
  else if(lastLat||lastSpd){ kind="ok"; label=NM.t("healthMeasured"); }
  if(pill){ var kindChanged = App._prevHealthKind!==undefined && App._prevHealthKind!==kind;
    pill.className="health "+(kind==="ok"?"ok":kind==="warn"?"warn":kind==="bad"?"bad":"");
    App._prevHealthKind=kind;
    if(kindChanged && window.NMMotion) NMMotion.healthChanged(pill); }
  if(txt) txt.textContent=label;
  var sys=NM.$("systemPill");
  if(sys) sys.className="syspill"+(kind==="ok"?" ok":kind==="warn"?" warn":kind==="bad"?" bad":"");
  if(why) why.textContent = S.diag? NM.t("healthWhyDiag")+NM.fmtClock(S.diag.t)+"." : NM.t("healthWhy");
  var hw=NM.$("healthWord"); if(hw) hw.textContent = kind==="unknown"? NM.t("healthWordUnknown") : kind==="ok"? NM.t("healthWordOk") : kind==="warn"? NM.t("healthWordWarn") : NM.t("healthWordDown");
  var list=NM.$("sessionList");
  if(list){
    list.innerHTML = S.results.length? S.results.map(function(r){
      return "<div class='recentrow' style='cursor:default'><span class='rr-main'><b>"+NM.esc(r.tool)+"</b><span>"+NM.esc(r.summary)+"</span></span>"+
        "<span class='rr-tag'>"+NM.fmtClock(r.t)+"</span></div>";
    }).join("") : "<button class='recentrow' type='button' data-goto-tool='tool-diagfull'><span class='rr-main'><b>"+
      NM.esc(NM.t("recentNone"))+"</b><span>"+NM.esc(NM.t("recentNoneSub"))+
      "</span></span><span class='rr-tag'>—</span></button>";
  }
  /* Speed RESULT DETAILS card mirrors the same measured session state. */
  function rd(id, v){ var el=NM.$(id); if(el) el.textContent=v; }
  rd("rdDown", lastSpd? lastSpd.down.toFixed(1)+" Mbps" : NM.t("kpiNone"));
  rd("rdUp", lastSpd&&lastSpd.up!=null? lastSpd.up.toFixed(1)+" Mbps" : NM.t("kpiNone"));
  rd("rdRtt", lastLat? lastLat.avg.toFixed(1)+" ms" : NM.t("kpiNone"));
  rd("rdBytes", lastSpd&&lastSpd.bytes!=null? NM.fmtMB(lastSpd.bytes) : NM.t("bytesZero"));
  if(App.decorateRecent) App.decorateRecent();
};

/* ---------- session report (Analytics view) ---------- */
App.renderSessionReport = function(){
  var el=NM.$("sessionReport"); if(!el) return;
  var S=NM.S;
  if(!S.results.length){ el.innerHTML="<p class='small'>"+NM.tx("Nothing measured yet this session. Session only — closing the page clears it; nothing is kept past the tab, so no eviction rule applies here. The agent's local-store rule (A-16, decided 29 Nov 2026) protects only diagnostic evidence of an unresolved incident.","এই সেশনে এখনো কিছু মাপা হয়নি। শুধু সেশনের জন্য — পাতা বন্ধ করলে মুছে যায়; ট্যাবের বাইরে কিছু রাখা হয় না, তাই এখানে কোনো উচ্ছেদ নিয়ম খাটে না। এজেন্টের লোকাল-স্টোর নিয়ম (A-16, সিদ্ধান্ত ২৯ নভেম্বর ২০২৬) শুধু অমীমাংসিত ইনসিডেন্টের ডায়াগনস্টিক প্রমাণ রক্ষা করে।")+"</p>"; return; }
  el.innerHTML="<h3>"+NM.tx("Session report — measured evidence only","সেশন রিপোর্ট — শুধু মাপা প্রমাণ")+"</h3>"+
    NM.tableHTML(S.results.map(function(r){ return [NM.fmtClock(r.t)+" — "+r.tool, NM.esc(r.summary)]; }))+
    "<p class='small'>"+NM.tx("Session only — closing the page clears it. No invented values: unmeasured fields were null, never 0. Nothing is kept past the tab, so no eviction rule applies here; the agent's local-store rule (A-16, decided 29 Nov 2026) protects only diagnostic evidence of an unresolved incident.","শুধু সেশনের জন্য — পাতা বন্ধ করলে মুছে যায়। কোনো বানানো মান নয়: না-মাপা ফিল্ড null ছিল, কখনো ০ নয়। ট্যাবের বাইরে কিছু রাখা হয় না, তাই এখানে কোনো উচ্ছেদ নিয়ম খাটে না; এজেন্টের লোকাল-স্টোর নিয়ম (A-16, সিদ্ধান্ত ২৯ নভেম্বর ২০২৬) শুধু অমীমাংসিত ইনসিডেন্টের ডায়াগনস্টিক প্রমাণ রক্ষা করে।")+"</p>";
};

/* ---------- tool card builder ---------- */
App.toolCard = function(def){
  var art=document.createElement("article");
  art.className="tool"+(def.open?" open":"");
  art.id="tool-"+def.id;
  var head=document.createElement("button");
  head.className="tool-head"; head.type="button";
  head.setAttribute("aria-expanded", def.open?"true":"false");
  head.innerHTML='<span class="rr-main"><span class="tt">'+NM.esc(def.name())+"</span><span class='td'>"+NM.esc(def.desc())+"</span></span>"+
    '<span class="chip '+def.chip+'">'+def.chipLabel+'</span>'+
    '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>';
  head.addEventListener("click", function(){
    art.classList.toggle("open");
    var opening=art.classList.contains("open");
    head.setAttribute("aria-expanded", opening?"true":"false");
    if(window.NMMotion) NMMotion.toolToggled(art, body, opening);
  });
  var body=document.createElement("div");
  body.className="tool-body";
  art.appendChild(head); art.appendChild(body);
  def.mount(body);
  return art;
};
App.mountTools = function(containerId, defs){
  var c=NM.$(containerId); if(!c) return;
  c.innerHTML="";
  defs.forEach(function(d){ c.appendChild(App.toolCard(d)); });
};
App.mountHero = function(defId, containerId){
  /* Hero tools (full diagnostics, speed) mount their real body inside the
     mockup hero card in index.html — same wiring, no duplicate tool card. */
  var c=NM.$(containerId); if(!c) return;
  var def=null; App.TOOL_DEFS.forEach(function(d){ if(d.id===defId) def=d; });
  if(!def) return;
  c.innerHTML=""; def.mount(c);
};
App.renderDirectory = function(filter){
  var all=NM.$("tools-all"); if(!all) return;
  var q=(filter||"").trim().toLowerCase();
  all.innerHTML="";
  App.TOOL_DEFS.forEach(function(d){
    if(q && (d.name()+" "+d.desc()+" "+d.module+" #"+d.num).toLowerCase().indexOf(q)<0) return;
    var card=document.createElement("button");
    card.className="rowcard"; card.type="button";
    card.innerHTML="<span class='rr-main'><b>"+NM.esc(d.name())+"</b><span>"+NM.esc(d.desc())+"</span></span>"+
      "<span class='chip "+d.chip+"'>"+d.chipLabel+"</span>";
    card.addEventListener("click", function(){
      App.go(d.module);
      setTimeout(function(){ var t=document.getElementById("tool-"+d.id); if(t){ t.classList.add("open"); t.scrollIntoView(); } }, 50);
    });
    all.appendChild(card);
  });
  if(!all.children.length){
    var p=document.createElement("p"); p.className="small";
    p.textContent=NM.tx("No tool matches.","কোনো টুল মেলে না।");
    all.appendChild(p);
  }
};
App.renderAllTools = function(){
  App.mountHero("diagfull", "diagHeroBody");
  App.mountHero("speed", "speedHeroBody");
  App.mountTools("tools-diagnostics", App.TOOL_DEFS.filter(function(d){ return d.module==="diagnostics" && d.id!=="diagfull"; }));
  App.mountTools("tools-performance", App.TOOL_DEFS.filter(function(d){ return d.module==="performance" && d.id!=="speed"; }));
  App.mountTools("tools-ipdns", App.TOOL_DEFS.filter(function(d){ return d.module==="ipdns"; }));
  App.mountTools("tools-discovery", App.TOOL_DEFS.filter(function(d){ return d.module==="discovery"; }));
  App.mountTools("tools-device", App.TOOL_DEFS.filter(function(d){ return d.module==="device"; }));
  App.mountTools("tools-packet", App.TOOL_DEFS.filter(function(d){ return d.module==="packet"; }));
  App.mountTools("tools-webmon", App.TOOL_DEFS.filter(function(d){ return d.module==="webmon"; }));
  App.mountTools("tools-security", App.TOOL_DEFS.filter(function(d){ return d.module==="security"; }));
  App.mountTools("tools-global", App.TOOL_DEFS.filter(function(d){ return d.module==="global"; }));
  App.mountTools("tools-analytics", App.TOOL_DEFS.filter(function(d){ return d.module==="analytics"; }));
  /* Directory only — NOT duplicate live tool cards: duplicate element IDs
     (tool-*, pingHost, …) would break getElementById and the tool wiring.
     Each row jumps to the tool in its own module view. */
  var dirSearch=NM.$("dirSearch");
  App.renderDirectory(dirSearch? dirSearch.value : "");
  App.refreshCommandCenter();
};

/* ---------- small input helpers ---------- */
App.FIELD_BN = {
  "Domain":"ডোমেইন", "Domain or IP":"ডোমেইন বা IP", "Host":"হোস্ট",
  "IP address":"IP ঠিকানা", "IP address (blank for your own)":"IP ঠিকানা (নিজের জন্য খালি রাখুন)",
  "IPv4 address":"IPv4 ঠিকানা", "IPv6 prefix":"IPv6 প্রিফিক্স", "MAC address":"MAC ঠিকানা",
  "Plan speed in Mbps":"Mbps-এ প্ল্যানের স্পিড", "Prefix length":"প্রিফিক্সের দৈর্ঘ্য",
  "Record type":"রেকর্ডের ধরন", "Resolver":"রেজলভার", "Search router brand":"রাউটার ব্র্যান্ড খুঁজুন",
  "Site URL":"সাইটের URL", "Site":"সাইট", "Target URL":"টার্গেট URL", "Target":"টার্গেট",
  "Test size":"টেস্টের আকার", "Test type":"টেস্টের ধরন",
  "Leave blank for your own IP":"নিজের IP-এর জন্য খালি রাখুন",
  "Search brand — e.g. TP-Link, Huawei…":"ব্র্যান্ড খুঁজুন — যেমন TP-Link, Huawei…",
  "e.g. 100":"যেমন ১০০", "e.g. 3C:7A:9F:12:34:56":"যেমন 3C:7A:9F:12:34:56"
};
App.localizeFields = function(root){
  if(App.lang!=="bn" || !root || !root.querySelectorAll) return;
  root.querySelectorAll("[aria-label]").forEach(function(el){
    var v=el.getAttribute("aria-label"); if(App.FIELD_BN[v]) el.setAttribute("aria-label", App.FIELD_BN[v]);
  });
  root.querySelectorAll("[placeholder]").forEach(function(el){
    var v=el.getAttribute("placeholder"); if(App.FIELD_BN[v]) el.setAttribute("placeholder", App.FIELD_BN[v]);
  });
};
App.inputRow = function(body, fieldsHTML, btnLabel, onRun){
  var row=document.createElement("div"); row.className="rowflex"; row.innerHTML=fieldsHTML;
  App.localizeFields(row);
  var btn=document.createElement("button"); btn.className="btn"; btn.type="button"; btn.textContent=btnLabel;
  row.appendChild(btn);
  var out=document.createElement("div"); out.className="out";
  body.appendChild(row); body.appendChild(out);
  btn.addEventListener("click", function(){ onRun(out, btn); });
  return {row:row, out:out, btn:btn};
};
App.note = function(body, html, htmlBn){
  var p=document.createElement("p"); p.className="small";
  p.innerHTML = (App.lang==="bn" && htmlBn)? htmlBn : html;
  body.appendChild(p); return p;
};

/* ---------- tool definitions (P1 browser rows + honest non-P1 cards) ---------- */
function L(en, bn){ return function(){ return App.lang==="bn" && bn? bn : en; }; }
App.TOOL_DEFS = [
/* ---- Module 02 — Network Diagnostics ---- */
{num:1, id:"diagfull", module:"diagnostics", chip:"real", chipLabel:"REAL", open:true,
 name:L("Network Diagnostics","নেটওয়ার্ক ডায়াগনস্টিকস"),
 desc:L("One click — speed, latency, failed probes, jitter, DNS, services, verdict + fix guide","এক ক্লিক — স্পিড, ল্যাটেন্সি, ব্যর্থ প্রোব, জিটার, DNS, সার্ভিস, রায় + ফিক্স গাইড"),
 mount:function(body){
   App.note(body,"Verdict + fix guide appear in this same card. Gateway and traceroute are UNSUPPORTED in the browser — labelled below, never skipped silently.", "রায় + ফিক্স গাইড এই একই কার্ডে আসবে। গেটওয়ে আর ট্রেসরুট ব্রাউজারে UNSUPPORTED — নিচে লেবেল দেওয়া, কখনো নীরবে বাদ নয়।");
   var btn=document.createElement("button"); btn.className="btn"; btn.type="button"; btn.textContent=NM.t("btnRunDiag");
   var prog=document.createElement("div"); prog.className="prog"; prog.innerHTML="<i></i>";
   var rows=document.createElement("div"); rows.className="out";
   var verdict=document.createElement("div");
   var fix=document.createElement("div"); fix.className="out";
   body.appendChild(btn); body.appendChild(prog); body.appendChild(rows); body.appendChild(verdict); body.appendChild(fix);
   btn.addEventListener("click", function(){
     btn.disabled=true; rows.innerHTML=""; verdict.innerHTML=""; fix.innerHTML="";
     NM.runDiagnostics(prog, rows, verdict, fix).finally(function(){ btn.disabled=false; });
   });
 }},
{num:2, id:"fixguide", module:"diagnostics", chip:"local", chipLabel:"LOCAL",
 name:L("Fix Guide","ফিক্স গাইড"),
 desc:L("Step-by-step repairs for every fault the diagnostics can find — here any time, not only after a run","ডায়াগনস্টিকস যা যা খুঁজে পায় তার ধাপে ধাপে মেরামত — যেকোনো সময়, শুধু রানের পরে নয়"),
 mount:function(body){
   App.note(body,"Find the entry that matches your problem and work through its steps in order. After a diagnostics run, the fixes that match <i>your</i> measured results are highlighted here and inside the Network Diagnostics tool.","আপনার সমস্যার সাথে মেলে এমন এন্ট্রি খুঁজুন আর ধাপগুলো ক্রম অনুযায়ী করুন। ডায়াগনস্টিকস রানের পর আপনার মাপা ফলাফলের সাথে মেলা সমাধানগুলো এখানে আর নেটওয়ার্ক ডায়াগনস্টিকস টুলের ভিতরে চিহ্নিত হবে।");
   var btn=document.createElement("button"); btn.className="btn"; btn.type="button"; btn.textContent=NM.t("btnRetest");
   btn.addEventListener("click", function(){ App.go("diagnostics"); var d=NM.$("tool-diagfull"); if(d){ d.classList.add("open"); d.scrollIntoView(); } });
   body.appendChild(btn);
   var div=document.createElement("div"); div.innerHTML=NM.fixGuideHTML(); body.appendChild(div);
 }},
{num:3, id:"ping", module:"diagnostics", chip:"real", chipLabel:"REAL",
 name:L("Ping Test (HTTPS RTT)","পিং টেস্ট (HTTPS RTT)"),
 desc:L("HTTP round-trip time to any host — a browser cannot send ICMP, so this times real HTTPS requests","যেকোনো হোস্টে HTTP রাউন্ড-ট্রিপ সময় — ব্রাউজার ICMP পাঠাতে পারে না, তাই এটি আসল HTTPS রিকোয়েস্টের সময় মাপে"),
 mount:function(body){
   App.inputRow(body,'<input type="text" id="pingHost" value="cloudflare.com" aria-label="Host">',
     NM.t("btnPing"), function(out){ NM.runPing(NM.$("pingHost").value, out); });
 }},
{num:6, id:"autofix", module:"diagnostics", chip:"unsup", chipLabel:"UNSUPPORTED",
 name:L("Auto-fix","অটো-ফিক্স"),
 desc:L("One tap: run diagnostics, then open the Fix Guide at the steps that match your fault","এক ট্যাপ: ডায়াগনস্টিকস চালান, তারপর আপনার ত্রুটির সাথে মেলে এমন ফিক্স গাইডের ধাপ খুলুন"),
 mount:function(body){
   App.note(body,"Honest first: <b>no web page can auto-fix your connection.</b> A browser has no permission to reset your network adapter, flush the DNS cache, renew your IP address or reboot your router — so this button never pretends to. What it honestly does: run the one-click diagnostics (if you have not run it yet), then point you to the Fix Guide steps that match the fault it measured. The real one-click auto-fix lives in the Windows app (Phase 5).", "সৎ কথা প্রথমে: <b>কোনো ওয়েব পাতাই আপনার সংযোগ অটো-ফিক্স করতে পারে না।</b> ব্রাউজারের অনুমতি নেই আপনার নেটওয়ার্ক অ্যাডাপ্টার রিসেট করার, DNS ক্যাশ খালি করার, IP ঠিকানা নবায়ন করার বা রাউটার রিবুট করার — তাই এই বোতাম কখনো ভান করে না। এটি সৎভাবে যা করে: এক ক্লিকের ডায়াগনস্টিকস চালায় (আগে না চালিয়ে থাকলে), তারপর মাপা ত্রুটির সাথে মেলা ফিক্স গাইডের ধাপ দেখায়। আসল এক ক্লিকের অটো-ফিক্স উইন্ডোজ অ্যাপে আছে (Phase 5)।");
   var btn=document.createElement("button"); btn.className="btn"; btn.type="button"; btn.textContent=NM.tx("Fix my connection","আমার সংযোগ ঠিক করুন");
   btn.addEventListener("click", function(){ App.go("diagnostics"); var d=NM.$("tool-diagfull"); if(d){ d.classList.add("open"); d.scrollIntoView(); } });
   body.appendChild(btn);
 }},
{num:4, id:"trace", module:"diagnostics", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Traceroute / MTR","ট্রেসরুট / MTR"),
 desc:L("Every hop between you and a host, with per-hop latency — needs the agent (or Globalping for public targets)","আপনি আর হোস্টের মাঝে প্রতিটি হপ — এজেন্ট লাগবে (পাবলিক টার্গেটের জন্য Globalping)"),
 mount:function(body){ App.note(body,"A browser cannot send ICMP, so no fake hop list is drawn. The Windows agent runs a real ICMP/TTL traceroute; Globalping probes run it for public targets (see Global Testing).", "ব্রাউজার ICMP পাঠাতে পারে না, তাই কোনো ভুয়া হপ তালিকা আঁকা হয় না। উইন্ডোজ এজেন্ট আসল ICMP/TTL ট্রেসরুট চালায়; Globalping প্রোব পাবলিক টার্গেটের জন্য চালায় (গ্লোবাল টেস্টিং দেখুন)।"); }},
{num:5, id:"mtu", module:"diagnostics", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("MTU Test","MTU টেস্ট"),
 desc:L("Maximum transmission unit / path MTU discovery — needs the agent","সর্বোচ্চ ট্রান্সমিশন ইউনিট / পাথ MTU আবিষ্কার — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"Path MTU discovery needs ICMP. No browser measurement is offered, and none is invented.", "পাথ MTU আবিষ্কারে ICMP লাগে। ব্রাউজারে কোনো মাপ দেওয়া হয় না, আর কোনোটা বানানোও হয় না।"); }},

/* ---- Module 03 — Internet Performance ---- */
{num:7, id:"speed", module:"performance", chip:"real", chipLabel:"REAL", open:true,
 name:L("Speed Test","স্পিড টেস্ট"),
 desc:L("Download, upload and ping (HTTPS RTT) via speed.cloudflare.com — live gauge","speed.cloudflare.com দিয়ে ডাউনলোড, আপলোড আর পিং (HTTPS RTT) — লাইভ গেজ"),
 mount:function(body){
   var warnNote=App.note(body,"<b>Metered-connection warning</b><br>Full test may transfer up to ~200 MB. Choose Light for less data. Actual bytes moved are reported with every result.", "<b>মিটারযুক্ত সংযোগের সতর্কতা</b><br>সম্পূর্ণ টেস্টে ~২০০ MB পর্যন্ত খরচ হতে পারে। কম ডেটার জন্য হালকা টেস্ট বেছে নিন। আসলে কত বাইট গেছে তা প্রতিটি ফলাফলের সাথে জানানো হয়।");
   warnNote.className="small warnnote";
   var g=document.createElement("div"); g.className="gauge";
   g.innerHTML='<div class="gaugenum"><span id="gaugeNum">—</span></div><div class="gaugelabel" id="gaugePhase">'+NM.tx("Mbps · not measured yet","Mbps · এখনো মাপা হয়নি")+'</div><svg width="470" height="150" viewBox="0 0 240 82" aria-hidden="true"><path d="M20 76 A105 60 0 0 1 220 76" fill="none" stroke="rgba(128,140,160,.35)" stroke-width="15" stroke-linecap="round"/><path id="gaugeArc" d="M20 76 A105 60 0 0 1 220 76" fill="none" stroke="#3478F6" stroke-width="15" stroke-linecap="round" stroke-dasharray="264" stroke-dashoffset="264"/></svg>';
   body.appendChild(g);
   var modeRow=document.createElement("div"); modeRow.className="rowflex";
   modeRow.innerHTML='<label class="fl">'+NM.tx("Test size","টেস্টের আকার")+'</label><select id="speedMode" aria-label="Test size"><option value="light">'+NM.tx("Light test · lower data usage","হালকা টেস্ট · কম ডেটা ব্যবহার")+'</option><option value="full">'+NM.tx("Full test · up to ~200 MB","সম্পূর্ণ টেস্ট · ~২০০ MB পর্যন্ত")+'</option></select>';
   App.localizeFields(modeRow);
   body.appendChild(modeRow);
   var run=document.createElement("button"); run.className="btn"; run.type="button"; run.textContent=NM.t("btnSpeed");
   var stop=document.createElement("button"); stop.className="btn ghost"; stop.type="button"; stop.textContent=NM.t("btnStop"); stop.disabled=true;
   var row=document.createElement("div"); row.className="rowflex"; row.appendChild(run); row.appendChild(stop); body.appendChild(row);
   var out=document.createElement("div"); out.className="out"; body.appendChild(out);
   var planRow=document.createElement("div"); planRow.className="rowflex";
   planRow.innerHTML='<label class="fl" for="planInput">'+NM.tx("Your plan speed (Mbps)","আপনার প্ল্যানের স্পিড (Mbps)")+'</label><input type="number" id="planInput" min="1" max="100000" placeholder="e.g. 100" aria-label="Plan speed in Mbps">';
   App.localizeFields(planRow);
   var planInputEl=planRow.querySelector("#planInput"); /* card is detached during mount — NM.$ would be null */
   var planSave=document.createElement("button"); planSave.className="btn ghost"; planSave.type="button"; planSave.textContent=NM.tx("Save plan","প্ল্যান সংরক্ষণ করুন");
   planRow.appendChild(planSave);
   /* Plan controls live in the RESULT DETAILS card (mockup hero ends at
      the Run button); cleared first so a language re-render never duplicates. */
   var planSlot=NM.$("planSlot");
   var planHost=planSlot||body;
   if(planSlot) planSlot.innerHTML="";
   planHost.appendChild(planRow);
   var planStatus=document.createElement("p"); planStatus.className="small"; planHost.appendChild(planStatus);
   var planCmp=document.createElement("p"); planCmp.className="small"; planHost.appendChild(planCmp);
   function syncPlan(){
     planStatus.textContent = NM.S.plan==null? NM.tx("No plan saved yet — enter the speed your ISP advertises for your package. Stored on this device only.","এখনো কোনো প্ল্যান সংরক্ষিত নয় — আপনার প্যাকেজের জন্য ISP যে স্পিড বলে তা লিখুন। শুধু এই ডিভাইসে থাকে।") : NM.tx("Saved plan: ","সংরক্ষিত প্ল্যান: ")+NM.S.plan+NM.tx(" Mbps — entered by you, stored on this device."," Mbps — আপনার লেখা, এই ডিভাইসে সংরক্ষিত।");
     var inp=planInputEl; if(inp && document.activeElement!==inp) inp.value = NM.S.plan==null? "" : NM.S.plan;
     var sp=NM.S.speeds.length? NM.S.speeds[NM.S.speeds.length-1]:null;
     planCmp.textContent = (NM.S.plan!=null && sp)? NM.tx("You are getting ","আপনি পাচ্ছেন ")+sp.down.toFixed(1)+NM.tx(" of your "," আপনার ")+NM.S.plan+NM.tx(" Mbps plan ("," Mbps প্ল্যানের (")+Math.round(sp.down/NM.S.plan*100)+NM.tx("%) — from your last test at ","%) — আপনার শেষ টেস্ট থেকে, সময় ")+NM.fmtClock(sp.t)+"." : "";
   }
   syncPlan();
   planSave.addEventListener("click", function(){
     var v=parseFloat(planInputEl.value);
     if(!(v>0)){ planStatus.textContent=NM.tx("Enter your plan speed in Mbps first.","প্রথমে Mbps-এ আপনার প্ল্যানের স্পিড লিখুন।"); return; }
     NM.S.plan=v; try{ localStorage.setItem("nm-pro-plan", String(v)); }catch(e){} syncPlan();
   });
   var current=null;
   var gaugeSmooth=null, gaugeArcEl=null;
   function gaugeSet(mbps){
     var frac=NM.clamp(mbps/500,0,1);
     var arc=NM.$("gaugeArc");
     if(arc && window.NMMotion){
       if(gaugeArcEl!==arc){ gaugeArcEl=arc; gaugeSmooth=NMMotion.gaugeSmoother(arc); }
       if(gaugeSmooth) gaugeSmooth.set(frac);
       else arc.style.strokeDashoffset=String(264-264*frac);
     } else if(arc) arc.style.strokeDashoffset=String(264-264*frac);
     /* number = exact latest measured sample, never smoothed */
     var n=NM.$("gaugeNum"); if(n) n.textContent = mbps>=100? Math.round(mbps) : mbps.toFixed(1);
   }
   run.addEventListener("click", function(){
     var mode=NM.$("speedMode").value;
     run.disabled=true; stop.disabled=false;
     out.innerHTML='<p class="small">'+NM.tx("Running ","চলছে ")+(mode==="full"?NM.tx("full","সম্পূর্ণ"):NM.tx("light","হালকা"))+NM.tx(" test… the gauge moves live with measured throughput."," টেস্ট… গেজ মাপা থ্রুপুটের সাথে লাইভ নড়ে।")+'</p>';
     var phaseEl=NM.$("gaugePhase");
     var t0=Date.now();
     current=NM.speedTest(mode, gaugeSet, function(ph){ if(phaseEl) phaseEl.textContent = ph==="download"?NM.tx("Mbps · Download…","Mbps · ডাউনলোড…"):ph==="upload"?NM.tx("Mbps · Upload…","Mbps · আপলোড…"):"Mbps"; });
     current.promise.then(function(r){
       run.disabled=false; stop.disabled=true;
       if(phaseEl) phaseEl.textContent="Mbps";
       var truth=NM.makeTruth({method:"https", data_quality:"measured", execution_state:"success",
         confidence: NM.confidenceFor(10,false), error_info:null});
       var secs=((Date.now()-t0)/1000).toFixed(1);
       out.innerHTML=NM.resultBlock(NM.tx("Speed Test (","স্পিড টেস্ট (")+(mode==="full"?NM.tx("full","সম্পূর্ণ"):NM.tx("light","হালকা"))+")", NM.tableHTML([
         [NM.tx("Download","ডাউনলোড"), "<b>"+r.down.mbps.toFixed(1)+" Mbps</b>"],
         [NM.tx("Upload","আপলোড"), "<b>"+r.up.mbps.toFixed(1)+" Mbps</b>"],
         [NM.tx("Duration","সময়কাল"), secs+" s"],
         [NM.tx("Data transferred","স্থানান্তরিত ডেটা"), NM.fmtMB(r.down.bytes)+NM.tx(" down + "," ডাউন + ")+NM.fmtMB(r.up.bytes)+NM.tx(" up = <b>"," আপ = <b>")+NM.fmtMB(r.bytesMoved)+NM.tx(" moved</b>"," গেছে</b>")],
         [NM.tx("Provider / method","প্রোভাইডার / পদ্ধতি"), NM.tx("speed.cloudflare.com __down / __up, HTTPS transfer, median of last samples","speed.cloudflare.com __down / __up, HTTPS স্থানান্তর, শেষ নমুনাগুলোর মধ্যমা")],
         [NM.tx("Samples","নমুনা"), NM.tx("streamed chunks, live gauge","স্ট্রিম করা অংশ, লাইভ গেজ")]
       ]), truth);
       NM.S.speeds.push({t:Date.now(), down:r.down.mbps, up:r.up.mbps, bytes:r.bytesMoved});
       NM.logResult(NM.tx("Speed Test","স্পিড টেস্ট"), r.down.mbps.toFixed(1)+NM.tx(" down · "," ডাউন · ")+r.up.mbps.toFixed(1)+NM.tx(" up · "," আপ · ")+NM.fmtMB(r.bytesMoved), truth);
       syncPlan(); App.refreshCommandCenter();
     });
   });
   stop.addEventListener("click", function(){ if(current) current.cancel(); run.disabled=false; stop.disabled=true; });
 }},
{num:8, id:"bufferbloat", module:"performance", chip:"real", chipLabel:"REAL",
 name:L("Bufferbloat Test","বাফারব্লোট টেস্ট"),
 desc:L("Idle vs loaded latency, separately, with a disclosed grade","আইডল বনাম লোডেড ল্যাটেন্সি আলাদা করে, প্রকাশিত গ্রেড সহ"),
 mount:function(body){
   App.note(body,"Grade thresholds (disclosed): increase under load &lt;30 ms = A, &lt;60 = B, &lt;100 = C, &lt;150 = D, else F. A browser test only — never router-level bufferbloat certification.", "গ্রেডের সীমা (প্রকাশিত): লোডে বৃদ্ধি &lt;৩০ মিলিসেকেন্ড = A, &lt;৬০ = B, &lt;১০০ = C, &lt;১৫০ = D, নইলে F। শুধু ব্রাউজার টেস্ট — কখনো রাউটার-স্তরের বাফারব্লোট সনদ নয়।");
   App.inputRow(body,"",NM.t("btnRun"),function(out){ NM.runBufferbloat(out); });
 }},
{num:9, id:"jitter", module:"performance", chip:"real", chipLabel:"REAL",
 name:L("Jitter & Failed Probes","জিটার ও ব্যর্থ প্রোব"),
 desc:L("20 HTTPS probes — jitter plus the failed-probe share (never called packet loss)","২০টি HTTPS প্রোব — জিটার আর ব্যর্থ প্রোবের হার (কখনো প্যাকেট লস বলা হয় না)"),
 mount:function(body){
   App.note(body,"An HTTPS probe-failure ratio is <b>not</b> IP packet loss. Real packet loss needs ICMP statistics from the agent. Field name: <span class='mono'>failed_probes</span>.", "HTTPS প্রোব-ব্যর্থতার অনুপাত IP প্যাকেট লস <b>নয়</b>। আসল প্যাকেট লসে এজেন্টের ICMP পরিসংখ্যান লাগে। ফিল্ডের নাম: <span class='mono'>failed_probes</span>।");
   App.inputRow(body,"",NM.t("btnRun"),function(out){ NM.runJitter(out); });
 }},
{num:10, id:"stability", module:"performance", chip:"real", chipLabel:"REAL",
 name:L("Connection Stability","সংযোগের স্থিতিশীলতা"),
 desc:L("Session-only stability probe — stops when the tab closes","শুধু সেশনের স্থিতিশীলতা প্রোব — ট্যাব বন্ধ করলে থেমে যায়"),
 mount:function(body){
   App.note(body,"Session-only by construction. The honest upgrade path is the scheduler (#43, Phase 5) — not a longer browser session.", "গঠনেই শুধু সেশনের জন্য। সৎ আপগ্রেডের পথ শিডিউলার (#৪৩, Phase 5) — লম্বা ব্রাউজার সেশন নয়।");
   var start=document.createElement("button"); start.className="btn sm"; start.type="button"; start.textContent=NM.t("btnStart");
   var stopB=document.createElement("button"); stopB.className="btn sm ghost"; stopB.type="button"; stopB.textContent=NM.t("btnStop"); stopB.disabled=true;
   var row=document.createElement("div"); row.className="rowflex"; row.appendChild(start); row.appendChild(stopB); body.appendChild(row);
   var canvas=document.createElement("canvas"); canvas.className="chart mt-s"; canvas.width=600; canvas.height=150; canvas.setAttribute("aria-label",NM.tx("Live latency chart","লাইভ ল্যাটেন্সি চার্ট")); body.appendChild(canvas);
   var stat=document.createElement("p"); stat.className="small mt-s"; stat.textContent=NM.tx("No samples yet this session.","এই সেশনে এখনো কোনো নমুনা নেই।"); body.appendChild(stat);
   var out=document.createElement("div"); out.className="out"; body.appendChild(out);
   start.addEventListener("click", function(){
     start.disabled=true; stopB.disabled=false;
     NM.stabilityStart(out, canvas, stat);
   });
   stopB.addEventListener("click", function(){
     NM.stabilityStop(); start.disabled=false; stopB.disabled=true;
     var s=NM.stability.samples, drops=NM.stability.drops;
     var truth=NM.makeTruth({method:"https", data_quality:"measured", execution_state:"success",
       confidence: NM.confidenceFor(s.length, false), error_info:null});
     out.innerHTML=NM.resultBlock(NM.tx("Connection Stability (session)","সংযোগের স্থিতিশীলতা (সেশন)"), NM.tableHTML([
       [NM.tx("Samples","নমুনা"), String(s.length)],
       [NM.tx("Failed probes","ব্যর্থ প্রোব"), drops+NM.tx(" of "," / ")+s.length],
       [NM.tx("Note","নোট"), NM.tx("Session-only — this log stops when the tab closes.","শুধু সেশনের জন্য — ট্যাব বন্ধ করলে এই লগ থেমে যায়।")]
     ]), truth);
     NM.logResult(NM.tx("Connection Stability","সংযোগের স্থিতিশীলতা"), s.length+NM.tx(" samples · failed probes "," নমুনা · ব্যর্থ প্রোব ")+drops, truth);
   });
 }},

/* ---- Module 04 — IP & DNS Intelligence ---- */
{num:11, id:"dns", module:"ipdns", chip:"real", chipLabel:"REAL",
 name:L("DNS Lookup","DNS লুকআপ"),
 desc:L("A, AAAA, MX, TXT, NS, CNAME records via DNS-over-HTTPS","DNS-over-HTTPS দিয়ে A, AAAA, MX, TXT, NS, CNAME রেকর্ড"),
 mount:function(body){
   App.note(body,"Resolvers queried (only these): Google, Cloudflare, Quad9, AdGuard. A blocked or rate-limited answer is PARTIAL — never silently retried into a storm.", "যে রেজলভারগুলোকে জিজ্ঞেস করা হয় (শুধু এগুলো): Google, Cloudflare, Quad9, AdGuard। ব্লক বা রেট-সীমিত উত্তর PARTIAL — কখনো নীরবে আবার চেষ্টা করে ঝড় তোলা হয় না।");
   App.inputRow(body,'<input type="text" id="dnsName" value="example.com" aria-label="Domain"><select id="dnsType" aria-label="Record type"><option>A</option><option>AAAA</option><option>MX</option><option>TXT</option><option>NS</option><option>CNAME</option><option>SOA</option></select><select id="dnsResolver" aria-label="Resolver"><option value="google">Google</option><option value="cloudflare">Cloudflare</option><option value="quad9">Quad9</option><option value="adguard">AdGuard</option></select>',
     NM.t("btnLookup"), function(out){ NM.runDns(NM.$("dnsName").value, NM.$("dnsType").value, NM.$("dnsResolver").value, out); });
 }},
{num:12, id:"dnsprop", module:"ipdns", chip:"real", chipLabel:"REAL",
 name:L("DNS Propagation","DNS প্রোপাগেশন"),
 desc:L("Same record from Cloudflare, Google, Quad9 and AdGuard resolvers, side by side","একই রেকর্ড Cloudflare, Google, Quad9 আর AdGuard রেজলভার থেকে পাশাপাশি"),
 mount:function(body){
   App.note(body,"A comparison across four resolvers is <b>not</b> a global propagation proof.", "চারটি রেজলভারের তুলনা বৈশ্বিক প্রোপাগেশনের প্রমাণ <b>নয়</b>।");
   App.inputRow(body,'<input type="text" id="propName" value="example.com" aria-label="Domain">',
     NM.t("btnCompare"), function(out){ NM.runPropagation(NM.$("propName").value, out); });
 }},
{num:13, id:"rdns", module:"ipdns", chip:"real", chipLabel:"REAL",
 name:L("Reverse DNS","রিভার্স DNS"),
 desc:L("IP address → hostname (PTR record)","IP ঠিকানা → হোস্টনাম (PTR রেকর্ড)"),
 mount:function(body){
   App.inputRow(body,'<input type="text" id="rdnsIp" value="1.1.1.1" aria-label="IP address">',
     NM.t("btnLookup"), function(out){ NM.runRdns(NM.$("rdnsIp").value, out); });
 }},
{num:14, id:"myip", module:"ipdns", chip:"real", chipLabel:"REAL",
 name:L("IP Lookup — My IP & Any IP","IP লুকআপ — আমার IP ও যেকোনো IP"),
 desc:L("Public IP, approximate location, ISP and ASN (ipwho.is); your own IP via Cloudflare trace","পাবলিক IP, আনুমানিক অবস্থান, ISP আর ASN (ipwho.is); নিজের IP Cloudflare trace দিয়ে"),
 mount:function(body){
   App.note(body,"The IP shown is your public IP as seen by the lookup service. Geolocation is approximate (ISP/city level, never precise). A cloud-executed variant must never present the Cloud Probe's egress IP as “your IP”.", "দেখানো IPটি লুকআপ সার্ভিসের চোখে আপনার পাবলিক IP। জিওলোকেশন আনুমানিক (ISP/শহর স্তরের, কখনো নিখুঁত নয়)। ক্লাউডে চলা সংস্করণ কখনো Cloud Probe-এর বেরিয়ে যাওয়া IPকে “আপনার IP” বলে দেখাতে পারবে না।");
   App.inputRow(body,'<input type="text" id="ipInput" placeholder="Leave blank for your own IP" aria-label="IP address (blank for your own)">',
     NM.t("btnLookup"), function(out){ NM.runIpLookup(NM.$("ipInput").value, out); });
 }},
{num:15, id:"subnet", module:"ipdns", chip:"local", chipLabel:"LOCAL",
 name:L("Subnet Calculator (IPv4/CIDR)","সাবনেট ক্যালকুলেটর (IPv4/CIDR)"),
 desc:L("Network, broadcast, mask, usable range — pure local computation","নেটওয়ার্ক, ব্রডকাস্ট, মাস্ক, ব্যবহারযোগ্য রেঞ্জ — সম্পূর্ণ লোকাল হিসাব"),
 mount:function(body){
   App.note(body,"Pure local computation. No backend, no quota, no account.", "শুধু লোকাল হিসাব। কোনো ব্যাকএন্ড নয়, কোনো কোটা নয়, কোনো অ্যাকাউন্ট নয়।");
   App.inputRow(body,'<input type="text" id="subIp" value="192.168.1.0" aria-label="IPv4 address"><input type="number" id="subPrefix" value="24" min="0" max="32" aria-label="Prefix length">',
     NM.t("btnCheck"), function(out){
       var r=NM.subnetCalc(NM.$("subIp").value, NM.$("subPrefix").value);
       if(r.error){ out.innerHTML='<p class="small">'+NM.esc(r.error)+"</p>"; return; }
       var truth=NM.makeTruth({method:"local-computation", data_quality:"measured", execution_state:"success", confidence:"high", error_info:null});
       out.innerHTML=NM.resultBlock(NM.tx("Subnet — ","সাবনেট — ")+r.cidr, NM.tableHTML([
         [NM.tx("Network","নেটওয়ার্ক"), '<span class="mono">'+NM.esc(r.network)+"</span>"],
         [NM.tx("Broadcast","ব্রডকাস্ট"), '<span class="mono">'+NM.esc(r.broadcast)+"</span>"],
         [NM.tx("Subnet mask","সাবনেট মাস্ক"), '<span class="mono">'+NM.esc(r.mask)+"</span>"],
         [NM.tx("Wildcard mask","ওয়াইল্ডকার্ড মাস্ক"), '<span class="mono">'+NM.esc(r.wildcard)+"</span>"],
         [NM.tx("Usable range","ব্যবহারযোগ্য রেঞ্জ"), '<span class="mono">'+NM.esc(r.first)+" – "+NM.esc(r.last)+"</span>"],
         [NM.tx("Usable hosts","ব্যবহারযোগ্য হোস্ট"), String(r.hosts)]
       ]), truth);
     });
 }},
{num:16, id:"ipv6", module:"ipdns", chip:"local", chipLabel:"LOCAL",
 name:L("IPv6 Calculator","IPv6 ক্যালকুলেটর"),
 desc:L("Prefix math — addresses and /64 subnets, pure local computation","প্রিফিক্স হিসাব — ঠিকানা আর /64 সাবনেট, সম্পূর্ণ লোকাল হিসাব"),
 mount:function(body){
   App.note(body,"Pure local computation. No backend, no quota, no account.", "শুধু লোকাল হিসাব। কোনো ব্যাকএন্ড নয়, কোনো কোটা নয়, কোনো অ্যাকাউন্ট নয়।");
   App.inputRow(body,'<input type="text" id="v6Prefix" value="2001:db8::/32" aria-label="IPv6 prefix">',
     NM.t("btnCheck"), function(out){
       var r=NM.ipv6Calc(NM.$("v6Prefix").value);
       if(r.error){ out.innerHTML='<p class="small">'+NM.esc(r.error)+"</p>"; return; }
       var truth=NM.makeTruth({method:"local-computation", data_quality:"measured", execution_state:"success", confidence:"high", error_info:null});
       out.innerHTML=NM.resultBlock("IPv6 — "+r.prefix, NM.tableHTML([
         [NM.tx("Prefix length","প্রিফিক্সের দৈর্ঘ্য"), "/"+r.prefixLen],
         [NM.tx("Addresses in prefix","প্রিফিক্সে ঠিকানা"), NM.esc(r.addresses)],
         [NM.tx("Host bits","হোস্ট বিট"), String(r.hostBits)],
         [NM.tx("/64 subnets","/64 সাবনেট"), NM.esc(r.slash64Subnets)],
         [NM.tx("Note","নোট"), NM.esc(r.note)]
       ]), truth);
     });
 }},
{num:17, id:"whois", module:"ipdns", chip:"real", chipLabel:"REAL",
 name:L("WHOIS / ASN Lookup (RDAP)","WHOIS / ASN লুকআপ (RDAP)"),
 desc:L("Registration, owner and expiry for a domain or IP — official RDAP registry via rdap.org","ডোমেইন বা IP-এর রেজিস্ট্রেশন, মালিক আর মেয়াদ — rdap.org দিয়ে অফিসিয়াল RDAP রেজিস্ট্রি"),
 mount:function(body){
   App.inputRow(body,'<input type="text" id="whoisInput" value="example.com" aria-label="Domain or IP">',
     NM.t("btnLookup"), function(out){ NM.runWhois(NM.$("whoisInput").value, out); });
 }},

/* ---- Module 05 — Network Discovery ---- */
{num:20, id:"mac", module:"discovery", chip:"local", chipLabel:"LOCAL",
 name:L("MAC Vendor Lookup","MAC ভেন্ডর লুকআপ"),
 desc:L("First-3-bytes OUI → manufacturer, from a built-in table of common vendors","প্রথম ৩ বাইটের OUI → প্রস্তুতকারক, সাধারণ ভেন্ডরদের বিল্ট-ইন টেবিল থেকে"),
 mount:function(body){
   App.note(body,"Shortlist OUI table. An unknown OUI is reported as “not in table” — never invented.", "সংক্ষিপ্ত OUI তালিকা। অজানা OUI “তালিকায় নেই” বলে জানানো হয় — কখনো বানানো নয়।");
   App.inputRow(body,'<input type="text" id="macInput" placeholder="e.g. 3C:7A:9F:12:34:56" aria-label="MAC address">',
     NM.t("btnLookup"), function(out){
       var r=NM.lookupOUI(NM.$("macInput").value);
       if(r.error){ out.innerHTML='<p class="small">'+NM.esc(r.error)+"</p>"; return; }
       var truth=NM.makeTruth({method:"local-computation", data_quality:"measured", execution_state:"success", confidence:"high", error_info:null});
       out.innerHTML=NM.resultBlock(NM.tx("MAC Vendor Lookup","MAC ভেন্ডর লুকআপ"), NM.tableHTML([
         ["OUI", '<span class="mono">'+NM.esc(r.oui.match(/.{2}/g).join(":"))+"</span>"],
         [NM.tx("Vendor","ভেন্ডর"), r.vendor? "<b>"+NM.esc(r.vendor)+"</b>" : NM.tx("Not in the built-in table — no guess made","বিল্ট-ইন টেবিলে নেই — কোনো অনুমান করা হয়নি")],
         [NM.tx("Notes","নোট"), r.notes.length? NM.esc(r.notes.join(" ")) : NM.tx("Globally administered, unicast","বৈশ্বিকভাবে পরিচালিত, ইউনিকাস্ট")]
       ]), truth);
     });
 }},
{num:0, id:"routerlookup", module:"discovery", chip:"local", chipLabel:"LOCAL",
 name:L("Router Login Lookup — 44 brands","রাউটার লগইন লুকআপ — ৪৪ ব্র্যান্ড"),
 desc:L("Factory-default gateway address and login for 44 router brands (P4-T16). No password field — login happens on the router's own page, by the owner only.","৪৪ রাউটার ব্র্যান্ডের ফ্যাক্টরি-ডিফল্ট গেটওয়ে ঠিকানা আর লগইন (P4-T16)। কোনো পাসওয়ার্ড ফিল্ড নেই — লগইন হয় রাউটারের নিজের পাতায়, শুধু মালিকের দ্বারা।"),
 mount:function(body){
   App.note(body,"Factory defaults only — the values printed on the router's sticker / in the vendor's public manual. Defaults vary by model and ISP firmware: <b>the sticker on your router wins over this table.</b> No vendor affiliation or endorsement is claimed. This app never asks for, stores, or sends a router password. Change the default password after your first login.", "শুধু ফ্যাক্টরি ডিফল্ট — রাউটারের স্টিকারে / বিক্রেতার পাবলিক ম্যানুয়ালে ছাপা মান। মডেল আর ISP ফার্মওয়্যার অনুযায়ী ডিফল্ট বদলায়: <b>আপনার রাউটারের স্টিকারই এই তালিকার ওপরে।</b> কোনো বিক্রেতার সাথে সম্পর্ক বা সমর্থনের দাবি নয়। এই অ্যাপ কখনো রাউটারের পাসওয়ার্ড চায় না, রাখে না, পাঠায় না। প্রথম লগইনের পর ডিফল্ট পাসওয়ার্ড বদলে নিন।");
   var row=document.createElement("div"); row.className="rowflex";
   row.innerHTML='<input type="search" id="routerSearch" placeholder="Search brand — e.g. TP-Link, Huawei…" aria-label="Search router brand" style="flex:1;min-width:180px">';
   App.localizeFields(row);
   body.appendChild(row);
   var out=document.createElement("div"); out.className="out"; body.appendChild(out);
   function render(q){
     q=(q||"").toLowerCase();
     var list=window.NM_ROUTERS.filter(function(r){ return !q || r.brand.toLowerCase().indexOf(q)>-1; });
     out.innerHTML = "<p class='small'>"+list.length+NM.tx(" of 44 brands."," / ৪৪ ব্র্যান্ড।")+"</p>"+
       '<table class="data"><thead><tr><th>'+NM.tx("Brand","ব্র্যান্ড")+'</th><th>'+NM.tx("Gateway (router IP)","গেটওয়ে (রাউটার IP)")+'</th><th>'+NM.tx("Default user","ডিফল্ট ব্যবহারকারী")+'</th><th>'+NM.tx("Default password","ডিফল্ট পাসওয়ার্ড")+'</th><th>'+NM.tx("Note","নোট")+'</th></tr></thead><tbody>'+
       list.map(function(r){
         return "<tr><td><b>"+NM.esc(r.brand)+"</b></td><td><span class='mono'>"+NM.esc(r.gateway)+"</span><br><a href='http://"+NM.esc(r.gateway)+"' target='_blank' rel='noopener'>"+NM.tx("Open router page","রাউটারের পাতা খুলুন")+"</a></td><td><span class='mono'>"+NM.esc(r.user)+"</span></td><td><span class='mono'>"+NM.esc(r.pass)+"</span></td><td>"+NM.esc(App.lang==="bn" && r.noteBn? r.noteBn : r.note)+"</td></tr>";
       }).join("")+"</tbody></table>"+
       "<p class='small'>"+NM.tx("“—” = no factory default; the password is set at first setup or printed on the device sticker. Open the link only when you are connected to that router — it is the router's own IP.","“—” = কোনো ফ্যাক্টরি ডিফল্ট নেই; পাসওয়ার্ড প্রথম সেটআপে ঠিক হয় বা ডিভাইসের স্টিকারে ছাপা থাকে। লিংকটি শুধু তখনই খুলুন যখন আপনি সেই রাউটারে সংযুক্ত — এটি রাউটারের নিজের IP।")+"</p>";
   }
   /* The card is still detached from the document during mount, so
      document.getElementById ("NM.$") returns null here — query the row. */
   row.querySelector("#routerSearch").addEventListener("input", function(){ render(this.value); });
   render("");
 }},
{num:18, id:"portscan", module:"discovery", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Port Scanner","পোর্ট স্ক্যানার"),
 desc:L("Open TCP ports on your own or an authorized host — needs the agent","নিজের বা অনুমোদিত হোস্টের খোলা TCP পোর্ট — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"A web page cannot open raw TCP connections, so it cannot scan ports — any site that claims to is guessing from timing. The FS AI NetMonitor Windows app does a real connect scan. No scan runs from this page, and no result is invented.", "ওয়েব পাতা কাঁচা TCP সংযোগ খুলতে পারে না, তাই পোর্ট স্ক্যানও পারে না — যে সাইট দাবি করে সে সময় দেখে অনুমান করে। FS AI NetMonitor উইন্ডোজ অ্যাপ আসল কানেক্ট স্ক্যান করে। এই পাতা থেকে কোনো স্ক্যান চলে না, আর কোনো ফলাফল বানানো হয় না।"); }},
{num:19, id:"devices", module:"discovery", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Device Monitoring & Network Discovery","ডিভাইস মনিটরিং ও নেটওয়ার্ক ডিসকভারি"),
 desc:L("LAN discovery and device inventory — needs the agent","LAN ডিসকভারি আর ডিভাইস তালিকা — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"The browser cannot enumerate the LAN. Device inventory is written only from agent results — never from invented data. This device (this browser) is the only row known here.", "ব্রাউজার LAN-এর তালিকা করতে পারে না। ডিভাইস তালিকা শুধু এজেন্টের ফলাফল থেকে লেখা হয় — কখনো বানানো ডেটা থেকে নয়। এই ডিভাইসটিই (এই ব্রাউজার) এখানে জানা একমাত্র সারি।"); }},

/* ---- Module 06 — Device & Infrastructure ---- */
{num:21, id:"snmp", module:"device", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("SNMP Monitor & Network Topology","SNMP মনিটর ও নেটওয়ার্ক টপোলজি"),
 desc:L("SNMP polling and topology from discovered devices — needs the agent (SNMPv3 preferred)","SNMP পোলিং আর আবিষ্কৃত ডিভাইস থেকে টপোলজি — এজেন্ট লাগবে (SNMPv3 অগ্রাধিকার)"),
 mount:function(body){ App.note(body,"SNMP credentials live agent-side only, never in this page, never in a database, never in a URL. Many ISP routers disable SNMP — the UI must say so when a poll fails for that reason.", "SNMP পরিচয়পত্র শুধু এজেন্টের দিকে থাকে, কখনো এই পাতায় নয়, কখনো ডেটাবেসে নয়, কখনো URL-এ নয়। অনেক ISP রাউটার SNMP বন্ধ রাখে — পোল সেই কারণে ব্যর্থ হলে UI-কে তা বলতেই হবে।"); }},
{num:22, id:"sensors", module:"device", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Sensor-based Monitoring","সেন্সর-ভিত্তিক মনিটরিং"),
 desc:L("CPU, memory, disk, interface, uptime sensors — needs the agent","CPU, মেমোরি, ডিস্ক, ইন্টারফেস, আপটাইম সেন্সর — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"Sensor count per user is bounded by the fair-use limits. No sensor runs from the browser.", "প্রতি ব্যবহারকারীর সেন্সরের সংখ্যা ন্যায্য-ব্যবহার সীমায় বাঁধা। ব্রাউজার থেকে কোনো সেন্সর চলে না।"); }},

/* ---- Module 07 — Network & Packet Analysis ---- */
{num:23, id:"packet", module:"packet", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Packet Analysis","প্যাকেট বিশ্লেষণ"),
 desc:L("PCAP capture and protocol analysis — needs the agent","PCAP ক্যাপচার আর প্রোটোকল বিশ্লেষণ — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"PCAP stays local by default; cloud upload only with explicit per-capture permission; cloud stores metadata only, never payloads. Browser Resource Timing (this page's own traffic metadata) is shown separately in the session report and is never labelled full packet capture.", "PCAP ডিফল্টে লোকাল থাকে; ক্লাউড আপলোড শুধু প্রতি-ক্যাপচার স্পষ্ট অনুমতিতে; ক্লাউড শুধু মেটাডেটা রাখে, কখনো পেলোড নয়। ব্রাউজার Resource Timing (এই পাতার নিজের ট্রাফিক মেটাডেটা) সেশন রিপোর্টে আলাদা করে দেখানো হয়, কখনো সম্পূর্ণ প্যাকেট ক্যাপচার বলে লেবেল দেওয়া হয় না।"); }},
{num:24, id:"bandwidth", module:"packet", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Bandwidth Monitor","ব্যান্ডউইথ মনিটর"),
 desc:L("Per-interface traffic — needs the agent (this page shows only its own measured throughput)","প্রতি-ইন্টারফেস ট্রাফিক — এজেন্ট লাগবে (এই পাতা শুধু নিজের মাপা থ্রুপুট দেখায়)"),
 mount:function(body){ App.note(body,"The browser shows only this page's own measured throughput (from real speed tests), labelled as such. Per-device/per-app bandwidth needs the agent.", "ব্রাউজার শুধু এই পাতার নিজের মাপা থ্রুপুট দেখায় (আসল স্পিড টেস্ট থেকে), সেভাবেই লেবেল দেওয়া। প্রতি-ডিভাইস/প্রতি-অ্যাপ ব্যান্ডউইথে এজেন্ট লাগবে।"); }},
{num:25, id:"wifi", module:"packet", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Wi-Fi Analyzer","ওয়াই-ফাই অ্যানালাইজার"),
 desc:L("Channel survey, signal, neighbours — needs the agent","চ্যানেল সার্ভে, সিগন্যাল, প্রতিবেশী — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"Browser navigator.connection hints are ESTIMATED, explicitly labelled “browser estimate, not a measurement”. A real channel survey needs the agent.", "ব্রাউজারের navigator.connection ইঙ্গিত ESTIMATED, স্পষ্ট লেবেল “ব্রাউজারের অনুমান, মাপ নয়”। আসল চ্যানেল সার্ভেতে এজেন্ট লাগবে।"); }},

/* ---- Module 08 — Web & Service Monitoring (A2-7: SPECIFICATION ONLY) ---- */
{num:26, id:"uptime", module:"webmon", chip:"back", chipLabel:"NEEDS BACKEND",
 name:L("Website Uptime & HTTP Status","ওয়েবসাইট আপটাইম ও HTTP স্ট্যাটাস"),
 desc:L("Cloud Probe HTTP/HTTPS checks on the scheduler — specification only in Phase 4 (no execution code)","শিডিউলারে Cloud Probe HTTP/HTTPS চেক — Phase 4-এ শুধু স্পেসিফিকেশন (কোনো এক্সিকিউশন কোড নেই)"),
 mount:function(body){ App.note(body,"Spec: specs/P4-T09_CLOUD_P1_SPECS.md. Honesty rule: a browser check that cannot read a cross-origin site reports BLOCKED (CORS), never DOWN. Only the Cloud Probe or agent may report DOWN — and only after 2 consecutive failures. Status vocabulary: UP / DOWN / DEGRADED / UNKNOWN / MAINTENANCE.", "স্পেসিফিকেশন: specs/P4-T09_CLOUD_P1_SPECS.md। সততার নিয়ম: ক্রস-অরিজিন সাইট পড়তে না পারা ব্রাউজার চেক BLOCKED (CORS) জানায়, কখনো DOWN নয়। শুধু Cloud Probe বা এজেন্ট DOWN বলতে পারে — তাও পরপর ২ বার ব্যর্থতার পর। স্ট্যাটাস শব্দ: UP / DOWN / DEGRADED / UNKNOWN / MAINTENANCE।"); }},
{num:27, id:"ssl", module:"webmon", chip:"back", chipLabel:"NEEDS BACKEND",
 name:L("SSL / TLS Checker","SSL / TLS চেকার"),
 desc:L("Live handshake from the Cloud Probe + CT-log data — specification only in Phase 4","Cloud Probe থেকে লাইভ হ্যান্ডশেক + CT-লগ ডেটা — Phase 4-এ শুধু স্পেসিফিকেশন"),
 mount:function(body){ App.note(body,"Spec: specs/P4-T09_CLOUD_P1_SPECS.md. CT-log data lags the live certificate and the browser padlock is authoritative — that caveat stays in the UI. A full SSL Labs-style assessment is not claimed.", "স্পেসিফিকেশন: specs/P4-T09_CLOUD_P1_SPECS.md। CT-লগ ডেটা লাইভ সার্টিফিকেটের পেছনে থাকে আর ব্রাউজারের তালাই কর্তৃপক্ষ — এই সতর্কতা UI-তে থাকে। সম্পূর্ণ SSL Labs-ধাঁচের মূল্যায়নের দাবি নয়।"); }},
{num:28, id:"headers", module:"webmon", chip:"back", chipLabel:"NEEDS BACKEND",
 name:L("HTTP Headers","HTTP হেডার"),
 desc:L("Server-side HTTP probe — specification only in Phase 4 (the browser cannot read cross-origin headers)","সার্ভার-সাইড HTTP প্রোব — Phase 4-এ শুধু স্পেসিফিকেশন (ব্রাউজার ক্রস-অরিজিন হেডার পড়তে পারে না)"),
 mount:function(body){ App.note(body,"Spec: specs/P4-T09_CLOUD_P1_SPECS.md. The browser row is CORS-limited; the full check is the Cloud Probe's.", "স্পেসিফিকেশন: specs/P4-T09_CLOUD_P1_SPECS.md। ব্রাউজার সারি CORS-সীমিত; সম্পূর্ণ চেক Cloud Probe-এর।"); }},
{num:29, id:"redirect", module:"webmon", chip:"back", chipLabel:"NEEDS BACKEND",
 name:L("Redirect Checker","রিডাইরেক্ট চেকার"),
 desc:L("Full redirect chains, every hop re-validated — NEEDS BACKEND (reclassified)","সম্পূর্ণ রিডাইরেক্ট চেইন, প্রতিটি হপ আবার যাচাই — NEEDS BACKEND (পুনঃশ্রেণিবদ্ধ)"),
 mount:function(body){ App.note(body,"Spec: specs/P4-T09_CLOUD_P1_SPECS.md. A browser can only observe redirects for same-origin or CORS-permitting targets — that is why this row is NEEDS BACKEND, not REAL.", "স্পেসিফিকেশন: specs/P4-T09_CLOUD_P1_SPECS.md। ব্রাউজার শুধু একই-অরিজিন বা CORS-অনুমত টার্গেটের রিডাইরেক্ট দেখতে পারে — তাই এই সারি NEEDS BACKEND, REAL নয়।"); }},
{num:30, id:"dnsmon", module:"webmon", chip:"back", chipLabel:"NEEDS BACKEND",
 name:L("SSL & Domain Expiry Monitor","SSL ও ডোমেইন মেয়াদ মনিটর"),
 desc:L("Days left on the certificate and the domain registration, with alert thresholds — specification only in Phase 4","সার্টিফিকেট আর ডোমেইন রেজিস্ট্রেশনে কত দিন বাকি, অ্যালার্ট সীমা সহ — Phase 4-এ শুধু স্পেসিফিকেশন"),
 mount:function(body){ App.note(body,"Spec: specs/P4-T09_CLOUD_P1_SPECS.md. CT/RDAP lag is disclosed; persistent monitoring is the scheduler's job, not a browser timer. Alert-rule scope (D-RULE-1, FK-34/FK-40 — decided 29 Nov 2026): deleting a target or check that an alert rule is scoped to is blocked (RESTRICT) — the rule must be retargeted or deleted first. A null scope is the widest scope (all targets / all checks of a type), never “no scope”, so a delete never silently widens a rule.", "স্পেসিফিকেশন: specs/P4-T09_CLOUD_P1_SPECS.md। CT/RDAP পিছিয়ে থাকা প্রকাশিত; স্থায়ী মনিটরিং শিডিউলারের কাজ, ব্রাউজার টাইমারের নয়। অ্যালার্ট-নিয়মের পরিধি (D-RULE-1, FK-34/FK-40 — সিদ্ধান্ত ২৯ নভেম্বর ২০২৬): যে টার্গেট বা চেকে অ্যালার্ট নিয়ম বাঁধা তা মোছা আটকানো (RESTRICT) — নিয়ম আগে অন্য জায়গায় বাঁধতে বা মুছতে হবে। খালি পরিধি সবচেয়ে বড় পরিধি (সব টার্গেট / এক ধরনের সব চেক), কখনো “পরিধি নেই” নয়, তাই মোছা কখনো নীরবে নিয়ম বড় করে না।"); }},

/* ---- Module 09 — Security Intelligence ---- */
{num:31, id:"webrtc", module:"security", chip:"real", chipLabel:"REAL",
 name:L("WebRTC Leak Test","WebRTC লিক টেস্ট"),
 desc:L("Which IPs your browser exposes via WebRTC ICE","WebRTC ICE দিয়ে আপনার ব্রাউজার কোন IP প্রকাশ করে"),
 mount:function(body){
   App.note(body,"Disclosure: gathered IPs go to a Google STUN server (stun.l.google.com:19302), only after you click Run.", "প্রকাশ: সংগ্রহ করা IP Google STUN সার্ভারে যায় (stun.l.google.com:19302), শুধু আপনি চালান বোতামে ক্লিক করার পর।");
   App.inputRow(body,"",NM.t("btnRun"),function(out){ NM.runWebrtc(out); });
 }},
{num:32, id:"ipv6leak", module:"security", chip:"real", chipLabel:"REAL",
 name:L("IPv6 Connectivity & Leak Test","IPv6 সংযোগ ও লিক টেস্ট"),
 desc:L("Is IPv6 reachable, and does it leak past your VPN?","IPv6 কি পৌঁছায়, আর VPN-এর পাশ দিয়ে কি লিক করে?"),
 mount:function(body){
   App.inputRow(body,"",NM.t("btnRun"),function(out){ NM.runIpv6(out); });
 }},
{num:33, id:"blacklist", module:"security", chip:"real", chipLabel:"REAL",
 name:L("IP Blacklist & Reputation Check","IP ব্ল্যাকলিস্ট ও খ্যাতি চেক"),
 desc:L("Spamhaus Zen and SpamCop DNSBL lists, checked live via DoH","Spamhaus Zen আর SpamCop DNSBL তালিকা, DoH দিয়ে লাইভ চেক"),
 mount:function(body){
   App.note(body,"“Not listed” means these two lists only — no page can check every blacklist in existence. A resolver-blocked result is inconclusive, never “clean”.", "“তালিকায় নেই” মানে শুধু এই দুটি তালিকা — কোনো পাতাই পৃথিবীর সব ব্ল্যাকলিস্ট চেক করতে পারে না। রেজলভারে আটকানো ফলাফল অনিশ্চিত, কখনো “পরিষ্কার” নয়।");
   App.inputRow(body,'<input type="text" id="blIp" placeholder="Leave blank for your own IP" aria-label="IP address (blank for your own)">',
     NM.t("btnCheck"), function(out){ NM.runBlacklist(NM.$("blIp").value, out); });
 }},
{num:34, id:"secheaders", module:"security", chip:"real", chipLabel:"REAL",
 name:L("Security Headers","সিকিউরিটি হেডার"),
 desc:L("A–F grade = count of 6 key headers present — not a full security audit","A–F গ্রেড = ৬টি মূল হেডারের মধ্যে কয়টি আছে — সম্পূর্ণ সিকিউরিটি অডিট নয়"),
 mount:function(body){
   App.note(body,"The A–F grade is a count of 6 headers present, labelled as such. A grade is not a full security audit. Sites whose CORS policy hides headers cannot be graded from a browser.", "A–F গ্রেড হলো ৬টি হেডারের মধ্যে কয়টি আছে তার গণনা, সেভাবেই লেবেল দেওয়া। গ্রেড সম্পূর্ণ সিকিউরিটি অডিট নয়। যেসব সাইটের CORS নীতি হেডার লুকায় সেগুলো ব্রাউজার থেকে গ্রেড করা যায় না।");
   App.inputRow(body,'<input type="text" id="shUrl" value="https://example.com" aria-label="Site URL">',
     NM.t("btnCheck"), function(out){ NM.runSecHeaders(NM.$("shUrl").value, out); });
 }},
{num:35, id:"subdomain", module:"security", chip:"real", chipLabel:"REAL",
 name:L("Subdomain Discovery","সাবডোমেইন আবিষ্কার"),
 desc:L("Subdomains visible in public Certificate Transparency logs (crt.sh) — authorized domains only, capped at 60","পাবলিক Certificate Transparency লগে (crt.sh) দেখা সাবডোমেইন — শুধু অনুমোদিত ডোমেইন, সর্বোচ্চ ৬০"),
 mount:function(body){
   App.note(body,"CT-log discovery is not complete subdomain enumeration. Results are capped at 60 names.", "CT-লগ আবিষ্কার সম্পূর্ণ সাবডোমেইন গণনা নয়। ফলাফল সর্বোচ্চ ৬০টি নাম।");
   var auth=document.createElement("label"); auth.className="authbox"; auth.style.display="block";
   auth.innerHTML='<input type="checkbox" id="subAuth"> '+NM.tx("I own this domain or am permitted to enumerate it.","আমি এই ডোমেইনের মালিক বা এটি গণনা করার অনুমতি আমার আছে।");
   body.appendChild(auth);
   App.inputRow(body,'<input type="text" id="subDomain" value="example.com" aria-label="Domain">',
     NM.t("btnRun"), function(out){ NM.runSubdomain(NM.$("subDomain").value, NM.$("subAuth").checked, out); });
 }},
{num:36, id:"dnsleak", module:"security", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("DNS Leak Test","DNS লিক টেস্ট"),
 desc:L("Which resolver your DNS actually uses — needs the agent","আপনার DNS আসলে কোন রেজলভার ব্যবহার করে — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"A browser cannot see the DNS path. The agent-based DNS path test is the real tool.", "ব্রাউজার DNS পথ দেখতে পারে না। এজেন্ট-ভিত্তিক DNS পথ টেস্টই আসল টুল।"); }},
{num:37, id:"malware", module:"security", chip:"dis", chipLabel:"DISABLED",
 name:L("Malware URL Check","ম্যালওয়্যার URL চেক"),
 desc:L("DISABLED — no trustworthy free source exists","DISABLED — নির্ভরযোগ্য ফ্রি উৎস নেই"),
 mount:function(body){ App.note(body,"A fake malware verdict is never acceptable. The tool stays DISABLED until a trustworthy data source exists; no partial implementation, no heuristic verdict labelled as a check.", "ভুয়া ম্যালওয়্যার রায় কখনো গ্রহণযোগ্য নয়। নির্ভরযোগ্য ডেটা উৎস না আসা পর্যন্ত টুল DISABLED থাকে; আংশিক বাস্তবায়ন নয়, চেক বলে লেবেল দেওয়া অনুমানভিত্তিক রায় নয়।"); }},
{num:38, id:"exposure", module:"security", chip:"agent", chipLabel:"NEEDS AGENT",
 name:L("Network Exposure Check","নেটওয়ার্ক এক্সপোজার চেক"),
 desc:L("Explicitly authorised exposure assessment of your own network — needs the agent","নিজের নেটওয়ার্কের স্পষ্ট অনুমোদিত এক্সপোজার মূল্যায়ন — এজেন্ট লাগবে"),
 mount:function(body){ App.note(body,"Same authorisation regime as the Port Scanner: explicit confirmation + user-defined scope + audit record. Only on your own or an authorised network; never an unrestricted public scan.", "পোর্ট স্ক্যানারের মতোই অনুমোদন ব্যবস্থা: স্পষ্ট নিশ্চিতকরণ + ব্যবহারকারীর ঠিক করা পরিধি + অডিট রেকর্ড। শুধু নিজের বা অনুমোদিত নেটওয়ার্কে; কখনো সীমাহীন পাবলিক স্ক্যান নয়।"); }},

/* ---- Module 10 — Global Network Intelligence ---- */
{num:39, id:"global", module:"global", chip:"real", chipLabel:"REAL",
 name:L("Global Testing — Ping / DNS / HTTP / Traceroute","গ্লোবাল টেস্টিং — পিং / DNS / HTTP / ট্রেসরুট"),
 desc:L("Ping, DNS, HTTP or traceroute from probes around the world, via the free Globalping API","বিশ্বজুড়ে প্রোব থেকে পিং, DNS, HTTP বা ট্রেসরুট, ফ্রি Globalping API দিয়ে"),
 mount:function(body){
   App.note(body,"Runs on Globalping's free public probe network (RIPE Atlas-style). Free tier is rate-limited — about 250 tests/hour unauthenticated — and this tool shows the API's own error when the limit is hit. A 429 is surfaced verbatim as RATE LIMITED. Probe-map node positions are illustrative. A global test that returns nothing is “Unavailable” or “Rate Limited”, never a drawn map.", "Globalping-এর ফ্রি পাবলিক প্রোব নেটওয়ার্কে চলে (RIPE Atlas-ধাঁচের)। ফ্রি টিয়ারে রেট-সীমা আছে — লগইন ছাড়া ঘণ্টায় প্রায় ২৫০ টেস্ট — আর সীমায় পৌঁছালে এই টুল API-র নিজের ত্রুটি দেখায়। 429 হুবহু RATE LIMITED বলে দেখানো হয়। প্রোব-মানচিত্রের নোডের অবস্থান দৃষ্টান্তমূলক। কিছুই ফেরত না দেওয়া গ্লোবাল টেস্ট “পাওয়া যায়নি” বা “রেট সীমিত”, কখনো আঁকা মানচিত্র নয়।");
   App.inputRow(body,'<select id="gpType" aria-label="Test type"><option value="ping">'+NM.tx("Ping","পিং")+'</option><option value="http">HTTP</option><option value="dns">DNS</option><option value="traceroute">'+NM.tx("Traceroute","ট্রেসরুট")+'</option></select><input type="text" id="gpTarget" value="example.com" aria-label="Target">',
     NM.t("btnRun"), function(out){ NM.globalping(NM.$("gpType").value, NM.$("gpTarget").value, out); });
 }},
{num:40, id:"availability", module:"global", chip:"real", chipLabel:"REAL",
 name:L("Multi-location Availability","বহু-অবস্থান উপলভ্যতা"),
 desc:L("Check a site from several places around the world at once — runs on the Globalping probe network","একসাথে বিশ্বের কয়েকটি জায়গা থেকে একটি সাইট চেক করুন — Globalping প্রোব নেটওয়ার্কে চলে"),
 mount:function(body){
   App.note(body,"Your browser sits in exactly one place, so this check runs on the Globalping probe network — the same engine as Global Testing. Probe-map node positions are illustrative.", "আপনার ব্রাউজার ঠিক এক জায়গায় বসে, তাই এই চেক Globalping প্রোব নেটওয়ার্কে চলে — গ্লোবাল টেস্টিংয়ের একই ইঞ্জিন। প্রোব-মানচিত্রের নোডের অবস্থান দৃষ্টান্তমূলক।");
   App.inputRow(body,'<input type="text" id="avTarget" value="example.com" aria-label="Site">',
     NM.t("btnRun"), function(out){ NM.globalping("http", NM.$("avTarget").value, out); });
 }},
{num:41, id:"justme", module:"global", chip:"real", chipLabel:"REAL",
 name:L("Is It Just Me? — Service Status","শুধু কি আমার সমস্যা? — সার্ভিস স্ট্যাটাস"),
 desc:L("Official status feeds for GitHub, Cloudflare, OpenAI and Discord — not a general outage detector","GitHub, Cloudflare, OpenAI আর Discord-এর অফিসিয়াল স্ট্যাটাস ফিড — সাধারণ আউটেজ ডিটেক্টর নয়"),
 mount:function(body){
   App.note(body,"Only the listed providers' official status feeds. A feed failure shows that provider as unknown, never as “up” or “down”.", "শুধু তালিকাভুক্ত প্রোভাইডারদের অফিসিয়াল স্ট্যাটাস ফিড। ফিড ব্যর্থ হলে সেই প্রোভাইডার অজানা দেখায়, কখনো “চালু” বা “বন্ধ” নয়।");
   App.inputRow(body,"",NM.t("btnRun"),function(out){ NM.runJustMe(out); });
 }},

/* ---- Module 11 — Analytics, Incidents & Reports ---- */
{num:42, id:"live", module:"analytics", chip:"real", chipLabel:"REAL",
 name:L("Live Multi-target Monitoring (session form)","লাইভ মাল্টি-টার্গেট মনিটরিং (সেশন ফর্ম)"),
 desc:L("Session form: re-probes every 30 s while the page is open; stops when the tab closes. The persistent form runs on the scheduler (Phase 5 spec).","সেশন ফর্ম: পাতা খোলা থাকলে প্রতি ৩০ সেকেন্ডে আবার প্রোব করে; ট্যাব বন্ধ করলে থেমে যায়। স্থায়ী ফর্ম শিডিউলারে চলে (Phase 5 স্পেসিফিকেশন)।"),
 mount:function(body){
   App.note(body,"<b>Which form is running:</b> SESSION form — Source = Browser, stops when the page closes. A fetch failure here is “unreachable from this browser”, never “DOWN” — only the Cloud Probe / agent may report DOWN. Persistent form: spec in specs/P4-T09_PERSISTENT_MONITORING_SPECS.md.", "<b>কোন ফর্ম চলছে:</b> সেশন ফর্ম — উৎস = ব্রাউজার, পাতা বন্ধ হলে থামে। এখানে ফেচ ব্যর্থতা “এই ব্রাউজার থেকে পৌঁছানো যায়নি”, কখনো “DOWN” নয় — শুধু Cloud Probe / এজেন্ট DOWN বলতে পারে। স্থায়ী ফর্ম: স্পেসিফিকেশন specs/P4-T09_PERSISTENT_MONITORING_SPECS.md-তে।");
   var row=document.createElement("div"); row.className="rowflex";
   row.innerHTML='<input type="text" id="liveUrl" placeholder="https://example.com" aria-label="Target URL">';
   App.localizeFields(row);
   var add=document.createElement("button"); add.className="btn"; add.type="button"; add.textContent=NM.t("btnAdd");
   var start=document.createElement("button"); start.className="btn ghost"; start.type="button"; start.textContent=NM.t("btnStart");
   var stopB=document.createElement("button"); stopB.className="btn ghost"; stopB.type="button"; stopB.textContent=NM.t("btnStop"); stopB.disabled=true;
   row.appendChild(add); row.appendChild(start); row.appendChild(stopB); body.appendChild(row);
   var out=document.createElement("div"); out.className="out"; body.appendChild(out);
   function render(){
     out.innerHTML = NM.live42.targets.length? NM.tableHTML(NM.live42.targets.map(function(t){
       var chip = t.status==="reachable"? '<span class="stchip pass">'+NM.tx("REACHABLE","পৌঁছানো যায়")+'</span>' : t.status==="unreachable"? '<span class="stchip warn">'+NM.tx("UNREACHABLE FROM THIS BROWSER","এই ব্রাউজার থেকে পৌঁছানো যায়নি")+'</span>' : '<span class="stchip skip">'+NM.tx("CHECKING","চেক চলছে")+'</span>';
       return [NM.esc(t.url), chip+" "+(t.last!=null? t.last+" ms" : "")+" · "+t.history.length+NM.tx(" probes this session"," প্রোব এই সেশনে")];
     })) : "<p class='small'>"+NM.tx("No targets yet. Add one, then Start.","এখনো কোনো টার্গেট নেই। একটি যোগ করুন, তারপর শুরু করুন।")+"</p>";
   }
   render();
   add.addEventListener("click", function(){ var t=NM.live42Add(NM.$("liveUrl").value); if(t){ NM.live42Probe(t).then(render); render(); } });
   start.addEventListener("click", function(){ if(!NM.live42.targets.length){ out.innerHTML="<p class='small'>"+NM.tx("Add a target first.","প্রথমে একটি টার্গেট যোগ করুন।")+"</p>"; return; } start.disabled=true; stopB.disabled=false; NM.live42Start(render); });
   stopB.addEventListener("click", function(){ NM.live42Stop(); start.disabled=false; stopB.disabled=true; });
 }},
{num:43, id:"scheduler", module:"analytics", chip:"back", chipLabel:"NEEDS BACKEND",
 name:L("Monitoring Scheduler","মনিটরিং শিডিউলার"),
 desc:L("One global dispatcher, due-job batching, quota-aware throttling — specification only in Phase 4 (no scheduler code, no Cron trigger)","একটি গ্লোবাল ডিসপ্যাচার, ডিউ-জব ব্যাচিং, কোটা-সচেতন থ্রটলিং — Phase 4-এ শুধু স্পেসিফিকেশন (কোনো শিডিউলার কোড নেই, কোনো Cron ট্রিগার নেই)"),
 mount:function(body){ App.note(body,"Spec: specs/P4-T09_PERSISTENT_MONITORING_SPECS.md. Known gaps are listed as open, not resolved: H-01 execution path, M-06 atomic dispatch + idempotency-key derivation, M-07 quota read path, L-06 dispatch ordering, L-07 dispatcher index mismatch, L-08 missed-run record, S-5 batch size (unrun). No per-target Cron Trigger, ever.", "স্পেসিফিকেশন: specs/P4-T09_PERSISTENT_MONITORING_SPECS.md। জানা ঘাটতিগুলো খোলা বলে তালিকাভুক্ত, মীমাংসিত নয়: H-01 এক্সিকিউশন পথ, M-06 অ্যাটমিক ডিসপ্যাচ + আইডেমপোটেন্সি-কী তৈরি, M-07 কোটা পড়ার পথ, L-06 ডিসপ্যাচ ক্রম, L-07 ডিসপ্যাচার ইনডেক্স অমিল, L-08 মিস হওয়া রানের রেকর্ড, S-5 ব্যাচ আকার (চালানো হয়নি)। প্রতি-টার্গেট Cron Trigger কখনো নয়।"); }}
];

/* ---------- search ---------- */
App.initSearch = function(){
  var inp=NM.$("toolSearch"), res=NM.$("searchRes");
  if(!inp||!res) return;
  inp.addEventListener("input", function(){
    var q=inp.value.trim().toLowerCase();
    if(q.length<2){ res.innerHTML=""; return; }
    var hits=App.TOOL_DEFS.filter(function(d){
      return (d.name()+" "+d.desc()+" #"+d.num).toLowerCase().indexOf(q)>-1;
    }).slice(0,8);
    res.innerHTML=hits.map(function(d){
      return "<div role='option' style='padding:12px 16px;cursor:pointer;border-bottom:1px solid var(--line);min-height:48px' data-goto-tool='tool-"+d.id+"' data-view='"+d.module+"'><b>"+NM.esc(d.name())+"</b> <span class='small'>— "+NM.esc(d.desc())+"</span></div>";
    }).join("") || "<div style='padding:6px 8px' class='small'>"+NM.tx("No tool matches.","কোনো টুল মেলে না।")+"</div>";
    res.querySelectorAll("[data-goto-tool]").forEach(function(el){
      el.addEventListener("click", function(){
        var view=el.getAttribute("data-view");
        App.go(view==="diagnostics"||view==="performance"||view==="ipdns"||view==="discovery"||view==="device"||view==="packet"||view==="webmon"||view==="security"||view==="global"||view==="analytics"? view : "alltools");
        setTimeout(function(){
          var t=document.getElementById(el.getAttribute("data-goto-tool"));
          if(t){ t.classList.add("open"); t.scrollIntoView(); }
        }, 50);
        res.innerHTML=""; inp.value="";
      });
    });
  });
};

/* ---------- AI view (Module 12) ---------- */
App.initAi = function(){
  var ask=NM.$("aiAskBtn"), inp=NM.$("aiInput"), out=NM.$("aiOut");
  if(!ask||!inp||!out) return;
  function run(){
    var q=inp.value.trim(); if(!q){ out.innerHTML="<p class='small'>"+NM.tx("Type a question first.","প্রথমে একটি প্রশ্ন লিখুন।")+"</p>"; return; }
    var empty=NM.$("aiEmpty"); if(empty) empty.style.display="none";
    var r=NM.engineA(q);
    out.innerHTML = "<h3>Engine A — "+NM.esc(r.confidence)+"</h3><p>"+NM.esc(r.answer)+"</p>"+
      (r.evidence.length? "<p class='small'><b>"+NM.tx("Evidence cited:","উদ্ধৃত প্রমাণ:")+"</b> "+NM.esc(r.evidence.join(" · "))+"</p>" : "")+
      "<p class='small'>"+NM.tx("Neurons consumed: 0 (deterministic rules only — no model call). AI output is never written into measurement evidence.","খরচ হওয়া নিউরন: ০ (শুধু নির্ধারিত নিয়ম — কোনো মডেল কল নয়)। AI-এর উত্তর কখনো মাপা প্রমাণে লেখা হয় না।")+"</p>";
  }
  ask.addEventListener("click", run);
  inp.addEventListener("keydown", function(e){ if(e.key==="Enter"){ e.preventDefault(); run(); } });
};

/* ---------- settings ---------- */
App.initSettings = function(){
  var sel=NM.$("themeSelect");
  if(sel){
    var saved=null; try{ saved=localStorage.getItem("nm-theme"); }catch(e){}
    sel.value=saved||"dark";
    sel.addEventListener("change", function(){ App.setTheme(sel.value); });
  }
  var langSel=NM.$("langSelect");
  if(langSel){
    langSel.value=App.lang;
    langSel.addEventListener("change", function(){ App.setLang(langSel.value); });
  }
};

/* ---------- boot ---------- */
App.boot = function(){
  App.applyI18n();
  var langBtn=NM.$("langBtn");
  if(langBtn) langBtn.addEventListener("click", function(){ App.setLang("bn"); });
  var langEnBtn=NM.$("langEnBtn");
  if(langEnBtn) langEnBtn.addEventListener("click", function(){ App.setLang("en"); });
  App.setLang(App.lang); /* paint the active language button state */
  var dirSearch=NM.$("dirSearch");
  if(dirSearch) dirSearch.addEventListener("input", function(){ App.renderDirectory(dirSearch.value); });
  var gpBtn=NM.$("gpHeroBtn");
  if(gpBtn) gpBtn.addEventListener("click", function(){
    var target=NM.$("gpHeroTarget"), out=NM.$("probeResultsBody"), note=NM.$("probeNote");
    if(!target||!out) return;
    if(note) note.style.display="none";
    gpBtn.disabled=true;
    NM.globalping("ping", target.value, out).finally(function(){ gpBtn.disabled=false; });
  });
  var saved=null; try{ saved=localStorage.getItem("nm-theme"); }catch(e){}
  App.setTheme(saved||"dark");
  App.renderAllTools();
  App.initSearch();
  App.initAi();
  App.initSettings();
  App.go((location.hash||"#dashboard").slice(1));
  /* Delegated: home/recent/status rows are re-rendered on language switch. */
  document.addEventListener("click", function(e){
    var el=e.target.closest? e.target.closest("[data-goto-tool]") : null;
    if(!el || el.closest("#searchRes")) return;
    var id=el.getAttribute("data-goto-tool");
    if(id==="tool-ai"){ App.go("ai"); return; }
    var def=null; App.TOOL_DEFS.forEach(function(d){ if("tool-"+d.id===id) def=d; });
    App.go(def? def.module : "alltools");
    setTimeout(function(){ var t=document.getElementById(id); if(t){ t.classList.add("open"); t.scrollIntoView(); } }, 50);
  });
};
document.addEventListener("DOMContentLoaded", App.boot);
})();
