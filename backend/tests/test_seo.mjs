/**
 * SEO head/robots/sitemap assertions (2026-12-19).
 * Pins truthful metadata: canonical, OG/Twitter, JSON-LD free offer,
 * no fake ratings/users, real robots.txt + sitemap.xml, IndexNow key file.
 */
import { readFileSync, existsSync } from 'node:fs';

let passed = 0; let failed = 0;
function ok(cond, name) {
  if (cond) { passed += 1; console.log(`PASS  ${name}`); }
  else { failed += 1; console.log(`FAIL  ${name}`); }
}
const fe = (p) => readFileSync(new URL(`../../frontend/${p}`, import.meta.url), 'utf8');
const index = fe('index.html');
const head = index.slice(0, index.indexOf('</head>'));

ok(head.includes('<title>FS AI NetMonitor'), 'title present');
ok(head.includes('name="description"'), 'description present');
ok(head.includes('name="robots" content="index, follow"'), 'meta robots index,follow');
ok(head.includes('rel="canonical" href="https://fs-ai-netmonitor.pages.dev/"'), 'canonical homepage');
for (const p of ['og:type', 'og:site_name', 'og:title', 'og:description', 'og:url', 'og:locale'])
  ok(head.includes(`property="${p}"`), `${p} present`);
ok(head.includes('og:locale:alternate" content="bn_BD"'), 'og bn alternate');
for (const n of ['twitter:card', 'twitter:title', 'twitter:description'])
  ok(head.includes(`name="${n}"`), `${n} present`);

const m = head.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
ok(!!m, 'JSON-LD block present');
let ld = null;
try { ld = JSON.parse(m[1]); } catch { /* handled below */ }
ok(!!ld, 'JSON-LD parses');
ok(ld && ld['@type'] === 'SoftwareApplication', 'JSON-LD SoftwareApplication');
ok(ld && ld.offers && ld.offers.price === '0', 'JSON-LD free offer price 0');
ok(ld && Array.isArray(ld.inLanguage) && ld.inLanguage.includes('en') && ld.inLanguage.includes('bn'), 'JSON-LD en+bn');
ok(ld && !('aggregateRating' in ld) && !('review' in ld), 'JSON-LD no fake ratings/reviews');
ok(!/aggregateRating|ratingValue|userCount|downloadCount/.test(head), 'head no fake rating/user claims');

ok(existsSync(new URL('../../frontend/robots.txt', import.meta.url)), 'robots.txt exists');
const robots = fe('robots.txt');
ok(robots.includes('User-agent: *') && robots.includes('Allow: /'), 'robots allow all');
ok(robots.includes('Sitemap: https://fs-ai-netmonitor.pages.dev/sitemap.xml'), 'robots sitemap line');
ok(!robots.includes('Disallow: /\n'), 'robots no blanket disallow');
ok(robots.includes('Disallow: /api/'), 'robots disallow api');
ok(robots.includes('Disallow: /backups-'), 'robots disallow backups');

ok(existsSync(new URL('../../frontend/sitemap.xml', import.meta.url)), 'sitemap.xml exists');
const sitemap = fe('sitemap.xml');
ok(sitemap.startsWith('<?xml'), 'sitemap is XML');
ok(sitemap.includes('<loc>https://fs-ai-netmonitor.pages.dev/</loc>'), 'sitemap homepage loc');
ok(!sitemap.includes('#'), 'sitemap no hash routes (SPA honesty)');

const key = 'f846f5cbcc64928b05939e18feee511e';
ok(existsSync(new URL(`../../frontend/${key}.txt`, import.meta.url)), 'IndexNow key file exists');
ok(fe(`${key}.txt`).trim() === key, 'IndexNow key file content matches name');

console.log(`\nSEO tests: ${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
