/* Pre-paint theme: runs before first paint so there is no light-flash.
   Stored choice wins; otherwise dark (design pack 2026-12-18 navy
   identity). Light/System remain selectable in Settings.
   External file (Phase 7 Round 3) so the CSP can keep script-src 'self'
   with no 'unsafe-inline' (T-XSS-06). */
(function(){
  try{
    var saved=localStorage.getItem("nm-theme");
    var mode=saved||"dark";
    document.documentElement.setAttribute("data-theme",mode);
  }catch(e){}
})();
