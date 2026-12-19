/* FS AI NetMonitor — Phase 4 P1 browser tools (P4-T09, WS-2 A2-1..A2-6, A2-9).
   Ported from the Final Approved Design demo (fs-ai-netmonitor-fusion-demo-marcelo-style).
   Binding constraints (Phase 2/2.1): no invented 0-100 health score; no "packet loss"
   label for failed-probe share; no auto-probe on page load or on a timer without
   opt-in; no connection-drops from online/offline events; truth contract on every
   result; HTTPS RTT is never labelled ICMP; unmeasured fields stay null.
   Every tool runs only after the user clicks Run. Session-only state: closing the
   tab clears all results. No D1 write, no account, no model call, 0 Neurons. */
(function(){
"use strict";
window.NM = window.NM || {};
var NM = window.NM;

/* ---------- helpers ---------- */
NM.$ = function(id){ return document.getElementById(id); };
/* Phase 8 Round 3 (D-P7R3-4): inline EN/BN pair for dynamic strings.
   Full English or full Bangla (Bengali script) — never Banglish. */
NM.tx = function(en, bn){ return (window.NMApp && window.NMApp.lang==="bn" && bn)? bn : en; };
NM.esc = function(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); };
NM.clamp = function(v,a,b){ return Math.max(a,Math.min(b,v)); };
NM.median = function(a){ if(!a.length) return null; var s=a.slice().sort(function(x,y){return x-y;}); var m=Math.floor(s.length/2); return s.length%2? s[m] : (s[m-1]+s[m])/2; };
NM.fmtClock = function(t){ try{ return new Date(t).toLocaleTimeString(); }catch(e){ return ""; } };
NM.fmtMB = function(b){ return (b/1048576).toFixed(1)+" MB"; };

/* ---------- truth contract (API §6: 8 fields; probe_source: browser) ---------- */
NM.TRUTH_VOCAB = {
  source: ["browser","cloud-probe","local-agent","external-probe"],
  data_quality: ["measured","partial","estimated","unverified"],
  execution_state: ["success","partial","failed","blocked","rate_limited","unavailable"],
  confidence: ["high","medium","low","none"]
};
/* Confidence rule (T-TH-06): 10+ samples high, 2-9 medium, 1 low, failed none. */
NM.confidenceFor = function(samples, failed){
  if(failed) return "none";
  if(samples==null) return "low";
  if(samples>=10) return "high";
  if(samples>=2) return "medium";
  return "low";
};
NM.makeTruth = function(o){
  return {
    source: o.source || "browser",
    probe_source: "browser",
    execution_location: o.execution_location || "this browser",
    method: o.method || null,
    timestamp: new Date().toISOString(),
    data_quality: o.data_quality || "measured",
    execution_state: o.execution_state || "success",
    confidence: o.confidence || "low",
    error_info: o.error_info || null
  };
};
NM.truthHTML = function(t){
  function row(k,v){ return "<tr><th>"+NM.esc(k)+"</th><td>"+(v==null?"<i>"+NM.tx("null — not measured","null — মাপা হয়নি")+"</i>":NM.esc(String(v)))+"</td></tr>"; }
  return '<details class="truth"><summary>'+NM.esc(NM.t("truthTitle"))+
    '</summary><table class="data"><tbody>'+
    row(NM.tx("Source","উৎস"), t.source)+" "+row(NM.tx("Execution location","চলার জায়গা"), t.execution_location)+
    row(NM.tx("Method","পদ্ধতি"), t.method)+" "+row(NM.tx("Timestamp","সময়"), t.timestamp)+
    row(NM.tx("Data quality","ডেটার মান"), t.data_quality)+" "+row(NM.tx("Execution state","চলার অবস্থা"), t.execution_state)+
    row(NM.tx("Confidence","আস্থা"), t.confidence)+" "+row(NM.tx("Error info","ত্রুটির তথ্য"), t.error_info)+
    "</tbody></table></details>";
};
NM.resultBlock = function(title, rowsHTML, truth){
  return "<h3>"+NM.esc(title)+"</h3>"+rowsHTML+(truth? NM.truthHTML(truth):"");
};
NM.LABEL_BN = {
  "Average (HTTPS RTT)":"গড় (HTTPS RTT)", "Min / Max":"সর্বনিম্ন / সর্বোচ্চ", "Jitter":"জিটার",
  "Failed probes":"ব্যর্থ প্রোব", "Note":"নোট", "Idle latency":"আইডল ল্যাটেন্সি",
  "Loaded latency":"লোডেড ল্যাটেন্সি", "Increase under load":"লোডে বৃদ্ধি", "Grade":"গ্রেড",
  "Average latency":"গড় ল্যাটেন্সি", "Plain statement":"সরাসরি কথা", "Answers":"উত্তর",
  "Query time":"কোয়েরির সময়", "Response status":"উত্তরের স্ট্যাটাস", "Agreement":"মিল",
  "PTR":"PTR", "IP":"IP", "Approx. location":"আনুমানিক অবস্থান", "ISP":"ISP",
  "ASN / Org":"ASN / সংস্থা", "Timezone":"সময় অঞ্চল", "Name":"নাম", "Status":"স্ট্যাটাস",
  "Entities":"সত্তা", "Dates":"তারিখ", "IPs seen by the STUN server":"STUN সার্ভারের দেখা IP",
  "Disclosure":"প্রকাশ", "IPv6 reachable":"IPv6 পৌঁছায়", "Your IP (Cloudflare trace)":"আপনার IP (Cloudflare trace)",
  "Leak note":"লিক নোট", "Site":"সাইট", "Found":"পাওয়া গেছে", "Names":"নাম",
  "Samples":"নমুনা", "Download":"ডাউনলোড", "Upload":"আপলোড", "Duration":"সময়কাল"
};
NM.tableHTML = function(rows){
  return '<table class="data"><tbody>'+rows.map(function(r){
    var label = (window.NMApp && NMApp.lang==="bn" && NM.LABEL_BN[r[0]])? NM.LABEL_BN[r[0]] : r[0];
    return "<tr><th>"+label+"</th><td>"+r[1]+"</td></tr>";
  }).join("")+"</tbody></table>";
};
NM.verdictHTML = function(kind, html){
  return '<div class="verdict '+kind+'" role="status">'+html+'</div>';
};
NM.failHTML = function(msg, truth){
  return '<p class="small">'+NM.esc(msg)+NM.tx(" Nothing was guessed instead."," এর বদলে কিছু অনুমান করা হয়নি।")+'</p>'+(truth? NM.truthHTML(truth):"");
};

/* ---------- session store (in-memory only; tab close clears it) ---------- */
NM.S = { results:[], speeds:[], latencies:[], jitters:[], failedProbes:[], rules:[], diag:null, plan:null };
try{ var sp=parseFloat(localStorage.getItem("nm-pro-plan")); if(sp>0 && sp<=100000) NM.S.plan=sp; }catch(e){}
NM.logResult = function(tool, summary, truth){
  NM.S.results.unshift({t:Date.now(), tool:tool, summary:summary, truth:truth||null});
  if(NM.S.results.length>60) NM.S.results.length=60;
  if(window.NMApp && NMApp.refreshCommandCenter) NMApp.refreshCommandCenter();
};

/* ---------- A2-1 LOCAL: OUI table (#20) — unknown OUI is "not in table", never invented ---------- */
NM.OUI = {"3C7A9F":"TP-Link","F09FC2":"TP-Link","50C7BF":"TP-Link","B0BE76":"TP-Link","AC84C6":"TP-Link",
"001B63":"Apple","3C0754":"Apple","A45E60":"Apple","F0DBE2":"Apple","DC2B2A":"Apple","8C8590":"Apple",
"001A11":"Google","F4F5DB":"Google","94EB2C":"Google","001372":"Dell","F8B156":"Dell","B083FE":"Dell",
"000C29":"VMware","005056":"VMware","001C14":"VMware","0003FF":"Microsoft","7C2F80":"Microsoft",
"001B21":"Intel","8C8D28":"Intel","3CFDFE":"Intel","001E67":"Intel","F827B3":"Xiaomi","64CC2E":"Xiaomi",
"50EC50":"Xiaomi","78D199":"Huawei","009ACD":"Huawei","48DB50":"Huawei","00259E":"Huawei","C03F0E":"Samsung",
"5C3C27":"Samsung","8C7712":"Samsung","00265F":"Samsung","340AA4":"Samsung","F025B7":"Samsung",
"D85D4C":"Samsung","001E32":"Cisco","00000C":"Cisco","F44E05":"Cisco","0018BA":"Cisco","588D09":"Netgear",
"9C3DCF":"Netgear","A021B7":"Netgear","001F33":"Netgear","20E52A":"Netgear","001D0F":"TP-Link (legacy)",
"DC9FDB":"Ubiquiti","788A20":"Ubiquiti","24A43C":"Ubiquiti","B4FBE4":"Ubiquiti",
"F4E5C0":"Tenda","C83A35":"Tenda","005043":"D-Link","001346":"D-Link","1C7EE5":"D-Link","B8A386":"D-Link",
"E465B8":"Walton / generic ODM","000E8F":"Sercomm","F81A67":"Cisco-Linksys","20AA4B":"Linksys",
"C05627":"Belkin","EC1A59":"Belkin","001D7E":"Cisco-Linksys","484487":"Nokia / HMD","2C4D54":"Mercusys"};
NM.lookupOUI = function(mac){
  var raw=String(mac||"").toUpperCase().replace(/[^0-9A-F]/g,"");
  if(raw.length<6) return {error:NM.tx("Enter at least the first 3 bytes of a MAC address.","MAC ঠিকানার অন্তত প্রথম ৩ বাইট লিখুন।")};
  var oui=raw.slice(0,6), firstByte=parseInt(raw.slice(0,2),16), notes=[];
  if(firstByte&1) notes.push(NM.tx("Multicast bit set — this is a group address, not a device.","মাল্টিকাস্ট বিট সেট — এটি দলগত ঠিকানা, ডিভাইস নয়।"));
  if(firstByte&2) notes.push(NM.tx("Locally-administered bit set — this MAC was assigned by software (phones randomize Wi-Fi MACs like this), so a vendor lookup does not apply.","লোকালি-পরিচালিত বিট সেট — এই MAC সফটওয়্যার দিয়েছে (ফোন এভাবেই Wi-Fi MAC এলোমেলো করে), তাই ভেন্ডর লুকআপ খাটে না।"));
  return {oui:oui, vendor:NM.OUI[oui]||null, notes:notes};
};

/* ---------- A2-1 LOCAL: subnet calculator (#15, pure local computation) ---------- */
NM.subnetCalc = function(ipStr, prefix){
  var parts=String(ipStr||"").trim().split(".");
  if(parts.length!==4) return {error:NM.tx("Enter a valid IPv4 address.","সঠিক IPv4 ঠিকানা লিখুন।")};
  var oct=parts.map(function(p){ return parseInt(p,10); });
  if(oct.some(function(o){ return isNaN(o)||o<0||o>255; })) return {error:NM.tx("Enter a valid IPv4 address.","সঠিক IPv4 ঠিকানা লিখুন।")};
  prefix=parseInt(prefix,10);
  if(isNaN(prefix)||prefix<0||prefix>32) return {error:NM.tx("Prefix must be 0–32.","প্রিফিক্স ০–৩২ হতে হবে।")};
  var ip=((oct[0]<<24)>>>0)+((oct[1]<<16)>>>0)+((oct[2]<<8)>>>0)+(oct[3]>>>0);
  var mask=prefix===0?0:((0xFFFFFFFF<<(32-prefix))>>>0);
  var net=(ip&mask)>>>0, bc=(net|(~mask>>>0))>>>0;
  function fmt(n){ return [(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255].join("."); }
  var hosts=prefix>=31? (prefix===31?2:1) : Math.pow(2,32-prefix)-2;
  return {network:fmt(net), broadcast:fmt(bc), mask:fmt(mask), first:fmt(net+ (prefix>=31?0:1)),
    last:fmt(bc-(prefix>=31?0:1)), hosts:hosts, prefix:prefix,
    wildcard:fmt(~mask>>>0), cidr:fmt(net)+"/"+prefix};
};
/* ---------- A2-1 LOCAL: IPv6 calculator (#16, pure local computation) ---------- */
NM.ipv6Calc = function(prefixStr){
  var p=String(prefixStr||"").trim();
  var m=p.match(/^([0-9a-fA-F:]+)\/(\d{1,3})$/);
  if(!m) return {error:NM.tx("Enter an IPv6 prefix like 2001:db8::/32.","2001:db8::/32-এর মতো IPv6 প্রিফিক্স লিখুন।")};
  var plen=parseInt(m[2],10);
  if(plen<0||plen>128) return {error:NM.tx("Prefix length must be 0–128.","প্রিফিক্সের দৈর্ঘ্য ০–১২৮ হতে হবে।")};
  var addrs=plen>=128?1:Math.pow(2,128-plen);
  var subnets64=plen<=64? Math.pow(2,64-plen):0;
  return {prefix:p, prefixLen:plen, addresses: addrs>=1e21? "≈2^"+(128-plen) : String(addrs),
    slash64Subnets: plen<=64? String(subnets64) : NM.tx("0 — prefix is already longer than /64","০ — প্রিফিক্স ইতিমধ্যে /64-এর চেয়ে লম্বা"),
    hostBits: 128-plen, note:NM.tx("Expanded / compressed forms are a display matter; the counts above are exact for the prefix length.","বিস্তৃত / সংকুচিত রূপ দেখানোর বিষয়; উপরের গণনা প্রিফিক্সের দৈর্ঘ্যের জন্য নিখুঁত।")};
};

/* ---------- shared grades (thresholds disclosed on the card) ---------- */
NM.bufferbloatGrade = function(deltaMs){
  if(deltaMs==null) return null;
  if(deltaMs<30) return "A"; if(deltaMs<60) return "B"; if(deltaMs<100) return "C"; if(deltaMs<150) return "D"; return "F";
};
NM.secHeadersGrade = function(present){
  return present>=5?"A": present>=4?"B": present>=3?"C": present>=2?"D":"F";
};

/* ---------- A2-1 LOCAL: Fix Guide (#2) — content served with the app.
   Matched-step highlighting reads the last diagnostics run (NM.S.diag). ---------- */
NM.FIX_GUIDE = [
{id:"no-conn", key:"noConn", title:"No connection — nothing replies at all",
  bn:"কোনো সংযোগ নেই — কিছুই সাড়া দিচ্ছে না",
  when:"Diagnostics shows: no replies · connection looks down",
  bnWhen:"ডায়াগনস্টিকস দেখায়: কোনো সাড়া নেই · সংযোগ বন্ধ মনে হচ্ছে",
  bnSteps:["রাউটারের দিকে তাকান: পাওয়ার লাইট জ্বলছে কি না, আর ইন্টারনেট/WAN লাইট স্থির আছে কি না দেখুন — লাল বা হলুদ আলো জ্বলতে-নিভতে থাকা চলবে না। লাল আলো মানে লাইনটাই বন্ধ; সরাসরি ৫ নম্বর ধাপে যান।",
  "রাউটার রিস্টার্ট করুন: পাওয়ার খুলে ৩০ সেকেন্ড রাখুন, আবার লাগান, আর আবার সংযোগ পেতে পুরো ২ মিনিট অপেক্ষা করুন।",
  "দেয়ালের সকেট / ONT আর রাউটারের মাঝের কেবল দুই প্রান্তেই খুলে আবার ভালো করে লাগান, যেন প্রতিটি ক্লিক করে বসে।",
  "রাউটার থেকে ল্যাপটপে সরাসরি কেবল দিয়ে পরীক্ষা করুন। এতে কাজ হলে আপনার লাইন ঠিক আছে, সমস্যা Wi-Fi-তে — ব্যর্থ প্রোবের অংশটি দেখুন।",
  "কেবলেও কিছু না হলে সমস্যা আপনার ISP-এর দিকে — তাদের ফোন করুন। Analytics & Reports-এর সেশন রিপোর্টে মাপা প্রমাণ আছে, সেটি বলতে পারেন।"],
  steps:["Look at the router: power light on, and the internet/WAN light steady — not red or blinking amber. A red light means the line itself is down; go straight to step 5.",
  "Restart the router: unplug its power for 30 seconds, plug it back in, and wait a full 2 minutes for it to reconnect.",
  "Reseat the cable between the wall socket / ONT and the router at both ends until each clicks.",
  "Test with a cable straight from the router to a laptop. If that works, your line is fine and the fault is Wi-Fi — see the failed probes entry.",
  "Still nothing on a cable? The fault is on your ISP's side — call them. The session report in Analytics & Reports is measured evidence you can quote."]},
{id:"high-lat", key:"highLat", title:"High latency — ping 150 ms or more",
  bn:"বেশি ল্যাটেন্সি — পিং ১৫০ মিলিসেকেন্ড বা তার বেশি",
  when:"Diagnostics shows: high latency",
  bnWhen:"ডায়াগনস্টিকস দেখায়: বেশি ল্যাটেন্সি",
  bnSteps:["রাউটারের কাছে যান, বা আরও ভালো — একবার কেবল দিয়ে পরীক্ষা করুন। দূরত্ব আর দেয়ালই সবচেয়ে সাধারণ কারণ।",
  "রাউটার রিস্টার্ট করুন (৩০ সেকেন্ড পাওয়ার খুলে রাখুন), তারপর আবার টেস্ট করুন।",
  "অন্য ডিভাইসে ভারী কাজ থামান: বড় ডাউনলোড, ক্লাউড ব্যাকআপ, গেম আপডেট, 4K স্ট্রিম।",
  "Wi-Fi-তে যে ডিভাইস পরীক্ষা করছেন সেটিতে 5 GHz ব্যান্ড ব্যবহার করুন — এটি 2.4 GHz-এর চেয়ে দ্রুত আর কম ভিড়ের।",
  "কেবলে দ্রুত, কিন্তু নির্দিষ্ট সময়ে ধীর? সেটি ব্যস্ত সময়ে ISP-এর ভিড় — সেশন রিপোর্টে সেই ধরণটি দেখা যায়।"],
  steps:["Move closer to the router, or better, test once on a cable — distance and walls are the most common cause.",
  "Restart the router (unplug 30 seconds), then re-test.",
  "Pause heavy traffic on other devices: big downloads, cloud backups, game updates, 4K streams.",
  "On Wi-Fi, prefer the 5 GHz band for the device you are testing — it is faster and less crowded than 2.4 GHz.",
  "Fast on a cable but slow only at certain hours? That is ISP congestion at peak time — the session report shows the pattern."]},
{id:"failed-probes", key:"failedProbes", title:"Failed probes — above 3% of probes failed",
  bn:"ব্যর্থ প্রোব — ৩%-এর বেশি প্রোব ব্যর্থ হয়েছে",
  when:"Diagnostics shows: failed probes",
  bnWhen:"ডায়াগনস্টিকস দেখায়: ব্যর্থ প্রোব",
  bnSteps:["আপনার আর রাউটারের মাঝের প্রতিটি কেবল আর কানেক্টর দেখুন — ঢিলা প্লাগে প্যাকেট হারায়।",
  "একবার কেবল দিয়ে পরীক্ষা করুন। ক্ষতি না থাকলে সমস্যা Wi-Fi-তে। ক্ষতি থাকলে সমস্যা লাইনে; সরাসরি ৫ নম্বর ধাপে যান।",
  "Wi-Fi-এর জন্য: রাউটার সেটিংসে ব্যান্ড (2.4 ↔ 5 GHz) বা চ্যানেল বদলান, আর রাউটারকে মোটা দেয়াল, ধাতু আর মাইক্রোওয়েভ ওভেন থেকে দূরে রাখুন।",
  "সম্ভব হলে রাউটার উঁচুতে আর মাঝখানে রাখুন — এক ঘর কাছে আনলেই অনেক সময় ক্ষতি পুরো ঠিক হয়ে যায়।",
  "কেবলেও ক্ষতি থাকলে সমস্যা আপনার বাড়ির বাইরে — রানের মাপা ক্ষতির সংখ্যাসহ ISP-কে জানান।"],
  steps:["Check every cable and connector between you and the router — a half-seated plug loses packets.",
  "Test once on a cable. Loss gone → it is a Wi-Fi problem. Loss still there → it is the line; skip to step 5.",
  "For Wi-Fi: switch band (2.4 ↔ 5 GHz) or channel in the router settings, and move the router away from thick walls, metal, and microwave ovens.",
  "Move the router higher and more central if you can — one room closer often fixes loss entirely.",
  "Loss on a cable too means the fault is outside your home — report it to your ISP with the measured loss figure from the run."]},
{id:"jitter", key:"jitter", title:"Unstable latency — jitter above 40 ms",
  bn:"অস্থির ল্যাটেন্সি — জিটার ৪০ মিলিসেকেন্ডের বেশি",
  when:"Diagnostics shows: high jitter · calls and games stutter even though speed looks fine",
  bnWhen:"ডায়াগনস্টিকস দেখায়: বেশি জিটার · স্পিড ঠিক থাকলেও কল আর গেম আটকে যায়",
  bnSteps:["সব ডিভাইসে আপলোড থামান: ক্লাউড ফটো ব্যাকআপ, ক্যামেরা আপলোড আর ফাইল সিঙ্ক আপলোড পথ ভরে ফেলে, আর ল্যাটেন্সি ওঠানামা করে।",
  "পরীক্ষার সময় কল আর গেমিংয়ে কেবল ব্যবহার করুন — তারে Wi-Fi জিটার থাকে না, আর এতে সমস্যা কোথায় সেটাও প্রমাণ হয়।",
  "রাউটারে SQM বা QoS (CAKE বা fq_codel) থাকলে চালু করুন — জিটার ঠিক করার এটাই সবচেয়ে ভালো উপায়।",
  "পরীক্ষার ডিভাইসটি 5 GHz-এ আর রাউটারের কাছে রাখুন; ভিড়ের 2.4 GHz ব্যান্ডে জিটার অনেক বেশি হয়।"],
  steps:["Pause uploads on every device: cloud photo backup, camera uploads and file sync saturate the upload path and make latency jump around.",
  "Use a cable for calls and gaming while you test — Wi-Fi jitter disappears on a wire, which also proves where the problem is.",
  "If your router offers SQM or QoS (CAKE or fq_codel), turn it on — it is the single most effective jitter fix.",
  "Keep the testing device on 5 GHz and close to the router; a crowded 2.4 GHz band jitters badly."]},
{id:"slow-dns", key:"slowDns", title:"Slow DNS — name lookups take 300 ms or more",
  bn:"ধীর DNS — নাম খুঁজতে ৩০০ মিলিসেকেন্ড বা তার বেশি লাগে",
  when:"Diagnostics shows: slow DNS · sites pause before they start loading",
  bnWhen:"ডায়াগনস্টিকস দেখায়: ধীর DNS · সাইট লোড হওয়ার আগে থেমে থাকে",
  bnSteps:["আপনার ডিভাইসের DNS বদলে 1.1.1.1 (Cloudflare) বা 8.8.8.8 (Google) করুন — দুটিই ফ্রি, আর ISP-এর রেজলভারের চেয়ে সাধারণত দ্রুত।",
  "Android: Settings → Network & internet → Private DNS → “Private DNS provider hostname” বেছে one.one.one.one লিখুন। অথবা প্রতি নেটওয়ার্কে: Settings → Wi-Fi → আপনার নেটওয়ার্ক → Advanced → IP settings → Static → DNS 1: 1.1.1.1, DNS 2: 8.8.8.8।",
  "iPhone / iPad: Settings → Wi-Fi → আপনার নেটওয়ার্কের পাশে ⓘ চাপুন → Configure DNS → Manual → পুরোনো সার্ভার মুছে 1.1.1.1 আর 8.8.8.8 যোগ করুন।",
  "Windows: Settings → Network & internet → আপনার সংযোগ → DNS server assignment → Edit → Manual → IPv4 চালু করুন → Preferred DNS 1.1.1.1, Alternate 8.8.8.8 → Save।",
  "সব ডিভাইসের জন্য একসাথে ঠিক করতে রাউটারের Internet/WAN বা DHCP সেটিংসে একই DNS দিন (রাউটারে সাইন-ইনের ধাপ নিচের রাউটার অংশে আছে)।"],
  steps:["Change the DNS on your device to 1.1.1.1 (Cloudflare) or 8.8.8.8 (Google) — both are free and usually faster than an ISP resolver.",
  "Android: Settings → Network & internet → Private DNS → choose “Private DNS provider hostname” and enter one.one.one.one. Or per network: Settings → Wi-Fi → your network → Advanced → IP settings → Static → DNS 1: 1.1.1.1, DNS 2: 8.8.8.8.",
  "iPhone / iPad: Settings → Wi-Fi → tap the ⓘ beside your network → Configure DNS → Manual → delete the old servers and add 1.1.1.1 and 8.8.8.8.",
  "Windows: Settings → Network & internet → your connection → DNS server assignment → Edit → Manual → turn IPv4 on → Preferred DNS 1.1.1.1, Alternate 8.8.8.8 → Save.",
  "To fix it for every device at once, set the same DNS in the router's Internet/WAN or DHCP settings (router sign-in steps are in the router entry below)."]},
{id:"bufferbloat", key:"bufferbloat", title:"Bufferbloat — latency spikes while the line is busy",
  bn:"বাফারব্লোট — লাইন ব্যস্ত থাকলে ল্যাটেন্সি হঠাৎ বেড়ে যায়",
  when:"Diagnostics shows: heavy bufferbloat (+150 ms or more under load)",
  bnWhen:"ডায়াগনস্টিকস দেখায়: ভারী বাফারব্লোট (লোডে +১৫০ মিলিসেকেন্ড বা বেশি)",
  bnSteps:["রাউটারে SQM/QoS থাকলে চালু করুন — CAKE বা fq_codel — আর আপনার মাপা ডাউনলোড ও আপলোড স্পিডের প্রায় ৯০–৯৫% করে দিন।",
  "বড় আপলোড সীমিত করুন বা সময় ঠিক করে দিন: কেউ কলে থাকলে ক্লাউড ব্যাকআপ আর ক্যামেরা আপলোডই সাধারণত সমস্যা করে।",
  "তারপর আবার ডায়াগনস্টিকস চালান — SQM কাজ করলে “লোডের সময়” সংখ্যাটি অনেক কমে যাওয়া উচিত।"],
  steps:["Enable SQM/QoS in the router if it offers it — CAKE or fq_codel — and set it to about 90–95% of your measured download and upload speeds.",
  "Cap or schedule the big uploads: cloud backups and camera uploads are the usual trigger while someone is on a call.",
  "Re-run the diagnostics afterwards — the “under load” figure should drop sharply if SQM is working."]},
{id:"low-down", key:"lowDown", title:"Very low download speed — under 5 Mbps",
  bn:"খুব কম ডাউনলোড স্পিড — ৫ Mbps-এর নিচে",
  when:"Diagnostics shows: very low download speed",
  bnWhen:"ডায়াগনস্টিকস দেখায়: খুব কম ডাউনলোড স্পিড",
  bnSteps:["রাউটারে সরাসরি কেবল দিয়ে একবার পরীক্ষা করুন — এক ধাপেই বোঝা যাবে সমস্যা Wi-Fi-তে নাকি লাইনে।",
  "রাউটার আর ONT/মডেম দুটোই রিস্টার্ট করুন (প্রতিটি ৩০ সেকেন্ড পাওয়ার খুলে রাখুন; প্রথমে ONT চালু করুন, তারপর রাউটার)।",
  "তারের ফলাফল আপনার প্ল্যানের স্পিডের সাথে মেলান (স্পিড টেস্ট টুল আপনার প্ল্যান সংরক্ষণ করে আর তুলনা দেখায়)। তারেও প্ল্যানের অনেক নিচে থাকলে সমস্যা লাইনে বা প্ল্যানেই।",
  "ISP-কে প্রমাণ পাঠান: Reports ট্যাব এই সেশনের আসল মাপ থেকে অভিযোগ লিখে দেয়।"],
  steps:["Test once with a cable directly at the router — this separates a Wi-Fi problem from a line problem in one step.",
  "Restart both the router and the ONT/modem (unplug each for 30 seconds; power the ONT up first, then the router).",
  "Compare the wired result with your plan speed (the Speed Test tool stores your plan and shows the comparison). Wired and still far below the plan → the fault is the line or the plan itself.",
  "Send your ISP the evidence: the Reports tab writes a complaint from this session's real measurements."]},
{id:"low-up", key:"lowUp", title:"Low upload speed",
  bn:"কম আপলোড স্পিড",
  when:"Diagnostics shows: upload far below download · calls freeze when you share or send files",
  bnWhen:"ডায়াগনস্টিকস দেখায়: ডাউনলোডের তুলনায় আপলোড অনেক কম · ফাইল পাঠালে কল আটকে যায়",
  bnSteps:["প্রথমে আপনার প্ল্যানের আপলোড সংখ্যাটি দেখুন — অনেক প্ল্যানে আপলোড ডাউনলোডের ভগ্নাংশই হয়, তাই “কম” সংখ্যাটি প্ল্যান হতে পারে, ত্রুটি নয়।",
  "সব ডিভাইসে ক্লাউড সিঙ্ক, ফটো ব্যাকআপ আর ক্যামেরা আপলোড থামিয়ে আবার টেস্ট করুন — আপলোড ডাউনলোডের অনেক আগেই ভরে যায়।",
  "রাউটারে কেবল দিয়ে একবার পরীক্ষা করুন। তবু প্রায় শূন্য থাকলে লাইনের ত্রুটি; মাপা সংখ্যাসহ ISP-কে জানান।",
  "আপলোড গুরুত্বপূর্ণ হলে (স্ট্রিমিং, কল), রাউটারের SQM/QoS একটি ডিভাইসের আপলোডকে অন্যদের ভাগ কেড়ে নিতে দেয় না।"],
  steps:["Check your plan's upload figure first — on many plans upload is a fraction of download by design, so a “low” number may be the plan, not a fault.",
  "Pause cloud sync, photo backup and camera uploads on all devices, then re-test — uploads saturate long before downloads do.",
  "Test once on a cable at the router. Still near zero → line fault; report it to your ISP with the measured figure.",
  "If uploads matter (streaming, calls), SQM/QoS on the router keeps one device's upload from starving everyone else."]},
{id:"service-down", key:"serviceDown", title:"A service is down — but your line is fine",
  bn:"একটি সার্ভিস বন্ধ — কিন্তু আপনার লাইন ঠিক আছে",
  when:"Diagnostics shows: a named service reporting problems, everything else passing",
  bnWhen:"ডায়াগনস্টিকস দেখায়: একটি সার্ভিসে সমস্যা, বাকি সব ঠিক",
  bnSteps:["বাড়িতে মেরামতের কিছু নেই — সমস্যা সার্ভিসের নিজের জায়গায়, আপনার রাউটার বা লাইনে নয়।",
  "“Is It Just Me?” টুলে নিশ্চিত করুন — এটি সার্ভিসগুলোর নিজের অফিসিয়াল স্ট্যাটাস ফিড পড়ে।",
  "সার্ভিস ঠিক হওয়া পর্যন্ত অপেক্ষা করুন, তারপর আবার টেস্ট করুন। সব সার্ভিস একসাথে বন্ধ থাকলে সেটিকে উপরের “কোনো সংযোগ নেই” হিসেবে ধরুন।"],
  steps:["There is nothing to repair at home — the fault is at the service itself, not your router or line.",
  "Confirm it in the “Is It Just Me?” tool, which reads the services' own official status feeds.",
  "Wait for the service to recover, then re-test. If every service fails at once instead, treat it as “no connection” above."]},
{id:"router-admin", key:"routerAdmin", title:"Restarting the router and opening its admin page",
  bn:"রাউটার রিস্টার্ট করা আর অ্যাডমিন পাতা খোলা",
  when:"Several fixes above ask for this · owner only",
  bnWhen:"উপরের অনেক সমাধানে এটি লাগে · শুধু মালিকের জন্য",
  bnSteps:["প্রথমে সাধারণ রিস্টার্ট: রাউটারের পাওয়ার ৩০ সেকেন্ড খুলে রাখুন, আবার লাগান, ২ মিনিট অপেক্ষা করুন। এতেই বেশিরভাগ সমস্যা ঠিক হয়ে যায়।",
  "সেটিংসের জন্য (DNS, Wi-Fi চ্যানেল, SQM): রাউটারে সংযোগ করে ব্রাউজারে http://192.168.0.1 বা http://192.168.1.1 খুলুন — সঠিক ঠিকানা আর ডিফল্ট লগইন রাউটারের স্টিকারে লেখা থাকে। নিচের রাউটার লুকআপ টুলে ৪৪ ব্র্যান্ডের সাধারণ ফ্যাক্টরি ডিফল্ট দেওয়া আছে।",
  "রাউটারের নিজের পাতায় রাউটারের নিজের অ্যাডমিন পাসওয়ার্ড দিয়ে সাইন ইন করুন। শুধু মালিকেরই এটি করা উচিত — এই অ্যাপ সেই পাসওয়ার্ড কখনো চায় না, সংরক্ষণ করে না, বা পাঠায় না।",
  "রিবুট অপশন সাধারণত System, Maintenance বা Administration-এর নিচে থাকে। ফ্যাক্টরি রিসেট এড়িয়ে চলুন, যদি না আপনার ISP সেটিংস জানা থাকে — রিসেটে সেগুলো মুছে যায় আর সংযোগ নিজে থেকে আর ফিরে আসে না।"],
  steps:["Simple restart first: unplug the router's power for 30 seconds, plug it back in, wait 2 minutes. This alone clears most faults.",
  "For settings (DNS, Wi-Fi channel, SQM): connect to the router, then open http://192.168.0.1 or http://192.168.1.1 in a browser — the exact address and default login are printed on the router's sticker. The router lookup tool below lists common factory defaults for 44 brands.",
  "Sign in on the router's own page with the router's own admin password. Only the owner should do this — this app never asks for, stores, or sends that password.",
  "The reboot option is usually under System, Maintenance or Administration. Avoid factory reset unless you know your ISP settings — a reset wipes them and the connection will not come back on its own."]},
{id:"gateway", key:"gateway", title:"Gateway check — why this page can't run it",
  bn:"গেটওয়ে চেক — এই পাতা কেন এটি চালাতে পারে না",
  when:"Diagnostics shows: Gateway / traceroute — UNSUPPORTED",
  bnWhen:"ডায়াগনস্টিকস দেখায়: গেটওয়ে / ট্রেসরুট — UNSUPPORTED",
  bnSteps:["কোনো ওয়েব পাতা আপনার লোকাল নেটওয়ার্কে যেতে পারে না, আর ICMP পাঠাতে পারে না, তাই এটি আপনার গেটওয়ে পিং করতে বা রুট ট্রেস করতে পারে না — সারিটি অনুমান না করে UNSUPPORTED লেখা হয়েছে।",
  "FS AI NetMonitor উইন্ডোজ অ্যাপ আপনার LAN-এ আসল গেটওয়ে চেক, ট্রেসরুট আর MTR চালায়।",
  "এখনই নিজে যাচাই করতে পারেন: উপরের রাউটার রিস্টার্ট কাজ করলে, আর আপনার ডিভাইসগুলো Wi-Fi পেয়ে ঠিকানা পেলে, গেটওয়ে নিজে চালু আছে — বরং Wi-Fi বা লাইনের দিকে তাকান।"],
  steps:["A web page has no access to your local network and cannot send ICMP, so it cannot ping your gateway or trace the route — the row is labelled UNSUPPORTED rather than guessed.",
  "The FS AI NetMonitor Windows app runs the real gateway check, traceroute and MTR on your LAN.",
  "Manual check you can do now: if the router restart above works and your devices pick up the Wi-Fi and get addresses, the gateway itself is alive — look at Wi-Fi or the line instead."]}
];
NM.fixGuideHTML = function(matchedKeys){
  var lang = (window.NMApp && NMApp.lang) || "en";
  var matched = matchedKeys || (NM.S.diag ? NM.S.diag.matchedFixes : []);
  return NM.FIX_GUIDE.map(function(f){
    var isM = matched.indexOf(f.key)>-1;
    var title = lang==="bn" ? f.bn : f.title;
    var when = lang==="bn" ? f.bnWhen : f.when;
    var steps = (lang==="bn" && f.bnSteps) ? f.bnSteps : f.steps;
    return '<div class="fixitem'+(isM?" matched":"")+'" id="fix-'+f.id+'"><h4>'+NM.esc(title)+
      (isM?' <span class="stchip warn">'+(lang==="bn"?"আপনার রানে মিলেছে":"MATCHED BY YOUR RUN")+'</span>':"")+'</h4><span class="when">'+NM.esc(when)+
      '</span><ol class="steps">'+steps.map(function(s){ return "<li>"+NM.esc(s)+"</li>"; }).join("")+"</ol></div>";
  }).join("") + (lang==="bn"
    ? '<div class="authbox"><b>কোনো ওয়েব পাতা আপনার জন্য যা করতে পারে না:</b> আপনার নেটওয়ার্ক অ্যাডাপ্টার রিসেট করা, DNS ক্যাশে খালি করা, IP ঠিকানা নবায়ন করা, বা রাউটার নিজে থেকে রিবুট করা — ব্রাউজারের আপনার সিস্টেম সেটিংস বদলানোর অনুমতি নেই, তাই এখানকার কোনো বোতামই সত্যিকার অর্থে এগুলো করতে পারবে না। FS AI NetMonitor উইন্ডোজ অ্যাপ এগুলো এক ক্লিকে করে; ততদিন উপরের হাতে করা ধাপগুলোই আসল সমাধান।</div>'
    : '<div class="authbox"><b>What no web page can do for you:</b> reset your network adapter, flush the DNS cache, renew your IP address, or reboot the router by itself — a browser has no permission to change your system settings, so no button here could honestly do those. The FS AI NetMonitor Windows app performs them in one click; until then, the manual steps above are the real fix.</div>');
};

/* ================= network helpers (browser fetch only) ================= */
NM.TRACE_URL = "https://speed.cloudflare.com/cdn-cgi/trace";
NM.SPEED_DOWN = "https://speed.cloudflare.com/__down?bytes=";
NM.SPEED_UP = "https://speed.cloudflare.com/__up";
NM.myIpTrace = function(){
  return fetch(NM.TRACE_URL,{cache:"no-store"}).then(function(r){ return r.text(); }).then(function(t){
    var m=t.match(/^ip=(.+)$/m); return m? m[1].trim() : null;
  });
};
/* One HTTPS timing probe. Never labelled ICMP. Timeout 5 s. */
NM.httpsProbe = function(url, timeoutMs){
  timeoutMs = timeoutMs||5000;
  return new Promise(function(resolve){
    var t0=performance.now(), done=false;
    var to=setTimeout(function(){ if(!done){ done=true; resolve(null); } }, timeoutMs);
    fetch(url,{cache:"no-store", mode:"no-cors"}).then(function(){
      if(done) return; done=true; clearTimeout(to); resolve(performance.now()-t0);
    }).catch(function(){
      if(done) return; done=true; clearTimeout(to); resolve(null);
    });
  });
};
/* Timed HTTPS probe batch: returns {ok:[ms], failed:n, total:n}. */
NM.httpsProbeBatch = function(url, n){
  var jobs=[];
  for(var i=0;i<n;i++) jobs.push(NM.httpsProbe(url));
  return Promise.all(jobs).then(function(res){
    var ok=res.filter(function(v){ return v!=null; });
    return {ok:ok, failed:n-ok.length, total:n,
      avg: ok.length? ok.reduce(function(a,b){return a+b;},0)/ok.length : null,
      min: ok.length? Math.min.apply(null,ok):null,
      max: ok.length? Math.max.apply(null,ok):null,
      jitter: ok.length>1? (function(){ var j=0; for(var i=1;i<ok.length;i++) j+=Math.abs(ok[i]-ok[i-1]); return j/(ok.length-1); })() : null};
  });
};
NM.doh = function(name, type, resolver){
  var url;
  if(resolver==="google") url="https://dns.google/resolve?name="+encodeURIComponent(name)+"&type="+encodeURIComponent(type);
  else if(resolver==="quad9") url="https://dns.quad9.net/dns-query?name="+encodeURIComponent(name)+"&type="+encodeURIComponent(type);
  else if(resolver==="adguard") url="https://dns.adguard.com/dns-query?name="+encodeURIComponent(name)+"&type="+encodeURIComponent(type);
  else url="https://cloudflare-dns.com/dns-query?name="+encodeURIComponent(name)+"&type="+encodeURIComponent(type);
  return fetch(url,{headers:{"accept":"application/dns-json"},cache:"no-store"}).then(function(r){
    if(!r.ok) throw new Error("HTTP "+r.status); return r.json();
  });
};
NM.ipInfo = function(ip){
  return fetch("https://ipwho.is/"+encodeURIComponent(ip),{cache:"no-store"}).then(function(r){ return r.json(); });
};
NM.crtsh = function(q){
  return fetch("https://crt.sh/?q="+encodeURIComponent(q)+"&output=json",{cache:"no-store"}).then(function(r){
    if(!r.ok) throw new Error("HTTP "+r.status); return r.json();
  });
};

/* ================= A2-2 group 1: #3 Ping (HTTPS RTT), #7 Speed, #8 Bufferbloat,
   #9 Jitter & Failed Probes, #10 Stability ================= */
NM.runPing = function(host, out){
  host=(host||"cloudflare.com").trim().replace(/^https?:\/\//,"").split("/")[0];
  out.innerHTML='<p class="small">'+NM.tx("Probing ","প্রোব চলছে ")+NM.esc(host)+NM.tx(" ×10 over HTTPS…"," ×১০, HTTPS দিয়ে…")+'</p>';
  var url="https://"+host+"/__down?bytes=1000";
  /* NOTE: probing a host's __down path only works for Cloudflare speed hosts;
     for any other host we time a no-cors fetch of the host root instead. */
  var probeUrl = /cloudflare\.com$/.test(host) ? url : "https://"+host+"/";
  return NM.httpsProbeBatch(probeUrl, 10).then(function(r){
    var truth=NM.makeTruth({method:"https", data_quality:"measured",
      execution_state: r.ok.length? "success":"failed",
      confidence: NM.confidenceFor(r.ok.length, r.ok.length===0),
      error_info: r.ok.length? null : NM.tx("all 10 probes failed or timed out","১০টি প্রোবই ব্যর্থ বা সময় শেষ")});
    if(!r.ok.length){
      out.innerHTML=NM.failHTML(NM.tx("Ping Test (HTTPS RTT) to ","পিং টেস্ট (HTTPS RTT), ")+host+NM.tx(" failed — every probe timed out or was rejected."," ব্যর্থ — প্রতিটি প্রোবের সময় শেষ বা প্রত্যাখ্যাত।"), truth);
    } else {
      out.innerHTML=NM.resultBlock(NM.tx("Ping Test (HTTPS RTT) — ","পিং টেস্ট (HTTPS RTT) — ")+host, NM.tableHTML([
        ["Average (HTTPS RTT)", "<b>"+r.avg.toFixed(1)+" ms</b>"],
        ["Min / Max", r.min.toFixed(1)+" / "+r.max.toFixed(1)+" ms"],
        ["Jitter", (r.jitter==null?NM.tx("null — fewer than 2 samples","null — ২টির কম নমুনা"):r.jitter.toFixed(1)+" ms")],
        ["Failed probes", r.failed+NM.tx(" of "," / ")+r.total+" ("+(100*r.failed/r.total).toFixed(0)+NM.tx("%) — an HTTPS probe-failure share, not IP packet loss","%) — HTTPS প্রোব-ব্যর্থতার হার, IP প্যাকেট লস নয়")],
        ["Note", NM.tx("A browser cannot send ICMP. Real ICMP ping is a separate, agent-owned capability — not an upgrade of this row.","ব্রাউজার ICMP পাঠাতে পারে না। আসল ICMP পিং আলাদা, এজেন্টের ক্ষমতা — এই সারির আপগ্রেড নয়।")]
      ]), truth);
      NM.S.latencies.push({t:Date.now(), avg:r.avg, host:host});
      NM.logResult(NM.tx("Ping (HTTPS RTT) ","পিং (HTTPS RTT) ")+host, NM.tx("avg ","গড় ")+r.avg.toFixed(1)+NM.tx(" ms · failed "," মিলিসেকেন্ড · ব্যর্থ ")+r.failed+"/"+r.total, truth);
    }
    return r;
  }).catch(function(e){
    var truth=NM.makeTruth({method:"https", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
    out.innerHTML=NM.failHTML(NM.tx("Ping Test (HTTPS RTT) to ","পিং টেস্ট (HTTPS RTT), ")+host+NM.tx(" failed ("," ব্যর্থ (")+NM.esc(String(e&&e.message||e))+").", truth);
    return null;
  });
};

/* Speed test: live gauge via callback; light test ~3 s down + ~3 s up;
   full test ~10 s down + 5 s up and can move ~200 MB. Reports actual bytes. */
NM.speedTest = function(mode, gaugeCb, phaseCb){
  var ctl={cancelled:false};
  var downSecs = mode==="full"? 10 : 3, upSecs = mode==="full"? 5 : 3;
  function download(seconds){
    return new Promise(function(resolve){
      var bytes=0, t0=performance.now(), samples=[];
      var size=25000000;
      function chunk(){
        if(ctl.cancelled || (performance.now()-t0)/1000>=seconds){ finish(); return; }
        fetch(NM.SPEED_DOWN+size,{cache:"no-store"}).then(function(r){
          var reader=r.body.getReader();
          (function pump(){
            reader.read().then(function(res){
              if(res.done){ chunk(); return; }
              bytes+=res.value.length;
              var el=(performance.now()-t0)/1000;
              var mbps=bytes*8/el/1e6;
              samples.push(mbps); if(gaugeCb) gaugeCb(mbps);
              if(el>=seconds){ try{ reader.cancel(); }catch(e){} finish(); return; }
              pump();
            }).catch(function(){ finish(); });
          })();
        }).catch(function(){ finish(); });
      }
      function finish(){ resolve({mbps: samples.length? (NM.median(samples.slice(-4))||0) : 0, bytes:bytes, seconds:(performance.now()-t0)/1000}); }
      chunk();
    });
  }
  function upload(seconds){
    return new Promise(function(resolve){
      var bytes=0, t0=performance.now(), samples=[];
      var blob=new Blob([new Uint8Array(1024*1024)]);
      function chunk(){
        if(ctl.cancelled || (performance.now()-t0)/1000>=seconds){ finish(); return; }
        var u0=performance.now();
        fetch(NM.SPEED_UP,{method:"POST", body:blob, cache:"no-store"}).then(function(){
          bytes+=blob.size;
          var el=(performance.now()-t0)/1000;
          var mbps=bytes*8/el/1e6;
          samples.push(mbps); if(gaugeCb) gaugeCb(mbps);
          chunk();
        }).catch(function(){ finish(); });
      }
      function finish(){ resolve({mbps: samples.length? (NM.median(samples.slice(-4))||0) : 0, bytes:bytes, seconds:(performance.now()-t0)/1000}); }
      chunk();
    });
  }
  return {promise:(async function(){
    if(phaseCb) phaseCb("download");
    var down=await download(downSecs);
    if(phaseCb) phaseCb("upload");
    var up=await upload(upSecs);
    if(phaseCb) phaseCb("done");
    return {down:down, up:up, mode:mode, bytesMoved:down.bytes+up.bytes};
  })(), cancel:function(){ ctl.cancelled=true; }};
};

NM.runBufferbloat = async function(out){
  out.innerHTML='<p class="small">'+NM.tx("Measuring idle latency, then latency under load…","আইডল ল্যাটেন্সি, তারপর লোডে ল্যাটেন্সি মাপা হচ্ছে…")+'</p>';
  var idle=await NM.httpsProbeBatch(NM.SPEED_DOWN+"1000", 10);
  var idleAvg = idle.avg;
  /* loaded: stream a download while probing */
  var loadedSamples=[], stop=false;
  var dl=fetch(NM.SPEED_DOWN+"25000000",{cache:"no-store"}).then(function(r){
    var reader=r.body.getReader();
    function pump(){ return reader.read().then(function(res){ if(res.done||stop) return; return pump(); }).catch(function(){}); }
    return pump();
  }).catch(function(){});
  var probes=[];
  for(var i=0;i<6;i++){ probes.push(NM.httpsProbe(NM.SPEED_DOWN+"1000")); await new Promise(function(r){ setTimeout(r,400); }); }
  stop=true; await dl;
  var loaded=await Promise.all(probes);
  var lok=loaded.filter(function(v){ return v!=null; });
  var loadedAvg = lok.length? lok.reduce(function(a,b){return a+b;},0)/lok.length : null;
  var delta = (idleAvg!=null && loadedAvg!=null)? loadedAvg-idleAvg : null;
  var grade = NM.bufferbloatGrade(delta);
  var truth=NM.makeTruth({method:"https", data_quality:"measured",
    execution_state: (idleAvg!=null&&loadedAvg!=null)?"success":"partial",
    confidence: NM.confidenceFor((idle.ok.length||0)+(lok.length||0), idleAvg==null||loadedAvg==null),
    error_info: (idleAvg==null||loadedAvg==null)? NM.tx("idle or loaded latency could not be measured","আইডল বা লোডেড ল্যাটেন্সি মাপা যায়নি") : null});
  out.innerHTML=NM.resultBlock(NM.tx("Bufferbloat Test","বাফারব্লোট টেস্ট"), NM.tableHTML([
    ["Idle latency", idleAvg==null? NM.tx("null — not measured","null — মাপা হয়নি") : "<b>"+idleAvg.toFixed(1)+" ms</b>"],
    ["Loaded latency", loadedAvg==null? NM.tx("null — not measured","null — মাপা হয়নি") : "<b>"+loadedAvg.toFixed(1)+" ms</b>"],
    ["Increase under load", delta==null? NM.tx("null — not measured","null — মাপা হয়নি") : "<b>+"+delta.toFixed(1)+" ms</b>"],
    ["Grade", grade? "<b>"+grade+"</b>"+NM.tx(" — disclosed thresholds: +&lt;30 ms A, &lt;60 B, &lt;100 C, &lt;150 D, else F"," — প্রকাশিত সীমা: +&lt;৩০ মিলিসেকেন্ড A, &lt;৬০ B, &lt;১০০ C, &lt;১৫০ D, নইলে F") : NM.tx("null — not measured","null — মাপা হয়নি")],
    ["Note", NM.tx("A browser test only — never router-level bufferbloat certification.","শুধু ব্রাউজার টেস্ট — কখনো রাউটার-স্তরের বাফারব্লোট সনদ নয়।")]
  ]), truth);
  if(delta!=null) NM.logResult(NM.tx("Bufferbloat","বাফারব্লোট"), NM.tx("idle ","আইডল ")+idleAvg.toFixed(0)+NM.tx(" ms · loaded "," মিলিসেকেন্ড · লোডেড ")+loadedAvg.toFixed(0)+NM.tx(" ms · grade "," মিলিসেকেন্ড · গ্রেড ")+grade, truth);
  return {idle:idleAvg, loaded:loadedAvg, delta:delta, grade:grade};
};

NM.runJitter = function(out){
  out.innerHTML='<p class="small">'+NM.tx("Running 20 HTTPS probes…","২০টি HTTPS প্রোব চলছে…")+'</p>';
  return NM.httpsProbeBatch(NM.SPEED_DOWN+"1000", 20).then(function(r){
    var truth=NM.makeTruth({method:"https", data_quality:"measured",
      execution_state: r.ok.length? "success":"failed",
      confidence: NM.confidenceFor(r.ok.length, r.ok.length===0),
      error_info: r.ok.length? null : NM.tx("all probes failed","সব প্রোব ব্যর্থ")});
    if(!r.ok.length){
      out.innerHTML=NM.failHTML(NM.tx("Jitter & Failed Probes: every probe failed.","জিটার ও ব্যর্থ প্রোব: প্রতিটি প্রোব ব্যর্থ।"), truth);
    } else {
      out.innerHTML=NM.resultBlock(NM.tx("Jitter & Failed Probes","জিটার ও ব্যর্থ প্রোব"), NM.tableHTML([
        ["Jitter", (r.jitter==null?NM.tx("null — fewer than 2 samples","null — ২টির কম নমুনা"):r.jitter.toFixed(1)+" ms")],
        ["Failed probes", "<b>"+r.failed+NM.tx(" of "," / ")+r.total+"</b> ("+(100*r.failed/r.total).toFixed(1)+"%)"],
        ["Average latency", r.avg.toFixed(1)+" ms"],
        ["Plain statement", NM.tx("An HTTPS probe-failure ratio is <b>not</b> IP packet loss. Real packet loss needs ICMP statistics from the agent. Field name: <span class='mono'>failed_probes</span>.","HTTPS প্রোব-ব্যর্থতার অনুপাত IP প্যাকেট লস <b>নয়</b>। আসল প্যাকেট লসে এজেন্টের ICMP পরিসংখ্যান লাগে। ফিল্ডের নাম: <span class='mono'>failed_probes</span>।")]
      ]), truth);
      NM.S.jitters.push({t:Date.now(), jitter:r.jitter, failed:r.failed, total:r.total});
      NM.logResult(NM.tx("Jitter & Failed Probes","জিটার ও ব্যর্থ প্রোব"), NM.tx("jitter ","জিটার ")+(r.jitter||0).toFixed(1)+NM.tx(" ms · failed_probes "," মিলিসেকেন্ড · failed_probes ")+r.failed+"/"+r.total, truth);
    }
    return r;
  });
};

/* #10 Connection Stability — session only. Stops when the tab closes. */
NM.stability = {timer:null, samples:[], drops:0, running:false};
NM.stabilityStart = function(out, chartEl, statEl){
  if(NM.stability.running) return;
  NM.stability.running=true; NM.stability.samples=[]; NM.stability.drops=0;
  var t0=Date.now();
  function tick(){
    NM.httpsProbe(NM.SPEED_DOWN+"1000", 4000).then(function(ms){
      if(!NM.stability.running) return;
      var s={t:Date.now(), ms:ms};
      NM.stability.samples.push(s);
      if(ms==null) NM.stability.drops++;
      if(statEl) statEl.textContent = NM.tx("Samples this session: ","এই সেশনে নমুনা: ")+NM.stability.samples.length+NM.tx(" · failed probes: "," · ব্যর্থ প্রোব: ")+NM.stability.drops+NM.tx(" · running "," · চলছে ")+Math.round((Date.now()-t0)/1000)+NM.tx(" s. Stops when the tab closes."," সেকেন্ড। ট্যাব বন্ধ করলে থেমে যায়।");
      if(chartEl) NM.drawChart(chartEl, NM.stability.samples);
    });
  }
  tick();
  NM.stability.timer=setInterval(tick, 2000);
};
NM.stabilityStop = function(){
  NM.stability.running=false;
  if(NM.stability.timer){ clearInterval(NM.stability.timer); NM.stability.timer=null; }
};
NM.drawChart = function(canvas, samples){
  try{
    var ctx=canvas.getContext("2d"), w=canvas.width, h=canvas.height;
    ctx.clearRect(0,0,w,h);
    var vals=samples.map(function(s){ return s.ms==null? null : s.ms; }).filter(function(v){ return v!=null; });
    if(vals.length<2) return;
    var max=Math.max.apply(null,vals)*1.2||100;
    ctx.strokeStyle="#1C5FD6"; ctx.lineWidth=2; ctx.beginPath();
    samples.forEach(function(s,i){
      if(s.ms==null) return;
      var x=i/(Math.max(1,samples.length-1))*w, y=h-(s.ms/max)*h;
      if(i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
    });
    ctx.stroke();
  }catch(e){}
};
window.addEventListener("beforeunload", function(){ NM.stabilityStop(); });

/* ================= A2-3 group 2: #11 DNS Lookup, #12 Propagation, #13 Reverse DNS,
   #14 IP Lookup, #17 WHOIS/RDAP ================= */
NM.RESOLVERS = ["google","cloudflare","quad9","adguard"];
NM.RESOLVER_LABEL = {google:"Google (dns.google)", cloudflare:"Cloudflare (cloudflare-dns.com)", quad9:"Quad9 (dns.quad9.net)", adguard:"AdGuard (dns.adguard.com)"};
NM.runDns = function(name, type, resolver, out){
  name=(name||"").trim().replace(/^https?:\/\//,"").split("/")[0];
  if(!name){ out.innerHTML='<p class="small">'+NM.tx("Enter a domain first.","প্রথমে একটি ডোমেইন লিখুন।")+'</p>'; return Promise.resolve(null); }
  out.innerHTML='<p class="small">'+NM.tx("Querying ","জিজ্ঞেস করা হচ্ছে ")+NM.esc(NM.RESOLVER_LABEL[resolver]||resolver)+'…</p>';
  var t0=performance.now();
  return NM.doh(name, type, resolver).then(function(j){
    var ms=Math.round(performance.now()-t0);
    var ans=(j.Answer||[]).map(function(a){ return a.type+" "+a.data; });
    var truth=NM.makeTruth({method:"doh", data_quality:"measured", execution_state: j.Status===0? "success":"partial",
      confidence: j.Status===0? "medium":"low",
      error_info: j.Status===0? null : NM.tx("DNS response status ","DNS উত্তরের স্ট্যাটাস ")+j.Status});
    out.innerHTML=NM.resultBlock(NM.tx("DNS Lookup — ","DNS লুকআপ — ")+name+" ("+type+")"+NM.tx(" via "," দিয়ে ")+NM.RESOLVER_LABEL[resolver], NM.tableHTML([
      ["Answers", ans.length? ans.map(NM.esc).join("<br>") : NM.tx("No answers returned","কোনো উত্তর আসেনি")],
      ["Query time", ms+" ms"],
      ["Response status", String(j.Status)]
    ]), truth);
    NM.logResult(NM.tx("DNS Lookup ","DNS লুকআপ ")+name, (ans.length? ans[0] : NM.tx("no answer","উত্তর নেই"))+" · "+ms+" ms", truth);
    return j;
  }).catch(function(e){
    var truth=NM.makeTruth({method:"doh", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
    out.innerHTML=NM.failHTML(NM.tx("DNS lookup failed (","DNS লুকআপ ব্যর্থ (")+NM.esc(String(e&&e.message||e))+").", truth);
    return null;
  });
};
NM.runPropagation = function(name, out){
  name=(name||"").trim().replace(/^https?:\/\//,"").split("/")[0];
  if(!name){ out.innerHTML='<p class="small">'+NM.tx("Enter a domain first.","প্রথমে একটি ডোমেইন লিখুন।")+'</p>'; return Promise.resolve(null); }
  out.innerHTML='<p class="small">'+NM.tx("Asking all four resolvers…","চারটি রেজলভারকেই জিজ্ঞেস করা হচ্ছে…")+'</p>';
  return Promise.all(NM.RESOLVERS.map(function(r){
    return NM.doh(name,"A",r).then(function(j){
      var ans=(j.Answer||[]).filter(function(a){ return a.type===1; }).map(function(a){ return a.data; }).sort();
      return {resolver:r, answers:ans, state:"ok"};
    }).catch(function(e){ return {resolver:r, answers:[], state:"failed", err:String(e&&e.message||e)}; });
  })).then(function(res){
    var ok=res.filter(function(x){ return x.state==="ok"; });
    var sets=ok.map(function(x){ return x.answers.join(","); });
    var agree = sets.length>1 && sets.every(function(s){ return s===sets[0]; });
    var truth=NM.makeTruth({method:"doh", data_quality: ok.length===4? "measured":"partial",
      execution_state: ok.length===4? "success":"partial",
      confidence: ok.length>=2? "medium":"low",
      error_info: ok.length===4? null : (4-ok.length)+NM.tx(" of 4 resolvers did not answer"," / ৪ রেজলভার উত্তর দেয়নি")});
    var rows=res.map(function(x){
      return [NM.RESOLVER_LABEL[x.resolver], x.state==="ok"? (x.answers.length? x.answers.map(NM.esc).join("<br>") : NM.tx("No A records","কোনো A রেকর্ড নেই")) : NM.tx("No answer — ","উত্তর নেই — ")+NM.esc(x.err||NM.tx("failed","ব্যর্থ"))];
    });
    rows.push(["Agreement", agree? NM.tx("All answering resolvers agree.","উত্তর দেওয়া সব রেজলভার একমত।") : NM.tx("Resolvers disagree or some did not answer.","রেজলভাররা একমত নয় বা কেউ উত্তর দেয়নি।")]);
    rows.push(["Plain statement", NM.tx("A comparison across four resolvers is <b>not</b> a global propagation proof.","চারটি রেজলভারের তুলনা বৈশ্বিক প্রোপাগেশনের প্রমাণ <b>নয়</b>।")]);
    out.innerHTML=NM.resultBlock(NM.tx("DNS Propagation — ","DNS প্রোপাগেশন — ")+name, NM.tableHTML(rows), truth);
    NM.logResult(NM.tx("DNS Propagation ","DNS প্রোপাগেশন ")+name, (agree?NM.tx("agree","একমত"):NM.tx("differ","আলাদা"))+" · "+ok.length+NM.tx("/4 resolvers answered","/৪ রেজলভার উত্তর দিয়েছে"), truth);
    return res;
  });
};
NM.runRdns = function(ip, out){
  ip=(ip||"").trim();
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(ip)){ out.innerHTML='<p class="small">'+NM.tx("Enter an IPv4 address.","একটি IPv4 ঠিকানা লিখুন।")+'</p>'; return Promise.resolve(null); }
  var arpa=ip.split(".").reverse().join(".")+".in-addr.arpa";
  out.innerHTML='<p class="small">'+NM.tx("Querying PTR for ","PTR জিজ্ঞেস করা হচ্ছে ")+NM.esc(ip)+'…</p>';
  return NM.doh(arpa,"PTR","google").then(function(j){
    var ans=(j.Answer||[]).map(function(a){ return a.data; });
    var truth=NM.makeTruth({method:"doh", data_quality:"measured", execution_state: j.Status===0? "success":"partial",
      confidence: ans.length? "medium":"low", error_info: j.Status===0? null : NM.tx("DNS response status ","DNS উত্তরের স্ট্যাটাস ")+j.Status});
    out.innerHTML=NM.resultBlock(NM.tx("Reverse DNS — ","রিভার্স DNS — ")+ip, NM.tableHTML([
      ["PTR", ans.length? ans.map(NM.esc).join("<br>") : NM.tx("No PTR record found","কোনো PTR রেকর্ড পাওয়া যায়নি")],
      ["Response status", String(j.Status)]
    ]), truth);
    NM.logResult(NM.tx("Reverse DNS ","রিভার্স DNS ")+ip, ans.length? ans[0] : NM.tx("no PTR","PTR নেই"), truth);
    return j;
  }).catch(function(e){
    var truth=NM.makeTruth({method:"doh", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
    out.innerHTML=NM.failHTML(NM.tx("Reverse DNS failed (","রিভার্স DNS ব্যর্থ (")+NM.esc(String(e&&e.message||e))+").", truth);
    return null;
  });
};
NM.runIpLookup = function(ip, out){
  out.innerHTML='<p class="small">'+NM.tx("Looking up…","খোঁজা হচ্ছে…")+'</p>';
  var p = ip? Promise.resolve(ip) : NM.myIpTrace();
  return p.then(function(addr){
    if(!addr) throw new Error(NM.tx("could not read your IP from Cloudflare trace","Cloudflare trace থেকে আপনার IP পড়া যায়নি"));
    return NM.ipInfo(addr).then(function(j){
      if(!j || j.success===false) throw new Error((j&&j.message)||NM.tx("lookup failed","লুকআপ ব্যর্থ"));
      var c=j.connection||{};
      var truth=NM.makeTruth({method:"https", data_quality:"measured", execution_state:"success", confidence:"medium", error_info:null});
      out.innerHTML=NM.resultBlock(NM.tx("IP Lookup — ","IP লুকআপ — ")+j.ip, NM.tableHTML([
        ["IP", '<span class="mono">'+NM.esc(j.ip)+"</span> ("+NM.esc(j.type||"")+ (ip? "" : NM.tx(" — your public IP as seen by ipwho.is"," — ipwho.is-এর চোখে আপনার পাবলিক IP"))+")"],
        ["Approx. location", NM.esc([j.city,j.region,j.country].filter(Boolean).join(", "))+NM.tx(" — approximate, ISP/city level, never precise"," — আনুমানিক, ISP/শহর স্তরের, কখনো নিখুঁত নয়")],
        ["ISP", NM.esc(c.isp||"—")],
        ["ASN / Org", NM.esc(((c.asn? "AS"+c.asn+" · ":"")+(c.org||""))||"—")],
        ["Timezone", NM.esc((j.timezone&&j.timezone.id)||"—")]
      ]), truth);
      NM.logResult(NM.tx("IP lookup ","IP লুকআপ ")+j.ip, (c.isp||"")+" · "+(j.country||""), truth);
      return j;
    });
  }).catch(function(e){
    var truth=NM.makeTruth({method:"https", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
    out.innerHTML=NM.failHTML(NM.tx("IP lookup failed (","IP লুকআপ ব্যর্থ (")+NM.esc(String(e&&e.message||e))+").", truth);
    return null;
  });
};
NM.runWhois = function(q, out){
  q=(q||"").trim().replace(/^https?:\/\//,"").split("/")[0];
  if(!q){ out.innerHTML='<p class="small">'+NM.tx("Enter a domain or IP first.","প্রথমে একটি ডোমেইন বা IP লিখুন।")+'</p>'; return Promise.resolve(null); }
  var isIp=/^\d+\.\d+\.\d+\.\d+$/.test(q);
  var url="https://rdap.org/"+(isIp?"ip/":"domain/")+encodeURIComponent(q);
  out.innerHTML='<p class="small">'+NM.tx("Querying the RDAP registry…","RDAP রেজিস্ট্রিকে জিজ্ঞেস করা হচ্ছে…")+'</p>';
  return fetch(url,{cache:"no-store", headers:{"accept":"application/rdap+json, application/json"}}).then(function(r){
    if(!r.ok) throw new Error("HTTP "+r.status); return r.json();
  }).then(function(j){
    var rows=[["Name", '<span class="mono">'+NM.esc(j.ldhName||j.name||q)+"</span>"]];
    if(j.status) rows.push(["Status", NM.esc(j.status.join(", "))]);
    var ent=(j.entities||[]).map(function(e){ return (e.vcardArray&&e.vcardArray[1]||[]).filter(function(v){ return v[0]==="fn"; }).map(function(v){ return v[3]; }).join(", "); }).filter(Boolean);
    if(ent.length) rows.push(["Entities", NM.esc(ent.join("; "))]);
    var evs=(j.events||[]).filter(function(e){ return /registration|expiration|last changed/i.test(e.eventAction||""); })
      .map(function(e){ return e.eventAction+": "+(e.eventDate||""); });
    if(evs.length) rows.push(["Dates", NM.esc(evs.join(" · "))]);
    var truth=NM.makeTruth({method:"rdap", data_quality:"measured", execution_state:"success", confidence:"medium", error_info:null});
    out.innerHTML=NM.resultBlock(NM.tx("WHOIS / ASN — ","WHOIS / ASN — ")+q, NM.tableHTML(rows), truth);
    NM.logResult("WHOIS/RDAP "+q, (j.ldhName||j.name||q), truth);
    return j;
  }).catch(function(e){
    var truth=NM.makeTruth({method:"rdap", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
    out.innerHTML=NM.failHTML(NM.tx("RDAP lookup failed (","RDAP লুকআপ ব্যর্থ (")+NM.esc(String(e&&e.message||e))+NM.tx("). The registry may rate-limit or block this query — nothing was filled in.","। রেজিস্ট্রি এই কোয়েরিতে রেট-সীমা দিতে বা আটকাতে পারে — কিছু ভরে দেওয়া হয়নি।"), truth);
    return null;
  });
};

/* ================= A2-4 group 3: #31 WebRTC Leak, #32 IPv6, #33 Blacklist,
   #34 Security Headers, #35 Subdomain Discovery ================= */
NM.runWebrtc = function(out){
  out.innerHTML='<p class="small">'+NM.tx("Gathering ICE candidates — your IPs are sent to a Google STUN server (stun.l.google.com:19302) only because you clicked Run.","ICE প্রার্থী সংগ্রহ হচ্ছে — আপনার IP Google STUN সার্ভারে যায় (stun.l.google.com:19302) শুধু আপনি চালান বোতামে ক্লিক করেছেন বলে।")+'</p>';
  return new Promise(function(resolve){
    var ips={}, done=false;
    var pc;
    try{
      pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"}]});
    }catch(e){
      var truth0=NM.makeTruth({method:"webrtc-ice", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
      out.innerHTML=NM.failHTML(NM.tx("WebRTC is not available in this browser.","এই ব্রাউজারে WebRTC নেই।"), truth0); resolve(null); return;
    }
    pc.onicecandidate=function(e){
      if(e.candidate){
        var m=/([0-9]{1,3}(\.[0-9]{1,3}){3}|[a-fA-F0-9:]+)/.exec(e.candidate.candidate);
        if(m) ips[m[1]]=e.candidate.type||"candidate";
      }
    };
    pc.createDataChannel("nm");
    pc.createOffer().then(function(o){ return pc.setLocalDescription(o); }).catch(function(){});
    setTimeout(function(){
      if(done) return; done=true;
      try{ pc.close(); }catch(e){}
      var list=Object.keys(ips);
      var truth=NM.makeTruth({method:"webrtc-ice", data_quality:"measured", execution_state:"success", confidence:"medium", error_info:null});
      var rows=[["IPs seen by the STUN server", list.length? list.map(function(ip){ return '<span class="mono">'+NM.esc(ip)+"</span> ("+NM.esc(ips[ip])+")"; }).join("<br>") : NM.tx("None gathered — no leak observed in this run","কিছু সংগ্রহ হয়নি — এই রানে কোনো লিক দেখা যায়নি")],
        ["Disclosure", NM.tx("Gathered IPs went to a Google STUN server (stun.l.google.com:19302), only after you clicked Run. A VPN that leaks shows your real IP here.","সংগ্রহ করা IP Google STUN সার্ভারে গেছে (stun.l.google.com:19302), শুধু আপনি চালান বোতামে ক্লিক করার পর। লিক করা VPN এখানে আপনার আসল IP দেখায়।")]];
      out.innerHTML=NM.resultBlock(NM.tx("WebRTC Leak Test","WebRTC লিক টেস্ট"), NM.tableHTML(rows), truth);
      NM.logResult(NM.tx("WebRTC Leak Test","WebRTC লিক টেস্ট"), list.length? list.join(", ") : NM.tx("no IPs gathered","কোনো IP সংগ্রহ হয়নি"), truth);
      resolve(list);
    }, 5000);
  });
};
NM.runIpv6 = async function(out){
  out.innerHTML='<p class="small">'+NM.tx("Checking IPv6 reachability…","IPv6 পৌঁছায় কি না চেক হচ্ছে…")+'</p>';
  var v6=false, v4ip=null, v6ip=null;
  try{
    await fetch("https://ipv6.google.com/generate_204",{mode:"no-cors", cache:"no-store"});
    v6=true;
  }catch(e){ v6=false; }
  try{
    var t=await fetch(NM.TRACE_URL,{cache:"no-store"}).then(function(r){ return r.text(); });
    var m=t.match(/^ip=(.+)$/m); if(m){ var ip=m[1].trim(); if(ip.indexOf(":")>-1) v6ip=ip; else v4ip=ip; }
  }catch(e){}
  var truth=NM.makeTruth({method:"https", data_quality:"measured", execution_state:"success",
    confidence:"medium", error_info:null});
  out.innerHTML=NM.resultBlock(NM.tx("IPv6 Connectivity & Leak Test","IPv6 সংযোগ ও লিক টেস্ট"), NM.tableHTML([
    ["IPv6 reachable", v6? NM.tx("<b>Yes</b> — https://ipv6.google.com/generate_204 answered","<b>হ্যাঁ</b> — https://ipv6.google.com/generate_204 উত্তর দিয়েছে") : NM.tx("<b>No</b> — the IPv6 test endpoint did not answer from this browser","<b>না</b> — IPv6 টেস্ট প্রান্ত এই ব্রাউজার থেকে উত্তর দেয়নি")],
    ["Your IP (Cloudflare trace)", NM.esc(v6ip||v4ip||NM.tx("not read","পড়া হয়নি"))+(v6ip?NM.tx(" — IPv6 address"," — IPv6 ঠিকানা"):NM.tx(" — IPv4 address"," — IPv4 ঠিকানা"))],
    ["Leak note", v6? NM.tx("IPv6 is active. If a VPN is in use, confirm its IPv6 address matches the VPN — a different IPv6 here is a leak.","IPv6 সক্রিয়। VPN ব্যবহার হলে নিশ্চিত করুন এর IPv6 ঠিকানা VPN-এর সাথে মেলে — এখানে আলাদা IPv6 মানেই লিক।") : NM.tx("No IPv6 connectivity detected, so there is nothing to leak over IPv6 in this session.","কোনো IPv6 সংযোগ ধরা পড়েনি, তাই এই সেশনে IPv6 দিয়ে লিক হওয়ার কিছু নেই।")]
  ]), truth);
  NM.logResult(NM.tx("IPv6 Connectivity","IPv6 সংযোগ"), v6? NM.tx("IPv6 reachable","IPv6 পৌঁছায়") : NM.tx("no IPv6","IPv6 নেই"), truth);
  return {v6:v6};
};
NM.runBlacklist = function(ip, out){
  out.innerHTML='<p class="small">'+NM.tx("Checking Spamhaus Zen and SpamCop…","Spamhaus Zen আর SpamCop চেক হচ্ছে…")+'</p>';
  var p = ip? Promise.resolve(ip) : NM.myIpTrace();
  return p.then(function(addr){
    if(!addr) throw new Error(NM.tx("could not read your IP from Cloudflare trace","Cloudflare trace থেকে আপনার IP পড়া যায়নি"));
    var parts=(addr||"").split(".");
    if(parts.length!==4) throw new Error(NM.tx("IPv4 address needed for DNSBL checks","DNSBL চেকে IPv4 ঠিকানা লাগবে"));
    var rev=parts.slice().reverse().join(".");
    var lists=[["Spamhaus Zen","zen.spamhaus.org"],["SpamCop","bl.spamcop.net"]];
    return Promise.all(lists.map(function(L){
      return NM.doh(rev+"."+L[1],"A","google").then(function(j){
        var ans=(j.Answer||[]).filter(function(a){ return a.type===1; });
        var codes=ans.map(function(a){ return a.data; });
        var blocked=codes.some(function(c){ return c.indexOf("127.255.255")===0; });
        return [L[0], blocked? NM.tx("List would not answer via a public resolver — inconclusive, not “clean”","তালিকা পাবলিক রেজলভার দিয়ে উত্তর দেবে না — অনিশ্চিত, “পরিষ্কার” নয়") : codes.length? NM.tx("<b>LISTED</b> (","<b>তালিকাভুক্ত</b> (")+codes.join(", ")+")" : NM.tx("Not listed","তালিকায় নেই")];
      }).catch(function(){ return [L[0], NM.tx("Query failed — inconclusive","কোয়েরি ব্যর্থ — অনিশ্চিত")]; });
    })).then(function(rows){
      var truth=NM.makeTruth({method:"doh", data_quality:"measured", execution_state:"success", confidence:"low",
        error_info:null});
      var table=[["IP", '<span class="mono">'+NM.esc(addr)+"</span>"]].concat(rows.map(function(r){ return [r[0], r[1]]; }));
      table.push(["Plain statement", NM.tx("“Not listed” means these two lists only — no page can check every blacklist in existence. Absence from the checked lists is not proof of good reputation. A resolver-blocked result is inconclusive, never “clean”.","“তালিকায় নেই” মানে শুধু এই দুটি তালিকা — কোনো পাতাই পৃথিবীর সব ব্ল্যাকলিস্ট চেক করতে পারে না। চেক করা তালিকায় না থাকা ভালো খ্যাতির প্রমাণ নয়। রেজলভারে আটকানো ফলাফল অনিশ্চিত, কখনো “পরিষ্কার” নয়।")]);
      out.innerHTML=NM.resultBlock(NM.tx("IP Blacklist & Reputation Check","IP ব্ল্যাকলিস্ট ও খ্যাতি চেক"), NM.tableHTML(table), truth);
      NM.logResult(NM.tx("Blacklist ","ব্ল্যাকলিস্ট ")+addr, rows.map(function(r){ return r[0]+": "+((r[1].indexOf("LISTED")>-1||r[1].indexOf("তালিকাভুক্ত")>-1)?NM.tx("LISTED","তালিকাভুক্ত"):NM.tx("not listed/inconclusive","তালিকায় নেই/অনিশ্চিত")); }).join(" · "), truth);
      return rows;
    });
  }).catch(function(e){
    var truth=NM.makeTruth({method:"doh", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
    out.innerHTML=NM.failHTML(NM.tx("Blacklist check failed (","ব্ল্যাকলিস্ট চেক ব্যর্থ (")+NM.esc(String(e&&e.message||e))+").", truth);
    return null;
  });
};
NM.runSecHeaders = function(url, out){
  if(!/^https?:\/\//.test(url)) url="https://"+url;
  out.innerHTML='<p class="small">'+NM.tx("Fetching and grading…","আনা হচ্ছে আর গ্রেড দেওয়া হচ্ছে…")+'</p>';
  return fetch(url,{cache:"no-store"}).then(function(res){
    var h={}; res.headers.forEach(function(v,k){ h[k.toLowerCase()]=v; });
    var want=[["strict-transport-security","HSTS"],["content-security-policy","Content-Security-Policy"],["x-frame-options","X-Frame-Options / frame-ancestors"],["x-content-type-options","X-Content-Type-Options"],["referrer-policy","Referrer-Policy"],["permissions-policy","Permissions-Policy"]];
    var present=0;
    var rows=want.map(function(w){
      var has=!!h[w[0]] || (w[0]==="x-frame-options" && h["content-security-policy"] && h["content-security-policy"].indexOf("frame-ancestors")>-1);
      if(has) present++;
      return [w[1], has? '<span class="stchip pass">'+NM.tx("PRESENT","আছে")+'</span>' : '<span class="stchip fail">'+NM.tx("MISSING","নেই")+'</span>'];
    });
    rows.unshift(["Site", '<span class="mono">'+NM.esc(url)+"</span>"+NM.tx(" · status "," · স্ট্যাটাস ")+res.status]);
    var grade=NM.secHeadersGrade(present);
    var truth=NM.makeTruth({method:"https", data_quality:"measured", execution_state:"success", confidence:"medium", error_info:null});
    out.innerHTML=NM.resultBlock(NM.tx("Security Headers — ","সিকিউরিটি হেডার — ")+url, NM.tableHTML(rows), truth) +
      NM.verdictHTML(present>=4?"ok":present>=2?"warn":"bad",
        NM.tx("Grade <b>","গ্রেড <b>")+grade+NM.tx("</b> — ","</b> — ")+present+NM.tx(" of 6 key headers present, read from the real response. The grade is a count of 6 headers, labelled as such — it is not a full security audit."," / ৬টি মূল হেডার আছে, আসল উত্তর থেকে পড়া। গ্রেড ৬টি হেডারের গণনা, সেভাবেই লেবেল দেওয়া — এটি সম্পূর্ণ সিকিউরিটি অডিট নয়।"));
    NM.logResult(NM.tx("Security headers ","সিকিউরিটি হেডার ")+url, NM.tx("grade ","গ্রেড ")+grade+" ("+present+"/6)", truth);
    return {grade:grade, present:present};
  }).catch(function(){
    var truth=NM.makeTruth({method:"https", execution_state:"blocked", confidence:"none", error_info:NM.tx("CORS or network failure — headers not readable from a browser","CORS বা নেটওয়ার্ক ব্যর্থতা — ব্রাউজার থেকে হেডার পড়া যায় না")});
    out.innerHTML=NM.failHTML(NM.tx("This site's CORS policy hides its headers from browsers, so no honest grade can be given here. The production backend fetches server-side and grades any site.","এই সাইটের CORS নীতি ব্রাউজার থেকে এর হেডার লুকায়, তাই এখানে সৎ গ্রেড দেওয়া যায় না। প্রোডাকশন ব্যাকএন্ড সার্ভার-সাইডে আনে আর যেকোনো সাইট গ্রেড করে।"), truth);
    return null;
  });
};
NM.runSubdomain = function(domain, authed, out){
  if(!authed){
    out.innerHTML='<p class="small">'+NM.tx("Tick the authorization box first — subdomain discovery runs only on domains you own or are permitted to enumerate.","প্রথমে অনুমোদনের বাক্সে টিক দিন — সাবডোমেইন আবিষ্কার শুধু আপনার মালিকানাধীন বা গণনার অনুমতি থাকা ডোমেইনে চলে।")+'</p>';
    return Promise.resolve(null);
  }
  var d=(domain||"").trim().replace(/^https?:\/\//,"").split("/")[0];
  if(!d){ out.innerHTML='<p class="small">'+NM.tx("Enter a domain first.","প্রথমে একটি ডোমেইন লিখুন।")+'</p>'; return Promise.resolve(null); }
  out.innerHTML='<p class="small">'+NM.tx("Reading public Certificate Transparency logs via crt.sh…","crt.sh দিয়ে পাবলিক Certificate Transparency লগ পড়া হচ্ছে…")+'</p>';
  return NM.crtsh("%."+d).then(function(list){
    var names={};
    (list||[]).forEach(function(c){
      String(c.name_value||"").split("\n").forEach(function(n){
        n=n.trim().toLowerCase();
        if(n && n.slice(-(d.length+1))==="."+d && n.indexOf("*")!==0) names[n]=1;
      });
    });
    var arr=Object.keys(names).sort();
    var shown=arr.slice(0,60);
    var truth=NM.makeTruth({method:"ct_log", data_quality:"measured", execution_state:"success",
      confidence: arr.length? "medium":"low", error_info:null});
    if(!arr.length){
      out.innerHTML='<p class="small">'+NM.tx("No subdomains appear on public certificates for ","পাবলিক সার্টিফিকেটে কোনো সাবডোমেইন নেই: ")+NM.esc(d)+'.</p>'+NM.truthHTML(truth);
    } else {
      out.innerHTML=NM.resultBlock(NM.tx("Subdomain Discovery — ","সাবডোমেইন আবিষ্কার — ")+d, NM.tableHTML([
        ["Found", "<b>"+arr.length+"</b>"+NM.tx(" subdomain(s) visible in public CT logs","টি সাবডোমেইন পাবলিক CT লগে দেখা যায়")+(arr.length>60? NM.tx(" — showing the first 60 (cap)"," — প্রথম ৬০টি দেখানো হচ্ছে (সীমা)"):"")],
        ["Names", shown.map(NM.esc).join("<br>")],
        ["Plain statement", NM.tx("CT-log discovery is not complete subdomain enumeration — subdomains with no public certificate do not appear here.","CT-লগ আবিষ্কার সম্পূর্ণ সাবডোমেইন গণনা নয় — পাবলিক সার্টিফিকেট ছাড়া সাবডোমেইন এখানে আসে না।")]
      ]), truth);
    }
    NM.logResult(NM.tx("Subdomain Discovery ","সাবডোমেইন আবিষ্কার ")+d, arr.length+NM.tx(" found (cap 60)"," পাওয়া গেছে (সীমা ৬০)"), truth);
    return arr;
  }).catch(function(e){
    var truth=NM.makeTruth({method:"ct_log", execution_state:"failed", confidence:"none", error_info:String(e&&e.message||e)});
    out.innerHTML=NM.failHTML(NM.tx("crt.sh is busy or unreachable right now (","crt.sh এখন ব্যস্ত বা পৌঁছানো যাচ্ছে না (")+NM.esc(String(e&&e.message||e))+").", truth);
    return null;
  });
};

/* ================= A2-5 group 4: #39 Global Testing, #40 Multi-location
   Availability, #41 Is It Just Me? ================= */
NM.GLOBAL_LOCATIONS = [{country:"US"},{country:"GB"},{country:"DE"},{country:"SG"},{country:"IN"},{country:"BR"}];
NM.globalping = function(type, target, out){
  out.innerHTML='<p class="small">'+NM.tx("Asking Globalping for probes… (free public network — a measurement can take up to ~30 s)","Globalping-কে প্রোবের জন্য বলা হচ্ছে… (ফ্রি পাবলিক নেটওয়ার্ক — মাপে ~৩০ সেকেন্ড পর্যন্ত লাগতে পারে)")+'</p>';
  var body={type:type, target:target, locations:NM.GLOBAL_LOCATIONS, limit:6,
    measurementOptions: type==="ping"? {packets:3} : {}};
  return fetch("https://api.globalping.io/v1/measurements",{method:"POST",
    headers:{"content-type":"application/json"}, body:JSON.stringify(body)}).then(function(res){
    if(!res.ok) return res.json().then(function(j){ throw {status:res.status, msg:(j&&j.error&&j.error.message)||("HTTP "+res.status)}; })
      .catch(function(e){ if(e&&e.status) throw e; throw {status:res.status, msg:"HTTP "+res.status}; });
    return res.json();
  }).then(function(j){
    var id=j.id;
    return new Promise(function(resolve, reject){
      var tries=0;
      (function poll(){
        tries++;
        fetch("https://api.globalping.io/v1/measurements/"+id,{cache:"no-store"}).then(function(r){ return r.json(); }).then(function(m){
          if(m.status==="finished" || m.status==="failed"){ resolve(m); return; }
          if(tries>15){ resolve(m); return; }
          setTimeout(poll, 2000);
        }).catch(reject);
      })();
    });
  }).then(function(m){
    var results=(m.results||[]);
    var ok=results.filter(function(r){ return r.result && r.result.status==="finished"; });
    var truth=NM.makeTruth({method:"globalping", source:"external-probe", execution_location:"Globalping probe network",
      data_quality: ok.length? "measured":"partial",
      execution_state: ok.length? (ok.length===results.length? "success":"partial") : "unavailable",
      confidence: ok.length>=3? "medium":"low",
      error_info: ok.length? null : NM.tx("no probe returned a result","কোনো প্রোব ফলাফল ফেরত দেয়নি")});
    if(!ok.length){
      out.innerHTML='<p class="small">'+NM.tx("Global test returned nothing — <b>Unavailable</b>. No map was drawn from nothing. Try again later; the free tier is rate-limited (~250 tests/hour).","গ্লোবাল টেস্ট কিছুই ফেরত দেয়নি — <b>পাওয়া যায়নি</b>। শূন্য থেকে কোনো মানচিত্র আঁকা হয়নি। পরে আবার চেষ্টা করুন; ফ্রি টিয়ারে রেট-সীমা আছে (ঘণ্টায় ~২৫০ টেস্ট)।")+'</p>'+NM.truthHTML(truth);
      return {results:results, truth:truth};
    }
    var rows=ok.map(function(r){
      var res=r.result||{}, probe=r.probe||{};
      var val = type==="ping"? ((res.stats&&res.stats.avg!=null)? res.stats.avg.toFixed(1)+NM.tx(" ms avg"," মিলিসেকেন্ড গড়") : NM.tx("no stats","পরিসংখ্যান নেই"))
        : type==="http"? ("HTTP "+(res.status||"?")+" · "+(res.timings&&res.timings.total!=null? res.timings.total.toFixed(0)+" ms":"?"))
        : type==="dns"? ((res.answers||[]).map(function(a){ return a.value; }).join(", ")||NM.tx("no answers","উত্তর নেই"))
        : ((res.hops||[]).length+NM.tx(" hops"," হপ"));
      return [(probe.city||"")+", "+(probe.country||"")+" ("+(probe.network||probe.asn||"")+")", NM.esc(val)];
    });
    out.innerHTML=NM.resultBlock(NM.tx("Global Testing — ","গ্লোবাল টেস্টিং — ")+type+" "+target, NM.tableHTML(rows)+
      '<p class="small">'+NM.tx("Probe-map node positions are illustrative — the values above are the probes’ own, measured from where they are. Globalping is the External Probe path only; the Cloud Probe does not pretend to be in another region.","প্রোব-মানচিত্রের নোডের অবস্থান দৃষ্টান্তমূলক — উপরের মান প্রোবগুলোর নিজের, তারা যেখানে আছে সেখান থেকে মাপা। Globalping শুধু External Probe পথ; Cloud Probe অন্য অঞ্চলে থাকার ভান করে না।")+'</p>', truth);
    NM.logResult(NM.tx("Global ","গ্লোবাল ")+type+" "+target, ok.length+"/"+results.length+NM.tx(" probes answered"," প্রোব উত্তর দিয়েছে"), truth);
    return {results:results, truth:truth};
  }).catch(function(e){
    var status=e&&e.status, msg=e&&e.msg||String(e&&e.message||e);
    if(status===429){
      var t429=NM.makeTruth({method:"globalping", source:"external-probe", execution_location:"Globalping probe network",
        execution_state:"rate_limited", confidence:"none", error_info:"HTTP 429 from api.globalping.io"});
      out.innerHTML='<p class="small"><b>'+NM.tx("RATE LIMITED","রেট সীমিত")+'</b>'+NM.tx(" — Globalping refused the measurement: "," — Globalping মাপ প্রত্যাখ্যান করেছে: ")+NM.esc(msg)+NM.tx(" — that is the free-tier rate limit answering, exactly as documented (~250 tests/hour). Wait and retry; nothing was faked in its place."," — এটি ফ্রি টিয়ারের রেট সীমার উত্তর, ঠিক যেমন নথিতে আছে (ঘণ্টায় ~২৫০ টেস্ট)। অপেক্ষা করে আবার চেষ্টা করুন; এর বদলে কিছু ভুয়া করা হয়নি।")+'</p>'+NM.truthHTML(t429);
      return {rateLimited:true};
    }
    var truth=NM.makeTruth({method:"globalping", source:"external-probe", execution_location:"Globalping probe network",
      execution_state:"failed", confidence:"none", error_info:msg});
    out.innerHTML=NM.failHTML(NM.tx("Globalping refused the measurement: ","Globalping মাপ প্রত্যাখ্যান করেছে: ")+NM.esc(msg)+".", truth);
    return null;
  });
};
NM.SERVICES = [
  {name:"GitHub", url:"https://www.githubstatus.com/api/v2/status.json"},
  {name:"Cloudflare", url:"https://www.cloudflarestatus.com/api/v2/status.json"},
  {name:"OpenAI", url:"https://status.openai.com/api/v2/status.json"},
  {name:"Discord", url:"https://discordstatus.com/api/v2/status.json"}
];
NM.runJustMe = function(out){
  out.innerHTML='<p class="small">'+NM.tx("Reading the four official status feeds…","চারটি অফিসিয়াল স্ট্যাটাস ফিড পড়া হচ্ছে…")+'</p>';
  return Promise.all(NM.SERVICES.map(function(s){
    return fetch(s.url,{cache:"no-store"}).then(function(r){ return r.json(); }).then(function(j){
      var ind=(j.status&&j.status.indicator)||"none";
      var map={none:["operational",NM.tx("All systems operational","সব সিস্টেম চালু")], minor:["minor",NM.tx("Minor issues","ছোট সমস্যা")], major:["major",NM.tx("Major outage","বড় বিভ্রাট")], critical:["critical",NM.tx("Critical outage","গুরুতর বিভ্রাট")], maintenance:["minor",NM.tx("Under maintenance","রক্ষণাবেক্ষণ চলছে")]};
      var m=map[ind]||["minor",(j.status&&j.status.description)||ind];
      return {name:s.name, state:m[0], label:m[1]};
    }).catch(function(){ return {name:s.name, state:"unreachable", label:NM.tx("Status feed unreachable from here — shown as unknown, never as up or down","স্ট্যাটাস ফিড এখান থেকে পৌঁছানো যায়নি — অজানা দেখানো, কখনো চালু বা বন্ধ নয়")}; });
  })).then(function(res){
    var truth=NM.makeTruth({method:"https", data_quality:"measured",
      execution_state: res.some(function(x){ return x.state==="unreachable"; })? "partial":"success",
      confidence:"medium", error_info: res.some(function(x){ return x.state==="unreachable"; })? NM.tx("one or more feeds unreachable","এক বা একাধিক ফিড পৌঁছানো যায়নি") : null});
    out.innerHTML=NM.resultBlock(NM.tx("Is It Just Me?","শুধু কি আমার সমস্যা?"), NM.tableHTML(res.map(function(s){
      var chip= s.state==="operational"? '<span class="stchip pass">'+NM.tx("OPERATIONAL","চালু")+'</span>'
        : s.state==="unreachable"? '<span class="stchip skip">'+NM.tx("UNKNOWN","অজানা")+'</span>'
        : '<span class="stchip warn">'+NM.esc(s.state.toUpperCase())+"</span>";
      return [s.name, chip+" "+NM.esc(s.label)];
    }).concat([["Plain statement",NM.tx("Only the listed providers’ official status feeds. Not a general outage detector, not crowd data (Downdetector excluded).","শুধু তালিকাভুক্ত প্রোভাইডারদের অফিসিয়াল স্ট্যাটাস ফিড। সাধারণ আউটেজ ডিটেক্টর নয়, ভিড়ের ডেটা নয় (Downdetector বাদ)।")]])), truth);
    NM.logResult(NM.tx("Is It Just Me?","শুধু কি আমার সমস্যা?"), res.map(function(s){ return s.name+": "+s.state; }).join(" · "), truth);
    return res;
  });
};

/* ================= A2-6: #1 Network Diagnostics — ONE tool, ONE button,
   verdict + fix guide inside the same card. Composes A2-2..A2-5 browser rows.
   Gateway + traceroute rows stay UNSUPPORTED in the browser, labelled as such. ================= */
NM.runDiagnostics = async function(progEl, rowsEl, verdictEl, fixEl){
  var steps=[
    {key:"ping", label:NM.tx("Latency (HTTPS RTT ×10)","ল্যাটেন্সি (HTTPS RTT ×১০)")},
    {key:"speed", label:NM.tx("Speed (light test)","স্পিড (হালকা টেস্ট)")},
    {key:"jitter", label:NM.tx("Jitter & failed probes","জিটার ও ব্যর্থ প্রোব")},
    {key:"dns", label:NM.tx("DNS lookup (DoH, Google)","DNS লুকআপ (DoH, Google)")},
    {key:"ip", label:NM.tx("IP lookup","IP লুকআপ")},
    {key:"justme", label:NM.tx("Service status (official feeds)","সার্ভিস স্ট্যাটাস (অফিসিয়াল ফিড)")},
    {key:"gateway", label:NM.tx("Gateway check","গেটওয়ে চেক")},
    {key:"trace", label:NM.tx("Traceroute / MTR","ট্রেসরুট / MTR")}
  ];
  function setProg(i){ if(progEl) progEl.firstElementChild.style.width=Math.round(100*i/steps.length)+"%"; }
  function rowHTML(key,label,body){ return '<div class="fixitem" style="border-top:0"><h4>'+NM.esc(label)+'</h4><div>'+body+'</div></div>'; }
  var html="", matched=[], verdicts=[];
  var pingR=null, speedR=null, jitR=null, dnsMs=null;
  for(var i=0;i<steps.length;i++){
    setProg(i);
    var s=steps[i];
    if(s.key==="ping"){
      pingR=await NM.httpsProbeBatch(NM.SPEED_DOWN+"1000", 10);
      html+=rowHTML(s.key,s.label, pingR.ok.length? NM.tx("Average <b>","গড় <b>")+pingR.avg.toFixed(1)+NM.tx(" ms</b> · failed probes "," মিলিসেকেন্ড</b> · ব্যর্থ প্রোব ")+pingR.failed+"/"+pingR.total : NM.tx("No replies — every probe failed.","কোনো সাড়া নেই — প্রতিটি প্রোব ব্যর্থ।"));
      if(!pingR.ok.length){ matched.push("noConn"); verdicts.push("bad"); }
      else if(pingR.avg>=150){ matched.push("highLat"); verdicts.push("warn"); }
      else if(pingR.failed/pingR.total>0.03){ matched.push("failedProbes"); verdicts.push("warn"); }
    } else if(s.key==="speed"){
      var g={promise:null};
      var t0=performance.now();
      var dl=await (function(){
        return new Promise(function(resolve){
          var bytes=0, t1=performance.now();
          fetch(NM.SPEED_DOWN+"25000000",{cache:"no-store"}).then(function(r){
            var reader=r.body.getReader();
            (function pump(){ reader.read().then(function(res){
              if(res.done){ resolve({bytes:bytes, secs:(performance.now()-t1)/1000}); return; }
              bytes+=res.value.length;
              if((performance.now()-t1)/1000>=3){ try{ reader.cancel(); }catch(e){} resolve({bytes:bytes, secs:(performance.now()-t1)/1000}); return; }
              pump();
            }).catch(function(){ resolve({bytes:bytes, secs:(performance.now()-t1)/1000}); }); })();
          }).catch(function(){ resolve({bytes:0, secs:0}); });
        });
      })();
      var mbps = dl.secs>0? dl.bytes*8/dl.secs/1e6 : 0;
      speedR={down:mbps, bytes:dl.bytes};
      html+=rowHTML(s.key,s.label, NM.tx("Download <b>","ডাউনলোড <b>")+mbps.toFixed(1)+NM.tx(" Mbps</b> (light test, "," Mbps</b> (হালকা টেস্ট, ")+NM.fmtMB(dl.bytes)+NM.tx(" moved). Upload is measured by the full Speed Test tool."," গেছে)। আপলোড সম্পূর্ণ স্পিড টেস্ট টুলে মাপা হয়।"));
      if(mbps>0 && mbps<5){ matched.push("lowDown"); verdicts.push("warn"); }
      if(mbps===0 && matched.indexOf("noConn")<0){ matched.push("noConn"); verdicts.push("bad"); }
    } else if(s.key==="jitter"){
      jitR=await NM.httpsProbeBatch(NM.SPEED_DOWN+"1000", 20);
      html+=rowHTML(s.key,s.label, jitR.ok.length? NM.tx("Jitter <b>","জিটার <b>")+(jitR.jitter==null?"—":jitR.jitter.toFixed(1)+" ms")+NM.tx("</b> · failed probes ","</b> · ব্যর্থ প্রোব ")+jitR.failed+"/"+jitR.total+NM.tx(" (an HTTPS probe-failure share, not packet loss)"," (HTTPS প্রোব-ব্যর্থতার হার, প্যাকেট লস নয়)") : NM.tx("Every probe failed.","প্রতিটি প্রোব ব্যর্থ।"));
      if(jitR.ok.length && jitR.jitter!=null && jitR.jitter>40){ matched.push("jitter"); verdicts.push("warn"); }
      if(jitR.ok.length && jitR.failed/jitR.total>0.03 && matched.indexOf("failedProbes")<0){ matched.push("failedProbes"); verdicts.push("warn"); }
    } else if(s.key==="dns"){
      var d0=performance.now();
      try{
        var dj=await NM.doh("example.com","A","google");
        dnsMs=Math.round(performance.now()-d0);
        var dans=(dj.Answer||[]).map(function(a){ return a.data; });
        html+=rowHTML(s.key,s.label, NM.tx("Google DoH answered in <b>","Google DoH উত্তর দিয়েছে <b>")+dnsMs+NM.tx(" ms</b>"," মিলিসেকেন্ডে</b>")+(dans.length? " — "+NM.esc(dans.join(", ")):""));
        if(dnsMs>=300){ matched.push("slowDns"); verdicts.push("warn"); }
      }catch(e){
        html+=rowHTML(s.key,s.label, NM.tx("DNS lookup failed — resolver did not answer.","DNS লুকআপ ব্যর্থ — রেজলভার উত্তর দেয়নি।"));
        verdicts.push("warn");
      }
    } else if(s.key==="ip"){
      try{
        var ip=await NM.myIpTrace();
        html+=rowHTML(s.key,s.label, ip? NM.tx("Your public IP as seen by Cloudflare trace: <span class='mono'>","Cloudflare trace-এর চোখে আপনার পাবলিক IP: <span class='mono'>")+NM.esc(ip)+"</span>" : NM.tx("Could not read your IP.","আপনার IP পড়া যায়নি।"));
      }catch(e){ html+=rowHTML(s.key,s.label, NM.tx("Could not read your IP.","আপনার IP পড়া যায়নি।")); }
    } else if(s.key==="justme"){
      var jm=await NM.runJustMeSilent();
      html+=rowHTML(s.key,s.label, jm);
      if(/major|critical/i.test(jm)) { matched.push("serviceDown"); verdicts.push("warn"); }
    } else if(s.key==="gateway"){
      html+=rowHTML(s.key,s.label, '<span class="stchip skip">UNSUPPORTED</span> '+NM.tx("A web page cannot ping your gateway — the Windows app runs the real check.","ওয়েব পাতা আপনার গেটওয়ে পিং করতে পারে না — উইন্ডোজ অ্যাপ আসল চেক চালায়।")+' <a href="#diagnostics" data-fix="gateway">'+NM.tx("See the Fix Guide entry","ফিক্স গাইডের এন্ট্রি দেখুন")+'</a>.');
    } else if(s.key==="trace"){
      html+=rowHTML(s.key,s.label, '<span class="stchip skip">UNSUPPORTED</span> '+NM.tx("A browser cannot send ICMP, so no traceroute runs from this page. The Windows app (agent) or Globalping (external probes) runs it.","ব্রাউজার ICMP পাঠাতে পারে না, তাই এই পাতা থেকে কোনো ট্রেসরুট চলে না। উইন্ডোজ অ্যাপ (এজেন্ট) বা Globalping (বাইরের প্রোব) চালায়।"));
    }
    rowsEl.innerHTML=html;
  }
  setProg(steps.length);
  var kind = verdicts.indexOf("bad")>-1? "bad" : verdicts.length? "warn" : "ok";
  var vtext = kind==="ok"? NM.tx("Your connection looks healthy on every browser row we could run — latency, speed, jitter, failed probes and DNS all passed. Gateway and traceroute are UNSUPPORTED in the browser, not failed.","আমরা চালাতে পেরেছি এমন প্রতিটি ব্রাউজার সারিতে আপনার সংযোগ ভালো মনে হচ্ছে — ল্যাটেন্সি, স্পিড, জিটার, ব্যর্থ প্রোব আর DNS সব পাস। গেটওয়ে আর ট্রেসরুট ব্রাউজারে UNSUPPORTED, ব্যর্থ নয়।")
    : kind==="bad"? NM.tx("No replies at all — the connection looks down. Work through the matched fixes below, starting with the router restart.","একদম কোনো সাড়া নেই — সংযোগ বন্ধ মনে হচ্ছে। নিচের মেলা সমাধানগুলো করুন, রাউটার রিস্টার্ট দিয়ে শুরু করে।")
    : NM.tx("Something needs attention — the matched fixes below are the ones your measurements point to.","কিছুতে মনোযোগ দরকার — নিচের মেলা সমাধানগুলোই আপনার মাপের দিকে ইশারা করে।");
  verdictEl.innerHTML=NM.verdictHTML(kind, "<b>"+NM.tx("Verdict:","রায়:")+"</b> "+NM.esc(vtext));
  fixEl.innerHTML="<h3>"+NM.tx("Fix guide — matched to your run","ফিক্স গাইড — আপনার রানের সাথে মেলা")+"</h3>"+NM.fixGuideHTML(matched);
  var truth=NM.makeTruth({method:"https+doh", data_quality:"measured", execution_state:"success",
    confidence: NM.confidenceFor(10, false), error_info:null});
  rowsEl.insertAdjacentHTML("beforeend", NM.truthHTML(truth));
  NM.S.diag={t:Date.now(), matchedFixes:matched, kind:kind,
    ping: pingR&&pingR.avg!=null? +pingR.avg.toFixed(1):null,
    down: speedR? +speedR.down.toFixed(1):null,
    jitter: jitR&&jitR.jitter!=null? +jitR.jitter.toFixed(1):null,
    failedProbes: jitR? jitR.failed+"/"+jitR.total : null,
    dnsMs: dnsMs};
  if(pingR&&pingR.avg!=null) NM.S.latencies.push({t:Date.now(), avg:pingR.avg, host:"diagnostics"});
  if(speedR) NM.S.speeds.push({t:Date.now(), down:speedR.down, up:null});
  NM.logResult(NM.tx("Network Diagnostics","নেটওয়ার্ক ডায়াগনস্টিকস"), NM.tx("verdict ","রায় ")+kind+NM.tx(" · matched: "," · মিলেছে: ")+(matched.join(", ")||NM.tx("none","কিছুই নয়")), truth);
  return NM.S.diag;
};
NM.runJustMeSilent = async function(){
  try{
    var res=await Promise.all(NM.SERVICES.map(function(s){
      return fetch(s.url,{cache:"no-store"}).then(function(r){ return r.json(); }).then(function(j){
        var ind=(j.status&&j.status.indicator)||"none";
        return {name:s.name, state: ind==="none"? "operational" : ind};
      }).catch(function(){ return {name:s.name, state:"unknown"}; });
    }));
    return res.map(function(x){ return x.name+": "+(x.state==="operational"? NM.tx("operational","চালু") : x.state==="unknown"? NM.tx("unknown (feed unreachable)","অজানা (ফিড পৌঁছানো যায়নি)") : x.state); }).join(" · ");
  }catch(e){ return NM.tx("Status feeds could not be read.","স্ট্যাটাস ফিড পড়া যায়নি।"); }
};

/* ================= #42 Live Multi-target Monitoring — SESSION form only.
   30 s re-probe while the page is open; stops when the tab closes.
   A fetch failure is "unreachable from this browser", NEVER "DOWN" —
   only the Cloud Probe / agent may report DOWN (spec: P4-T09_PERSISTENT_MONITORING_SPECS.md). ================= */
NM.live42 = {targets:[], timer:null};
NM.live42Add = function(url){
  url=(url||"").trim(); if(!/^https?:\/\//.test(url)) url="https://"+url;
  if(!url) return null;
  var t={url:url, status:"checking", last:null, history:[]};
  NM.live42.targets.push(t); return t;
};
NM.live42Probe = async function(t){
  var t0=performance.now();
  try{
    await fetch(t.url,{mode:"no-cors", cache:"no-store"});
    t.status="reachable"; t.last=Math.round(performance.now()-t0);
  }catch(e){ t.status="unreachable"; t.last=null; }
  t.history.push({t:Date.now(), status:t.status, ms:t.last});
  if(t.history.length>40) t.history.shift();
  return t;
};
NM.live42Start = function(render){
  if(NM.live42.timer) return;
  NM.live42.timer=setInterval(function(){
    Promise.all(NM.live42.targets.map(NM.live42Probe)).then(function(){ if(render) render(); });
  }, 30000);
  Promise.all(NM.live42.targets.map(NM.live42Probe)).then(function(){ if(render) render(); });
};
NM.live42Stop = function(){ if(NM.live42.timer){ clearInterval(NM.live42.timer); NM.live42.timer=null; } };

/* ================= A2-9: Engine A browser baseline (deterministic rules only).
   Reads ONLY measured session evidence (NM.S). No model call, 0 Neurons.
   Confidence: Confirmed / Likely / Possible / Insufficient evidence. ================= */
NM.engineA = function(question){
  var q=String(question||"").toLowerCase();
  var ev=[];
  var lastLat = NM.S.latencies.length? NM.S.latencies[NM.S.latencies.length-1] : null;
  var lastSpd = NM.S.speeds.length? NM.S.speeds[NM.S.speeds.length-1] : null;
  var lastJit = NM.S.jitters.length? NM.S.jitters[NM.S.jitters.length-1] : null;
  var diag = NM.S.diag;
  var baseline = NM.S.latencies.length>=2? NM.median(NM.S.latencies.map(function(x){ return x.avg; })) : null;
  var predictedDown = NM.S.speeds.length>=2? NM.median(NM.S.speeds.map(function(x){ return x.down; }).filter(function(v){ return v!=null; })) : null;
  function hasEvidence(){ return !!(lastLat||lastSpd||lastJit||diag); }
  if(!hasEvidence()){
    return {answer:NM.tx("Insufficient evidence — run a speed test or the full diagnostics first, then ask again.","যথেষ্ট প্রমাণ নেই — প্রথমে স্পিড টেস্ট বা সম্পূর্ণ ডায়াগনস্টিকস চালান, তারপর আবার জিজ্ঞেস করুন।"),
      confidence:NM.tx("Insufficient evidence","যথেষ্ট প্রমাণ নেই"), evidence:[], neurons:0};
  }
  /* auto root-cause: latency >180 ms AND >2.2× baseline */
  if(lastLat && baseline && lastLat.avg>180 && lastLat.avg>2.2*baseline){
    ev.push(NM.tx("Last latency ","শেষ ল্যাটেন্সি ")+lastLat.avg.toFixed(1)+NM.tx(" ms vs session baseline median "," মিলিসেকেন্ড, সেশনের ভিত্তি মধ্যমা ")+baseline.toFixed(1)+NM.tx(" ms ("," মিলিসেকেন্ড (")+(lastLat.avg/baseline).toFixed(1)+"×)");
    return {answer:NM.tx("Likely explanation: your latency is ","সম্ভাব্য ব্যাখ্যা: আপনার ল্যাটেন্সি সেশনের ভিত্তির ")+(lastLat.avg/baseline).toFixed(1)+NM.tx("× the session baseline and above 180 ms. This pattern usually means congestion or a weak Wi-Fi link right now — not the line itself. Try a cable test (Fix Guide: High latency) and re-run diagnostics. This is a deterministic rule from measured session evidence, not a model judgement."," গুণ আর ১৮০ মিলিসেকেন্ডের বেশি। এই ধরণের মানে সাধারণত এখন ভিড় বা দুর্বল Wi-Fi লিংক — লাইন নিজে নয়। কেবল দিয়ে পরীক্ষা করুন (ফিক্স গাইড: বেশি ল্যাটেন্সি) আর আবার ডায়াগনস্টিকস চালান। এটি মাপা সেশন প্রমাণের নির্ধারিত নিয়ম, মডেলের বিচার নয়।"),
      confidence:NM.tx("Likely explanation","সম্ভাব্য ব্যাখ্যা"), evidence:ev, neurons:0};
  }
  if(/latency|slow|lag|ping/i.test(q) && lastLat){
    ev.push(NM.tx("Last latency ","শেষ ল্যাটেন্সি ")+lastLat.avg.toFixed(1)+NM.tx(" ms"," মিলিসেকেন্ড")+(baseline? NM.tx(" · session baseline median "," · সেশনের ভিত্তি মধ্যমা ")+baseline.toFixed(1)+NM.tx(" ms"," মিলিসেকেন্ড"):""));
    var verdict = lastLat.avg>=150? NM.tx("Your latency is high (","আপনার ল্যাটেন্সি বেশি (")+lastLat.avg.toFixed(1)+NM.tx(" ms). The Fix Guide entry “High latency” matches this measurement."," মিলিসেকেন্ড)। ফিক্স গাইডের “বেশি ল্যাটেন্সি” এন্ট্রি এই মাপের সাথে মেলে।")
      : NM.tx("Your latency is ","আপনার ল্যাটেন্সি ")+lastLat.avg.toFixed(1)+NM.tx(" ms — inside the normal range for a browser HTTPS RTT measurement."," মিলিসেকেন্ড — ব্রাউজার HTTPS RTT মাপের স্বাভাবিক সীমার ভিতরে।");
    return {answer:verdict, confidence: lastLat.avg>=150? NM.tx("Likely explanation","সম্ভাব্য ব্যাখ্যা"):NM.tx("Confirmed observation","নিশ্চিত পর্যবেক্ষণ"), evidence:ev, neurons:0};
  }
  if(/jitter|stutter|call|game/i.test(q) && lastJit){
    ev.push(NM.tx("Last jitter ","শেষ জিটার ")+(lastJit.jitter==null?NM.tx("not measured","মাপা হয়নি"):lastJit.jitter.toFixed(1)+NM.tx(" ms"," মিলিসেকেন্ড"))+NM.tx(" · failed probes "," · ব্যর্থ প্রোব ")+lastJit.failed+"/"+lastJit.total);
    return {answer: (lastJit.jitter!=null && lastJit.jitter>40)? NM.tx("Possible explanation: jitter above 40 ms makes calls and games stutter even when speed looks fine. Pause uploads on every device, or use a cable — see Fix Guide: Unstable latency.","হতে পারে এমন ব্যাখ্যা: ৪০ মিলিসেকেন্ডের বেশি জিটারে স্পিড ঠিক থাকলেও কল আর গেম আটকে যায়। সব ডিভাইসে আপলোড থামান, বা কেবল ব্যবহার করুন — ফিক্স গাইড দেখুন: অস্থির ল্যাটেন্সি।")
      : NM.tx("Confirmed observation: jitter is ","নিশ্চিত পর্যবেক্ষণ: জিটার ")+(lastJit.jitter==null?NM.tx("not measured","মাপা হয়নি"):lastJit.jitter.toFixed(1)+NM.tx(" ms"," মিলিসেকেন্ড"))+NM.tx(", inside the normal range.",", স্বাভাবিক সীমার ভিতরে।"),
      confidence: (lastJit.jitter!=null && lastJit.jitter>40)? NM.tx("Possible explanation","হতে পারে এমন ব্যাখ্যা"):NM.tx("Confirmed observation","নিশ্চিত পর্যবেক্ষণ"), evidence:ev, neurons:0};
  }
  if(/speed|download|upload/i.test(q) && lastSpd){
    ev.push(NM.tx("Last download ","শেষ ডাউনলোড ")+lastSpd.down.toFixed(1)+" Mbps"+(NM.S.plan? NM.tx(" · your saved plan "," · আপনার সংরক্ষিত প্ল্যান ")+NM.S.plan+" Mbps":""));
    var extra = predictedDown!=null? NM.tx(" Predicted next value (median of "," পরের মানের পূর্বাভাস (")+NM.S.speeds.length+NM.tx(" earlier tests, disclosed): ","টি আগের টেস্টের মধ্যমা, প্রকাশিত): ")+predictedDown.toFixed(1)+" Mbps." : "";
    return {answer:NM.tx("Confirmed observation: your last download was ","নিশ্চিত পর্যবেক্ষণ: আপনার শেষ ডাউনলোড ছিল ")+lastSpd.down.toFixed(1)+" Mbps."+
      (NM.S.plan? (lastSpd.down<NM.S.plan*0.5? NM.tx(" That is under half your saved plan ("," এটি আপনার সংরক্ষিত প্ল্যানের অর্ধেকের কম (")+NM.S.plan+NM.tx(" Mbps) — test once on a cable to separate Wi-Fi from line. See Fix Guide: Very low download speed."," Mbps) — Wi-Fi আর লাইন আলাদা করতে একবার কেবলে পরীক্ষা করুন। ফিক্স গাইড দেখুন: খুব কম ডাউনলোড স্পিড।") : NM.tx(" That is "," এটি আপনার সংরক্ষিত প্ল্যানের ")+Math.round(lastSpd.down/NM.S.plan*100)+NM.tx("% of your saved plan.","%।")) : NM.tx(" Save your plan speed in the Speed Test tool and the next answer compares against it."," স্পিড টেস্ট টুলে আপনার প্ল্যানের স্পিড সংরক্ষণ করুন, পরের উত্তর তার সাথে তুলনা করবে।"))+extra,
      confidence:NM.tx("Confirmed observation","নিশ্চিত পর্যবেক্ষণ"), evidence:ev, neurons:0};
  }
  if(/diagnos|verdict|wrong|problem|fix/i.test(q) && diag){
    ev.push(NM.tx("Diagnostics verdict: ","ডায়াগনস্টিকস রায়: ")+diag.kind+NM.tx(" · matched fixes: "," · মেলা সমাধান: ")+(diag.matchedFixes.join(", ")||NM.tx("none","কিছুই নয়")));
    return {answer:NM.tx("Confirmed observation: the last diagnostics run gave verdict “","নিশ্চিত পর্যবেক্ষণ: শেষ ডায়াগনস্টিকস রানের রায় “")+diag.kind+NM.tx("” and matched these Fix Guide entries: ","” আর এই ফিক্স গাইড এন্ট্রিগুলো মিলেছে: ")+(diag.matchedFixes.join(", ")||NM.tx("none","কিছুই নয়"))+NM.tx(". Open the Network Diagnostics tool to see the matched steps.","। মেলা ধাপ দেখতে নেটওয়ার্ক ডায়াগনস্টিকস টুল খুলুন।"),
      confidence:NM.tx("Confirmed observation","নিশ্চিত পর্যবেক্ষণ"), evidence:ev, neurons:0};
  }
  /* generic: summarise what exists */
  var parts=[];
  if(lastLat) parts.push(NM.tx("latency ","ল্যাটেন্সি ")+lastLat.avg.toFixed(1)+NM.tx(" ms"," মিলিসেকেন্ড"));
  if(lastSpd) parts.push(NM.tx("download ","ডাউনলোড ")+lastSpd.down.toFixed(1)+" Mbps");
  if(lastJit) parts.push(NM.tx("jitter ","জিটার ")+(lastJit.jitter==null?"—":lastJit.jitter.toFixed(1)+NM.tx(" ms"," মিলিসেকেন্ড"))+NM.tx(", failed probes ",", ব্যর্থ প্রোব ")+lastJit.failed+"/"+lastJit.total);
  if(diag) parts.push(NM.tx("diagnostics verdict ","ডায়াগনস্টিকস রায় ")+diag.kind);
  ev.push(parts.join(" · "));
  return {answer:NM.tx("From this session's measurements: ","এই সেশনের মাপ থেকে: ")+parts.join(" · ")+NM.tx(". Ask about latency, speed, jitter, or the diagnostics verdict for a focused answer. Engine A only answers from measured evidence — it never guesses.","। নির্দিষ্ট উত্তরের জন্য ল্যাটেন্সি, স্পিড, জিটার বা ডায়াগনস্টিকস রায় সম্পর্কে জিজ্ঞেস করুন। Engine A শুধু মাপা প্রমাণ থেকে উত্তর দেয় — কখনো অনুমান করে না।"),
    confidence:NM.tx("Confirmed observation","নিশ্চিত পর্যবেক্ষণ"), evidence:ev, neurons:0};
};
})();
