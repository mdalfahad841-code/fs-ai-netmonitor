/**
 * FS AI NetMonitor — router IP-only login lookup (Phase 6 Round 2, 6.9,
 * D-P6-13 (a) [DELEGATED]).
 * 44 brands + Other, in four groups (Popular / More brands / App-based
 * Mesh / ISP-ONT). Data transcribed mechanically from the verified
 * frontend table (frontend/assets/router-data.js, 44 brands / 44 valid
 * gateways, P5-T76 reconciliation) — factory defaults only, the values
 * printed on the sticker / in the vendor's public manual. Defaults vary
 * by model, hardware version and ISP firmware: the sticker on YOUR
 * router wins over this table. No vendor affiliation is claimed.
 * Known gap, recorded not invented: the standing list names Walton in
 * the ISP-ONT group, but no Walton row exists in any source table, so
 * no Walton gateway/hint is fabricated here.
 *
 * Standing router rules enforced by shape:
 * - Login is by the router's OWN IP only. This module has NO router
 *   password field, asks for none, saves none, sends none. The factory
 *   hint is public sticker data shown to the owner, typed by the owner
 *   into the router's own page.
 * - Block / Pause / Bedtime / Reboot switches are owner-only; guests see
 *   them locked with "Owner login required."
 * - The user's own device and the gateway/router can never be blocked:
 *   Protected tag + code-level refusal.
 * - Forgot-password help: sticker defaults by brand, email/account
 *   recovery notes, 10-second factory reset with full-wipe warning.
 *   The app cannot recover passwords and says so.
 */
export const ROUTER_GROUPS = Object.freeze(['Popular', 'More brands', 'App-based Mesh', 'ISP-ONT']);

export const ROUTER_BRANDS = Object.freeze([
  { brand: "TP-Link", group: "Popular", gateway: "192.168.0.1", factory_user: "admin", factory_hint: "admin", note: "Some models use 192.168.1.1." },
  { brand: "Netgear", group: "Popular", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "password", note: "Newer models: password printed on the sticker." },
  { brand: "Linksys", group: "Popular", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Older models: user blank, password admin." },
  { brand: "ASUS", group: "Popular", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Also reachable at router.asus.com." },
  { brand: "D-Link", group: "Popular", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "\u2014", note: "Password blank on most models; some use 192.168.0.1." },
  { brand: "Cisco", group: "More brands", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Small-business models: cisco / cisco." },
  { brand: "Huawei", group: "Popular", gateway: "192.168.3.1", factory_user: "admin", factory_hint: "admin", note: "ISP models often use 192.168.1.1 and an ISP-set password." },
  { brand: "Xiaomi", group: "Popular", gateway: "192.168.31.1", factory_user: "\u2014", factory_hint: "\u2014", note: "No factory password \u2014 set at first setup in the Mi WiFi app." },
  { brand: "Tenda", group: "Popular", gateway: "192.168.0.1", factory_user: "admin", factory_hint: "admin", note: "Also reachable at tendawifi.com." },
  { brand: "Belkin", group: "More brands", gateway: "192.168.2.1", factory_user: "admin", factory_hint: "\u2014", note: "Password blank on most models." },
  { brand: "Ubiquiti UniFi", group: "More brands", gateway: "192.168.1.1", factory_user: "ubnt", factory_hint: "ubnt", note: "UniFi OS consoles: local admin is set at setup, not ubnt/ubnt." },
  { brand: "MikroTik", group: "Popular", gateway: "192.168.88.1", factory_user: "admin", factory_hint: "\u2014", note: "Password blank by factory default." },
  { brand: "Zyxel", group: "Popular", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "1234", note: "ISP models may use a different password \u2014 check the sticker." },
  { brand: "Netis", group: "More brands", gateway: "192.168.1.1", factory_user: "guest", factory_hint: "guest", note: "Also reachable at netis.cc." },
  { brand: "Mercusys", group: "Popular", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Also reachable at mwlogin.net." },
  { brand: "Totolink", group: "Popular", gateway: "192.168.0.1", factory_user: "admin", factory_hint: "admin", note: "Also reachable at itotolink.net." },
  { brand: "Edimax", group: "More brands", gateway: "192.168.2.1", factory_user: "admin", factory_hint: "1234", note: "Some models use 192.168.1.1." },
  { brand: "Buffalo", group: "More brands", gateway: "192.168.11.1", factory_user: "admin", factory_hint: "password", note: "Also reachable at 192.168.11.1; user may be root." },
  { brand: "AVM Fritz!Box", group: "ISP-ONT", gateway: "192.168.178.1", factory_user: "\u2014", factory_hint: "\u2014", note: "Password is printed on the sticker under the device. Also fritz.box." },
  { brand: "Synology", group: "More brands", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "\u2014", note: "Router admin password is set at first setup (SRM)." },
  { brand: "Google Nest Wifi", group: "App-based Mesh", gateway: "192.168.86.1", factory_user: "\u2014", factory_hint: "\u2014", note: "App-managed only \u2014 no web admin login exists." },
  { brand: "Eero", group: "App-based Mesh", gateway: "192.168.4.1", factory_user: "\u2014", factory_hint: "\u2014", note: "App-managed only \u2014 no web admin login exists." },
  { brand: "Arris", group: "ISP-ONT", gateway: "192.168.0.1", factory_user: "admin", factory_hint: "password", note: "ISP models: password often on the sticker." },
  { brand: "Motorola", group: "ISP-ONT", gateway: "192.168.0.1", factory_user: "admin", factory_hint: "motorola", note: "Some models use 192.168.100.1." },
  { brand: "Technicolor", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "\u2014", note: "ISP firmware varies widely \u2014 check the sticker first." },
  { brand: "Sagemcom", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "ISP models often use an ISP-set password." },
  { brand: "ZTE", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "ISP models: user admin, password often printed on the sticker." },
  { brand: "Nokia", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "\u2014", note: "ISP-provided password \u2014 printed on the sticker." },
  { brand: "Sercomm", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Mostly ISP-supplied; defaults vary by operator." },
  { brand: "Arcadyan", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Mostly ISP-supplied; defaults vary by operator." },
  { brand: "Hitron", group: "ISP-ONT", gateway: "192.168.0.1", factory_user: "cusadmin", factory_hint: "password", note: "ISP models: check the sticker for the admin password." },
  { brand: "Compal", group: "ISP-ONT", gateway: "192.168.0.1", factory_user: "admin", factory_hint: "password", note: "ISP models: check the sticker." },
  { brand: "Ubee", group: "ISP-ONT", gateway: "192.168.0.1", factory_user: "user", factory_hint: "user", note: "Admin user is often admin / printed on the sticker." },
  { brand: "Calix", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "ISP-supplied; defaults vary by operator." },
  { brand: "Adtran", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "password", note: "Some models: admin / admin." },
  { brand: "Peplink", group: "More brands", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Balance/Soho series factory default." },
  { brand: "Grandstream", group: "More brands", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "GWN series factory default." },
  { brand: "EnGenius", group: "More brands", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Some models use 192.168.0.1." },
  { brand: "TRENDnet", group: "More brands", gateway: "192.168.10.1", factory_user: "admin", factory_hint: "admin", note: "Some models use 192.168.1.1." },
  { brand: "Amped Wireless", group: "More brands", gateway: "192.168.3.1", factory_user: "admin", factory_hint: "admin", note: "Also reachable at setup.ampedwireless.com." },
  { brand: "Medialink", group: "More brands", gateway: "192.168.0.1", factory_user: "admin", factory_hint: "admin", note: "Also reachable at 192.168.1.1 on some models." },
  { brand: "Rosewill", group: "More brands", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "Also reachable at 192.168.0.1 on some models." },
  { brand: "Alcatel-Lucent", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "ISP-supplied; defaults vary by operator." },
  { brand: "Casa Systems", group: "ISP-ONT", gateway: "192.168.1.1", factory_user: "admin", factory_hint: "admin", note: "ISP-supplied cable gateways; check the sticker." },
  { brand: 'Other', group: 'Other', gateway: null, factory_user: '—', factory_hint: '—', note: 'Check the sticker on your router for its gateway IP and factory login.' },
]);

export const ROUTER_LOGIN_RULES = Object.freeze({
  login: 'Open the router\'s own IP in your browser and log in on the router\'s own page.',
  password_field: null, // the app has no router-password field, by design
  nothing_saved_or_sent: true,
  owner_only_switches: ['block', 'pause', 'bedtime', 'reboot'],
  guest_lock_label: 'Owner login required',
  protected: 'Your own device and the gateway/router are Protected and can never be blocked.',
});

export function searchRouters(query = '') {
  const q = String(query).trim().toLowerCase();
  if (!q) return [...ROUTER_BRANDS];
  return ROUTER_BRANDS.filter((r) => r.brand.toLowerCase().includes(q));
}

export function routerLookup(brand) {
  const row = ROUTER_BRANDS.find((r) => r.brand.toLowerCase() === String(brand || '').toLowerCase())
    || ROUTER_BRANDS[ROUTER_BRANDS.length - 1]; // Other
  return {
    ...row,
    login_url: row.gateway ? `http://${row.gateway}/` : null,
    rules: ROUTER_LOGIN_RULES,
    forgot_password_help: forgotPasswordHelp(row),
  };
}

export function forgotPasswordHelp(row) {
  return [
    `Sticker first: the factory login for ${row.brand} is printed on the router sticker; table hint — user "${row.factory_user}", password "${row.factory_hint}". ${row.note}`,
    'App/account-managed routers: use the vendor app or account email recovery; the app cannot recover a router password.',
    'Last resort: hold the reset button for 10 seconds for a factory reset. WARNING: this wipes ALL settings (Wi-Fi name/password, ISP configuration) — you will set the router up again from scratch.',
  ];
}

// Owner-only switches: guests see them locked, never operable.
export function switchState({ isOwner }) {
  return ROUTER_LOGIN_RULES.owner_only_switches.map((name) => ({
    name,
    locked: !isOwner,
    label: isOwner ? null : ROUTER_LOGIN_RULES.guest_lock_label,
  }));
}

// Code-level refusal: own device + gateway can never be blocked.
export function canBlockDevice({ deviceIp = null, ownDeviceIp = null, gatewayIp = null, isGateway = false, isOwnDevice = false } = {}) {
  if (isGateway || isOwnDevice) return { allowed: false, protected: true, reason: 'Protected: your own device and the gateway/router can never be blocked.' };
  if (deviceIp && ownDeviceIp && deviceIp === ownDeviceIp) return { allowed: false, protected: true, reason: 'Protected: this is your own device.' };
  if (deviceIp && gatewayIp && deviceIp === gatewayIp) return { allowed: false, protected: true, reason: 'Protected: this is the gateway/router.' };
  return { allowed: true, protected: false, reason: null };
}
