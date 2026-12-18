/* FS AI NetMonitor — account UI + persistent history (2026-12-18).
   Wired only to the real backend contracts (backend/src/router.mjs +
   handlers.mjs): register / login / logout / me / refresh /
   recovery-reset, users/me/organizations, organizations, and per-org
   targets / checks / measurements / measurements/summary.
   Token storage: sessionStorage only (tab-scoped) — never localStorage,
   never logged. Generic auth errors only: the UI never confirms whether
   an email exists. No fake rows, counts, or history are ever rendered;
   empty states say so plainly. */
(function(){
"use strict";
var NM = window.NM;
var App = window.NMApp;
if(!NM || !App) return;

var TOKEN_KEY = "nm-account-token";
var state = {
  user: null, orgs: [], selectedOrgId: null,
  targets: [], checks: [], measurements: [], summary: null,
  codes: null, prefillEmail: "", message: null, messageKind: "info",
  loading: false, historyError: false
};

function t(k){ return NM.t(k); }
function esc(s){ return NM.esc(s == null ? "" : s); }
function token(){
  try{ return sessionStorage.getItem(TOKEN_KEY); }catch(e){ return null; }
}
function setToken(v){
  try{
    if(v) sessionStorage.setItem(TOKEN_KEY, v);
    else sessionStorage.removeItem(TOKEN_KEY);
  }catch(e){}
}

/* Same-origin API. State-changing requests carry the CSRF header the
   backend requires; authenticated requests carry the Bearer token. */
function api(method, path, body){
  var headers = {};
  if(method !== "GET") headers["X-Requested-With"] = "FS-AI-NetMonitor";
  var tok = token();
  if(tok) headers["Authorization"] = "Bearer " + tok;
  var opts = { method: method, headers: headers, credentials: "same-origin" };
  if(body !== undefined){
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  return fetch(path, opts).then(function(res){
    return res.text().then(function(text){
      var data = null;
      try{ data = text ? JSON.parse(text) : null; }catch(e){ data = null; }
      if(!res.ok){
        var err = new Error("api");
        err.status = res.status;
        err.code = data && data.error ? data.error.code : null;
        throw err;
      }
      return data;
    });
  }, function(){
    var err = new Error("network"); err.status = 0; throw err;
  });
}

function items(data){
  if(data && Array.isArray(data.items)) return data.items;
  if(Array.isArray(data)) return data;
  return [];
}
function fmtTime(v){
  if(v == null || v === "") return "—";
  var d = (typeof v === "number") ? new Date(v) : new Date(v);
  if(isNaN(d.getTime())) return String(v);
  try{ return d.toLocaleString(App.lang === "bn" ? "bn-BD" : "en-GB"); }
  catch(e){ return d.toISOString(); }
}
function fmtLatency(v){
  return (v == null || v === "") ? "—" : String(v) + " ms";
}
function roleLabel(role){
  var map = { owner: "acctRoleOwner", admin: "acctRoleAdmin",
    member: "acctRoleMember", viewer: "acctRoleViewer" };
  return map[role] ? t(map[role]) : (role || "—");
}
function setMessage(kind, key){
  state.messageKind = kind;
  state.message = key ? t(key) : null;
}

/* ---------- shell: top-bar account button ---------- */
function renderShellButton(){
  var btn = NM.$("accountBtn"), txt = NM.$("accountBtnText");
  if(!btn || !txt) return;
  if(state.user){
    txt.removeAttribute("data-i18n");
    txt.textContent = state.user.display_name || state.user.email || t("acctTitle");
    btn.setAttribute("aria-label", t("acctTitle") + ": " + txt.textContent);
  } else {
    txt.setAttribute("data-i18n", "acctLogin");
    txt.textContent = t("acctLogin");
    btn.setAttribute("aria-label", t("acctLogin"));
  }
}

/* ---------- home Recent activity + analytics note ---------- */
function measurementRow(m){
  var main = esc(m.method || "—") + " · " + esc(m.execution_state || "—");
  var sub = t("acctMeasuredAt") + ": " + esc(fmtTime(m.measured_at)) +
    " · " + t("acctLatency") + ": " + esc(fmtLatency(m.latency_ms)) +
    (m.probe_source ? " · " + esc(m.probe_source) : "") +
    (m.data_quality ? " · " + esc(m.data_quality) : "");
  return "<div class='recentrow acct-histrow'><span class='rr-main'><b>" + main +
    "</b><span>" + sub + "</span></span></div>";
}
function decorateRecent(){
  var note = NM.$("recentNote"), box = NM.$("accountRecent");
  if(note) note.textContent = state.user ? t("acctRecentSaved") : t("acctRecentSessionOnly");
  if(box){
    if(state.user && state.measurements.length){
      box.innerHTML = state.measurements.slice(0, 5).map(measurementRow).join("");
    } else if(state.user){
      box.innerHTML = "<p class='small'>" + esc(t("acctNoHistory")) + "</p>";
    } else {
      box.innerHTML = "";
    }
  }
  var an = NM.$("analyticsAccountNote");
  if(an){
    an.innerHTML = "<p class='small'>" +
      esc(state.user ? t("acctAnalyticsSaved") : t("acctAnalyticsSessionOnly")) +
      " <a class='acct-inline-link' href='#account'>" + esc(t("acctViewHistory")) + "</a></p>";
  }
}
App.decorateRecent = decorateRecent;

/* ---------- account view rendering ---------- */
function field(id, labelKey, type, autocomplete, extra){
  return "<div class='acct-field'><label for='" + id + "'>" + esc(t(labelKey)) + "</label>" +
    "<input id='" + id + "' name='" + id + "' type='" + type + "' autocomplete='" + autocomplete + "'" +
    (extra || "") + "></div>";
}
function messageHTML(){
  if(!state.message) return "";
  return "<div class='verdict " + (state.messageKind === "ok" ? "ok" : state.messageKind === "err" ? "bad" : "info") +
    "' role='status' aria-live='polite'>" + esc(state.message) + "</div>";
}
function loggedOutHTML(){
  if(state.codes){
    return "<div class='card acct-card'><div class='kicker accent'>" + esc(t("acctRegisterTitle")) + "</div>" +
      "<h2 class='hero-title'>" + esc(t("acctCodesTitle")) + "</h2>" +
      "<p class='small acct-warn'>" + esc(t("acctCodesWarn")) + "</p>" +
      "<ol class='acct-codes'>" + state.codes.map(function(c){
        return "<li class='mono'>" + esc(c) + "</li>";
      }).join("") + "</ol>" +
      "<button class='btn acct-submit' type='button' id='acctCodesSavedBtn'>" + esc(t("acctCodesSaved")) + "</button></div>";
  }
  var emailVal = state.prefillEmail ? " value='" + esc(state.prefillEmail) + "'" : "";
  return messageHTML() +
  "<form class='card acct-card' id='acctLoginForm' novalidate>" +
    "<div class='kicker accent'>" + esc(t("acctTitle")) + "</div>" +
    "<h2 class='hero-title'>" + esc(t("acctLoginTitle")) + "</h2>" +
    field("acctLoginEmail", "acctEmail", "email", "email", " required" + emailVal) +
    field("acctLoginPassword", "acctPassword", "password", "current-password", " required") +
    "<button class='btn acct-submit' type='submit'>" + esc(t("acctLogin")) + "</button>" +
    "<p class='small'>" + esc(t("acctSessionTabNote")) + "</p></form>" +

  "<form class='card acct-card' id='acctRegisterForm' novalidate>" +
    "<div class='kicker accent'>" + esc(t("acctTitle")) + "</div>" +
    "<h2 class='hero-title'>" + esc(t("acctRegisterTitle")) + "</h2>" +
    field("acctRegName", "acctName", "text", "name", " required maxlength='200'") +
    field("acctRegEmail", "acctEmail", "email", "email", " required") +
    field("acctRegPassword", "acctPassword", "password", "new-password", " required minlength='10' maxlength='1024'") +
    "<p class='small'>" + esc(t("acctPasswordRule")) + "</p>" +
    "<button class='btn acct-submit' type='submit'>" + esc(t("acctRegisterTitle")) + "</button></form>" +

  "<form class='card acct-card' id='acctRecoveryForm' novalidate>" +
    "<div class='kicker accent'>" + esc(t("acctTitle")) + "</div>" +
    "<h2 class='hero-title'>" + esc(t("acctRecoveryTitle")) + "</h2>" +
    field("acctRecEmail", "acctEmail", "email", "email", " required") +
    field("acctRecCode", "acctRecoveryCode", "text", "one-time-code", " required") +
    field("acctRecPassword", "acctNewPassword", "password", "new-password", " required minlength='10' maxlength='1024'") +
    "<p class='small'>" + esc(t("acctPasswordRule")) + "</p>" +
    "<button class='btn ghost acct-submit' type='submit'>" + esc(t("acctResetPassword")) + "</button></form>";
}

function orgListHTML(){
  if(!state.orgs.length){
    return "<p class='small'>" + esc(t("acctNoOrgs")) + " " + esc(t("acctCreateOrgFirst")) + "</p>";
  }
  return state.orgs.map(function(o){
    var selected = o.id === state.selectedOrgId;
    return "<button class='recentrow acct-orgrow" + (selected ? " on" : "") + "' type='button' data-org-id='" + esc(o.id) +
      "' aria-pressed='" + (selected ? "true" : "false") + "'><span class='rr-main'><b>" + esc(o.name || o.id) +
      "</b><span>" + esc(t("acctRole")) + ": " + esc(roleLabel(o.role)) + "</span></span>" +
      (selected ? "<span class='rr-tag'>" + esc(t("acctSelected")) + "</span>" : "") + "</button>";
  }).join("");
}
function listRows(rows, emptyKey, render){
  if(!rows.length) return "<p class='small'>" + esc(t(emptyKey)) + "</p>";
  return rows.map(render).join("");
}
function historyHTML(){
  var org = null;
  state.orgs.forEach(function(o){ if(o.id === state.selectedOrgId) org = o; });
  if(!org) return "";
  var summary = "";
  if(state.summary){
    summary = "<h3>" + esc(t("acctSummary")) + "</h3><div class='rdrow'><span>" + esc(t("acctSamples")) +
      "</span><b>" + esc(state.summary.samples == null ? "—" : state.summary.samples) + "</b></div>" +
      "<div class='rdrow'><span>" + esc(t("acctMedianLatency")) + "</span><b>" +
      esc(fmtLatency(state.summary.median_latency_ms)) + "</b></div>" +
      "<div class='rdrow'><span>" + esc(t("acctFailedProbes")) + "</span><b>" +
      esc(state.summary.failed_probes == null ? "—" : state.summary.failed_probes) + "</b></div>";
  }
  return "<div class='card acct-card'><div class='cardhead'><h2>" +
    esc(t("acctHistoryFor")) + " " + esc(org.name || org.id) + "</h2>" +
    "<button class='btn ghost sm' type='button' id='acctRefreshBtn'>" + esc(t("acctRefreshHistory")) + "</button></div>" +
    (state.historyError ? "<p class='small acct-warn'>" + esc(t("acctErrGeneric")) + "</p>" : "") +
    summary +
    "<h3>" + esc(t("acctHistory")) + "</h3>" +
    listRows(state.measurements, "acctNoHistory", measurementRow) +
    "<h3>" + esc(t("acctTargets")) + "</h3>" +
    listRows(state.targets, "acctNoTargets", function(x){
      return "<div class='recentrow acct-histrow'><span class='rr-main'><b>" + esc(x.name || x.id || "—") +
        "</b><span>" + esc(t("acctType")) + ": " + esc(x.target_kind || "—") + " · " +
        esc(t("acctAddress")) + ": " + esc(x.address || "—") +
        (x.port != null ? ":" + esc(x.port) : "") + " · " + esc(t("acctState")) + ": " +
        esc(x.status || "—") + "</span></span></div>";
    }) +
    "<h3>" + esc(t("acctChecks")) + "</h3>" +
    listRows(state.checks, "acctNoChecks", function(x){
      var enabled = (x.enabled === 1 || x.enabled === true);
      return "<div class='recentrow acct-histrow'><span class='rr-main'><b>" + esc(x.name || x.id || "—") +
        "</b><span>" + esc(t("acctType")) + ": " + esc(x.check_type || "—") + " · " +
        esc(enabled ? t("acctEnabled") : t("acctDisabled")) +
        (x.interval_seconds != null ? " · " + esc(t("acctInterval")) + ": " + esc(x.interval_seconds) : "") +
        "</span></span></div>";
    }) +
    "</div>";
}
function loggedInHTML(){
  var u = state.user;
  return messageHTML() +
  "<div class='card acct-card'><div class='kicker accent'>" + esc(t("acctTitle")) + "</div>" +
    "<h2 class='hero-title'>" + esc(u.display_name || u.email || "") + "</h2>" +
    "<p class='small'>" + esc(t("acctLoggedInAs")) + ": " + esc(u.email || "") + "</p>" +
    "<p class='small'>" + esc(t("acctSessionTabNote")) + "</p>" +
    "<button class='btn ghost acct-submit' type='button' id='acctLogoutBtn'>" + esc(t("acctLogout")) + "</button></div>" +
  "<div class='card acct-card'><h2>" + esc(t("acctOrgs")) + "</h2>" + orgListHTML() +
    "<form id='acctOrgForm' novalidate>" +
    field("acctOrgName", "acctOrgName", "text", "organization", " required maxlength='200'") +
    "<button class='btn acct-submit' type='submit'>" + esc(t("acctCreateOrg")) + "</button></form></div>" +
  historyHTML();
}

function render(){
  renderShellButton();
  var root = NM.$("accountRoot");
  if(root){
    root.innerHTML = state.loading && !state.user && !state.codes
      ? "<div class='card acct-card'><p class='small'>" + esc(t("acctLoading")) + "</p></div>"
      : (state.user ? loggedInHTML() : loggedOutHTML());
    wire();
  }
  decorateRecent();
}

function busy(form, on){
  if(!form) return;
  form.querySelectorAll("button").forEach(function(b){
    b.disabled = on;
    if(on){ b.setAttribute("data-label", b.textContent); b.textContent = t("acctWorking"); }
    else if(b.getAttribute("data-label")){ b.textContent = b.getAttribute("data-label"); b.removeAttribute("data-label"); }
  });
}
function val(id){ var el = NM.$(id); return el ? el.value.trim() : ""; }
function pwOk(v){ return v.length >= 10 && v.length <= 1024; }

function clearSession(){
  setToken(null);
  state.user = null; state.orgs = []; state.selectedOrgId = null;
  state.targets = []; state.checks = []; state.measurements = []; state.summary = null;
}

function loadOrgData(orgId){
  state.selectedOrgId = orgId;
  state.historyError = false;
  var base = "/api/v1/organizations/" + encodeURIComponent(orgId);
  return Promise.all([
    api("GET", base + "/targets"),
    api("GET", base + "/checks"),
    api("GET", base + "/measurements"),
    api("GET", base + "/measurements/summary")
  ]).then(function(r){
    state.targets = items(r[0]);
    state.checks = items(r[1]);
    state.measurements = items(r[2]);
    state.summary = r[3] && r[3].summary ? r[3].summary : null;
  }).catch(function(err){
    if(err.status === 401){ clearSession(); setMessage("err", "acctErrLogin"); }
    else state.historyError = true;
  }).then(render);
}
function loadOrgs(){
  return api("GET", "/api/v1/users/me/organizations").then(function(data){
    state.orgs = items(data);
    if(state.orgs.length){
      var keep = state.orgs.some(function(o){ return o.id === state.selectedOrgId; });
      return loadOrgData(keep ? state.selectedOrgId : state.orgs[0].id);
    }
    state.selectedOrgId = null;
    state.targets = []; state.checks = []; state.measurements = []; state.summary = null;
    render();
  }).catch(function(err){
    if(err.status === 401){ clearSession(); setMessage("err", "acctErrLogin"); }
    else state.historyError = true;
    render();
  });
}

function wire(){
  var login = NM.$("acctLoginForm");
  if(login) login.addEventListener("submit", function(e){
    e.preventDefault();
    var email = val("acctLoginEmail"), password = NM.$("acctLoginPassword").value;
    if(!email || !password){ setMessage("err", "acctErrLogin"); render(); return; }
    busy(login, true);
    api("POST", "/api/v1/auth/login", { email: email, password: password }).then(function(data){
      if(!data || !data.token || !data.user) throw { status: 0 };
      setToken(data.token);
      state.user = data.user; state.codes = null; state.prefillEmail = "";
      setMessage(null);
      return loadOrgs();
    }).catch(function(err){
      setMessage("err", err.status === 423 ? "acctErrLocked" :
        err.status === 0 ? "acctErrNetwork" : "acctErrLogin");
      render();
    });
  });

  var reg = NM.$("acctRegisterForm");
  if(reg) reg.addEventListener("submit", function(e){
    e.preventDefault();
    var name = val("acctRegName"), email = val("acctRegEmail");
    var password = NM.$("acctRegPassword").value;
    if(!name || !email || !pwOk(password)){ setMessage("err", "acctErrRegister"); render(); return; }
    busy(reg, true);
    api("POST", "/api/v1/auth/register",
      { email: email, password: password, display_name: name }).then(function(data){
      state.codes = (data && Array.isArray(data.recovery_codes)) ? data.recovery_codes : [];
      state.prefillEmail = email;
      setMessage(null);
      render();
    }).catch(function(err){
      /* Neutral wording for every failure, including a conflict: the UI
         never confirms whether an account already exists. */
      setMessage("err", err.status === 0 ? "acctErrNetwork" : "acctErrRegister");
      render();
    });
  });

  var codesBtn = NM.$("acctCodesSavedBtn");
  if(codesBtn) codesBtn.addEventListener("click", function(){
    state.codes = null;
    render();
    var el = NM.$("acctLoginPassword");
    if(el) el.focus();
  });

  var rec = NM.$("acctRecoveryForm");
  if(rec) rec.addEventListener("submit", function(e){
    e.preventDefault();
    var email = val("acctRecEmail"), code = val("acctRecCode");
    var password = NM.$("acctRecPassword").value;
    if(!email || !code || !pwOk(password)){ setMessage("err", "acctErrRecovery"); render(); return; }
    busy(rec, true);
    api("POST", "/api/v1/auth/recovery-reset",
      { email: email, recovery_code: code, new_password: password }).then(function(){
      state.prefillEmail = email;
      setMessage("ok", "acctResetDone");
      render();
    }).catch(function(err){
      setMessage("err", err.status === 0 ? "acctErrNetwork" : "acctErrRecovery");
      render();
    });
  });

  var logout = NM.$("acctLogoutBtn");
  if(logout) logout.addEventListener("click", function(){
    logout.disabled = true;
    api("POST", "/api/v1/auth/logout", {}).catch(function(){}).then(function(){
      clearSession();
      setMessage(null);
      render();
    });
  });

  var orgForm = NM.$("acctOrgForm");
  if(orgForm) orgForm.addEventListener("submit", function(e){
    e.preventDefault();
    var name = val("acctOrgName");
    if(!name){ setMessage("err", "acctErrGeneric"); render(); return; }
    busy(orgForm, true);
    api("POST", "/api/v1/organizations", { name: name }).then(function(data){
      if(data && data.organization) state.selectedOrgId = data.organization.id;
      setMessage(null);
      return loadOrgs();
    }).catch(function(err){
      if(err.status === 401){ clearSession(); setMessage("err", "acctErrLogin"); }
      else setMessage("err", err.status === 0 ? "acctErrNetwork" : "acctErrGeneric");
      render();
    });
  });

  document.querySelectorAll("[data-org-id]").forEach(function(b){
    b.addEventListener("click", function(){ loadOrgData(b.getAttribute("data-org-id")); });
  });
  var refresh = NM.$("acctRefreshBtn");
  if(refresh) refresh.addEventListener("click", function(){
    if(state.selectedOrgId) loadOrgData(state.selectedOrgId);
  });
}

/* Restore a tab-scoped session on load. A 401 clears the stored token;
   a network failure keeps it (the next load may succeed). */
function restore(){
  if(!token()){ render(); return; }
  state.loading = true;
  render();
  api("GET", "/api/v1/auth/me").then(function(data){
    state.user = data && data.user ? data.user : null;
    state.loading = false;
    if(!state.user){ clearSession(); render(); return null; }
    /* Roll the 24h session window; keep the old token if this fails
       for a non-auth reason. */
    return api("POST", "/api/v1/auth/refresh", {}).then(function(r){
      if(r && r.token) setToken(r.token);
    }).catch(function(err){
      if(err.status === 401){ clearSession(); setMessage("err", "acctErrLogin"); }
    }).then(function(){
      if(state.user) return loadOrgs();
      render();
    });
  }).catch(function(err){
    state.loading = false;
    if(err.status === 401) clearSession();
    render();
  });
}

App.onAccountView = function(){ render(); };
App.onLangChange = function(){ render(); };

document.addEventListener("DOMContentLoaded", restore);
})();
