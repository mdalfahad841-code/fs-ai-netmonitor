/* FS AI NetMonitor — Phase 4 router login lookup data table (P4-T16, A-24).
   44 brands. Factory defaults only — the values printed on the router's
   sticker / in the vendor's public manual. Defaults vary by model, hardware
   version and ISP firmware: the sticker on YOUR router wins over this table.
   No vendor affiliation or endorsement is claimed. No password is asked for,
   stored, or sent by this app: login happens on the router's own page, at the
   router's own IP, by the router owner only. "—" = no factory default; the
   password is set at first setup or printed on the device sticker.
   Unresolved conflict C-10 recorded in WAVE-C-COMPLETION.md: Roadmap §7.1
   deliverable 6.9 / OD-22 place the Fix Guide lookup decision in Phase 6;
   this Phase 4 data-table/lookup scope is the A-24 approval. Unreconciled. */
window.NM_ROUTERS = [
{brand:"TP-Link",       gateway:"192.168.0.1",   user:"admin",    pass:"admin",    note:"Some models use 192.168.1.1.", noteBn:"কিছু মডেলে 192.168.1.1।"},
{brand:"Netgear",       gateway:"192.168.1.1",   user:"admin",    pass:"password", note:"Newer models: password printed on the sticker.", noteBn:"নতুন মডেল: পাসওয়ার্ড স্টিকারে ছাপা।"},
{brand:"Linksys",       gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Older models: user blank, password admin.", noteBn:"পুরোনো মডেল: ব্যবহারকারী খালি, পাসওয়ার্ড admin।"},
{brand:"ASUS",          gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Also reachable at router.asus.com.", noteBn:"router.asus.com দিয়েও পৌঁছানো যায়।"},
{brand:"D-Link",        gateway:"192.168.1.1",   user:"admin",    pass:"—",        note:"Password blank on most models; some use 192.168.0.1.", noteBn:"বেশিরভাগ মডেলে পাসওয়ার্ড খালি; কিছুতে 192.168.0.1।"},
{brand:"Cisco",         gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Small-business models: cisco / cisco.", noteBn:"ছোট-ব্যবসার মডেল: cisco / cisco।"},
{brand:"Huawei",        gateway:"192.168.3.1",   user:"admin",    pass:"admin",    note:"ISP models often use 192.168.1.1 and an ISP-set password.", noteBn:"ISP মডেলে প্রায়ই 192.168.1.1 আর ISP-ঠিক করা পাসওয়ার্ড।"},
{brand:"Xiaomi",        gateway:"192.168.31.1",  user:"—",        pass:"—",        note:"No factory password — set at first setup in the Mi WiFi app.", noteBn:"কোনো ফ্যাক্টরি পাসওয়ার্ড নেই — Mi WiFi অ্যাপে প্রথম সেটআপে ঠিক হয়।"},
{brand:"Tenda",         gateway:"192.168.0.1",   user:"admin",    pass:"admin",    note:"Also reachable at tendawifi.com.", noteBn:"tendawifi.com দিয়েও পৌঁছানো যায়।"},
{brand:"Belkin",        gateway:"192.168.2.1",   user:"admin",    pass:"—",        note:"Password blank on most models.", noteBn:"বেশিরভাগ মডেলে পাসওয়ার্ড খালি।"},
{brand:"Ubiquiti UniFi",gateway:"192.168.1.1",   user:"ubnt",     pass:"ubnt",     note:"UniFi OS consoles: local admin is set at setup, not ubnt/ubnt.", noteBn:"UniFi OS কনসোল: লোকাল অ্যাডমিন সেটআপে ঠিক হয়, ubnt/ubnt নয়।"},
{brand:"MikroTik",      gateway:"192.168.88.1",  user:"admin",    pass:"—",        note:"Password blank by factory default.", noteBn:"ফ্যাক্টরি ডিফল্টে পাসওয়ার্ড খালি।"},
{brand:"Zyxel",         gateway:"192.168.1.1",   user:"admin",    pass:"1234",     note:"ISP models may use a different password — check the sticker.", noteBn:"ISP মডেলে অন্য পাসওয়ার্ড হতে পারে — স্টিকার দেখুন।"},
{brand:"Netis",         gateway:"192.168.1.1",   user:"guest",    pass:"guest",    note:"Also reachable at netis.cc.", noteBn:"netis.cc দিয়েও পৌঁছানো যায়।"},
{brand:"Mercusys",      gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Also reachable at mwlogin.net.", noteBn:"mwlogin.net দিয়েও পৌঁছানো যায়।"},
{brand:"Totolink",      gateway:"192.168.0.1",   user:"admin",    pass:"admin",    note:"Also reachable at itotolink.net.", noteBn:"itotolink.net দিয়েও পৌঁছানো যায়।"},
{brand:"Edimax",        gateway:"192.168.2.1",   user:"admin",    pass:"1234",     note:"Some models use 192.168.1.1.", noteBn:"কিছু মডেলে 192.168.1.1।"},
{brand:"Buffalo",       gateway:"192.168.11.1",  user:"admin",    pass:"password", note:"Also reachable at 192.168.11.1; user may be root.", noteBn:"192.168.11.1 দিয়েও পৌঁছানো যায়; ব্যবহারকারী root হতে পারে।"},
{brand:"AVM Fritz!Box", gateway:"192.168.178.1", user:"—",        pass:"—",        note:"Password is printed on the sticker under the device. Also fritz.box.", noteBn:"পাসওয়ার্ড ডিভাইসের নিচের স্টিকারে ছাপা। fritz.box-ও।"},
{brand:"Synology",      gateway:"192.168.1.1",   user:"admin",    pass:"—",        note:"Router admin password is set at first setup (SRM).", noteBn:"রাউটার অ্যাডমিন পাসওয়ার্ড প্রথম সেটআপে ঠিক হয় (SRM)।"},
{brand:"Google Nest Wifi", gateway:"192.168.86.1", user:"—",      pass:"—",        note:"App-managed only — no web admin login exists.", noteBn:"শুধু অ্যাপে পরিচালিত — কোনো ওয়েব অ্যাডমিন লগইন নেই।"},
{brand:"Eero",          gateway:"192.168.4.1",   user:"—",        pass:"—",        note:"App-managed only — no web admin login exists.", noteBn:"শুধু অ্যাপে পরিচালিত — কোনো ওয়েব অ্যাডমিন লগইন নেই।"},
{brand:"Arris",         gateway:"192.168.0.1",   user:"admin",    pass:"password", note:"ISP models: password often on the sticker.", noteBn:"ISP মডেল: পাসওয়ার্ড প্রায়ই স্টিকারে।"},
{brand:"Motorola",      gateway:"192.168.0.1",   user:"admin",    pass:"motorola", note:"Some models use 192.168.100.1.", noteBn:"কিছু মডেলে 192.168.100.1।"},
{brand:"Technicolor",   gateway:"192.168.1.1",   user:"admin",    pass:"—",        note:"ISP firmware varies widely — check the sticker first.", noteBn:"ISP ফার্মওয়্যার অনেক বদলায় — আগে স্টিকার দেখুন।"},
{brand:"Sagemcom",      gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"ISP models often use an ISP-set password.", noteBn:"ISP মডেলে প্রায়ই ISP-ঠিক করা পাসওয়ার্ড।"},
{brand:"ZTE",           gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"ISP models: user admin, password often printed on the sticker.", noteBn:"ISP মডেল: ব্যবহারকারী admin, পাসওয়ার্ড প্রায়ই স্টিকারে ছাপা।"},
{brand:"Nokia",         gateway:"192.168.1.1",   user:"admin",    pass:"—",        note:"ISP-provided password — printed on the sticker.", noteBn:"ISP-দেওয়া পাসওয়ার্ড — স্টিকারে ছাপা।"},
{brand:"Sercomm",       gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Mostly ISP-supplied; defaults vary by operator.", noteBn:"বেশিরভাগ ISP-সরবরাহ করা; অপারেটর অনুযায়ী ডিফল্ট বদলায়।"},
{brand:"Arcadyan",      gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Mostly ISP-supplied; defaults vary by operator.", noteBn:"বেশিরভাগ ISP-সরবরাহ করা; অপারেটর অনুযায়ী ডিফল্ট বদলায়।"},
{brand:"Hitron",        gateway:"192.168.0.1",   user:"cusadmin", pass:"password", note:"ISP models: check the sticker for the admin password.", noteBn:"ISP মডেল: অ্যাডমিন পাসওয়ার্ডের জন্য স্টিকার দেখুন।"},
{brand:"Compal",        gateway:"192.168.0.1",   user:"admin",    pass:"password", note:"ISP models: check the sticker.", noteBn:"ISP মডেল: স্টিকার দেখুন।"},
{brand:"Ubee",          gateway:"192.168.0.1",   user:"user",     pass:"user",     note:"Admin user is often admin / printed on the sticker.", noteBn:"অ্যাডমিন ব্যবহারকারী প্রায়ই admin / স্টিকারে ছাপা।"},
{brand:"Calix",         gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"ISP-supplied; defaults vary by operator.", noteBn:"ISP-সরবরাহ করা; অপারেটর অনুযায়ী ডিফল্ট বদলায়।"},
{brand:"Adtran",        gateway:"192.168.1.1",   user:"admin",    pass:"password", note:"Some models: admin / admin.", noteBn:"কিছু মডেল: admin / admin।"},
{brand:"Peplink",       gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Balance/Soho series factory default.", noteBn:"Balance/Soho সিরিজের ফ্যাক্টরি ডিফল্ট।"},
{brand:"Grandstream",   gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"GWN series factory default.", noteBn:"GWN সিরিজের ফ্যাক্টরি ডিফল্ট।"},
{brand:"EnGenius",      gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Some models use 192.168.0.1.", noteBn:"কিছু মডেলে 192.168.0.1।"},
{brand:"TRENDnet",      gateway:"192.168.10.1",  user:"admin",    pass:"admin",    note:"Some models use 192.168.1.1.", noteBn:"কিছু মডেলে 192.168.1.1।"},
{brand:"Amped Wireless",gateway:"192.168.3.1",   user:"admin",    pass:"admin",    note:"Also reachable at setup.ampedwireless.com.", noteBn:"setup.ampedwireless.com দিয়েও পৌঁছানো যায়।"},
{brand:"Medialink",     gateway:"192.168.0.1",   user:"admin",    pass:"admin",    note:"Also reachable at 192.168.1.1 on some models.", noteBn:"কিছু মডেলে 192.168.1.1 দিয়েও পৌঁছানো যায়।"},
{brand:"Rosewill",      gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"Also reachable at 192.168.0.1 on some models.", noteBn:"কিছু মডেলে 192.168.0.1 দিয়েও পৌঁছানো যায়।"},
{brand:"Alcatel-Lucent",gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"ISP-supplied; defaults vary by operator.", noteBn:"ISP-সরবরাহ করা; অপারেটর অনুযায়ী ডিফল্ট বদলায়।"},
{brand:"Casa Systems",  gateway:"192.168.1.1",   user:"admin",    pass:"admin",    note:"ISP-supplied cable gateways; check the sticker.", noteBn:"ISP-সরবরাহ করা কেবল গেটওয়ে; স্টিকার দেখুন।"}
];
