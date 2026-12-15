// Builds the published site into _site/.
//
//   node build/build.mjs          (from the repo folder; the result lands in ./_site)
//
// What it does:
//   1. copies the site's files as they are
//   2. writes one real page per listing, /equipment/<name>/index.html, with that machine's own title,
//      description, share picture and Google data, and with its content already in the page
//   3. writes the home page with its content already in it, plus 404.html, sitemap.xml and robots.txt
//
// It needs no packages. The listing pages are drawn by the site's own script (the one inside index.html),
// which is run here once. So a change to how a listing looks is only ever made in index.html.
// GitHub runs this on every push to main (.github/workflows/deploy.yml), including saves from /admin/.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const OUT = path.resolve(ROOT, outArg > -1 ? process.argv[outArg + 1] : '_site');
const SITE = 'https://usedextraction.com';
const NAME = 'Used Extraction Co.';
const MARKER = '.built-by-build-mjs';
const SKIP = new Set(['build', '_site', 'node_modules', 'README.md']);   // plus anything whose name starts with a dot
const warnings = [];
const warn = (m) => { warnings.push(m); console.warn('  ! ' + m); };

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const abs = (u) => (/^https?:\/\//.test(u) ? u : SITE + (String(u).startsWith('/') ? u : '/' + u));
const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
function clip(s, n) {
  s = tidy(s);
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1), sp = cut.lastIndexOf(' ');
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.—-]+$/, '') + '…';
}
const ld = (obj) => '<script type="application/ld+json">' + JSON.stringify(obj).replace(/</g, '\\u003c') + '</script>';
function priceNumber(p) {
  const s = String(p ?? '');
  if (!s || /request|quote|call/i.test(s)) return null;
  const m = /([0-9][0-9,]*(?:\.[0-9]{1,2})?)/.exec(s);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}
function availability(status) {
  const k = String(status || 'Available').toLowerCase();
  if (k === 'sold') return 'https://schema.org/SoldOut';
  if (k === 'coming soon') return 'https://schema.org/PreOrder';
  if (k === 'pending') return 'https://schema.org/LimitedAvailability';
  return 'https://schema.org/InStock';
}
function condition(c) {
  const k = String(c || '').toLowerCase();
  if (/refurb|rebuilt|recondition/.test(k)) return 'https://schema.org/RefurbishedCondition';
  if (/\bnew\b/.test(k) && !/like new/.test(k)) return 'https://schema.org/NewCondition';
  return 'https://schema.org/UsedCondition';
}

// ---------- 1. start a clean output folder and copy the site's own files ----------
if (fs.existsSync(OUT)) {
  // only ever empty a folder this script made itself
  if (!fs.existsSync(path.join(OUT, MARKER))) { console.error('Refusing to build into ' + OUT + ': it exists and was not made by this script.'); process.exit(1); }
  fs.rmSync(OUT, { recursive: true, force: true });
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, MARKER), '');
for (const name of fs.readdirSync(ROOT)) {
  if (name.startsWith('.') || SKIP.has(name)) continue;
  if (path.resolve(ROOT, name) === OUT) continue;
  fs.cpSync(path.join(ROOT, name), path.join(OUT, name), { recursive: true });
}

// ---------- 2. read the page and the listings ----------
const tpl = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'listings.json'), 'utf8'));   // a broken listings file stops the build: the live site then stays as it was
if (!/<!-- seo:start[\s\S]*?<!-- seo:end -->/.test(tpl) || !/<main id="app">[\s\S]*?<\/main>/.test(tpl)) {
  console.error('index.html is missing its seo:start / seo:end block or its <main id="app">. Nothing built.'); process.exit(1);
}

// ---------- 3. run the site's own script, so the pages are drawn by the same code visitors run ----------
let app = null;
try {
  const m = /<script id="app-js">([\s\S]*?)<\/script>/.exec(tpl);
  if (!m) throw new Error('no <script id="app-js"> in index.html');
  // a stand-in for the browser: anything asked of it answers with itself and does nothing
  const any = new Proxy(function () {}, {
    get: (t, p) => (p === Symbol.toPrimitive ? () => '' : p === 'then' ? undefined : p === 'length' ? 0 : any),
    set: () => true, has: () => true, deleteProperty: () => true, apply: () => any, construct: () => any,
  });
  const box = {
    console, document: any, navigator: any, history: any,
    screen: { width: 1280, height: 800 }, performance: { now: () => 0 },
    location: { hash: '', pathname: '/', search: '', origin: SITE, href: SITE + '/', replace() {} },
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1, scrollY: 0,
    addEventListener() {}, removeEventListener() {}, scrollTo() {},
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    fetch: () => new Promise(() => {}),
  };
  box.window = box; box.self = box;
  vm.createContext(box);
  vm.runInContext(m[1], box, { filename: 'index.html#app-js', timeout: 10000 });
  for (const fn of ['setListings', 'viewDetail', 'viewHome', 'viewNotFound', 'hashOf']) {
    if (typeof box[fn] !== 'function') throw new Error('the page script has no ' + fn + '()');
  }
  app = box;
} catch (err) {
  warn('Could not run the page script (' + err.message + '). Pages are built without their content written in; they still work, the browser draws them.');
}

// the same clean-up the browser does: hidden machines dropped, every machine given its address
let listings;
if (app) listings = app.setListings(data);
else {
  const seen = new Set();
  listings = (data.items || []).filter((l) => l && String(l.status || '').toLowerCase() !== 'hidden');
  for (const l of listings) {
    const base = String(l.slug || l.title || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'item';
    let s = base, n = 2; while (seen.has(s)) s = base + '-' + n++;
    seen.add(s); l.slug = s; l.images = [].concat(l.images || []);
  }
}

// ---------- 4. page writer ----------
function page(head, body) {
  let html = tpl.replace(/<!-- seo:start[\s\S]*?<!-- seo:end -->/, () => head);
  if (body != null) {
    const pre = app.hashOf(body);
    html = html.replace(/<main id="app">[\s\S]*?<\/main>/, () => '<main id="app" data-pre="' + pre + '">' + body + '</main>');
  }
  return html;
}
function draw(fn, ...args) {
  if (!app) return null;
  try { const html = app[fn](...args); return typeof html === 'string' && html ? html : null; }
  catch (err) { warn(fn + '(' + args.join(',') + ') failed: ' + err.message); return null; }
}
function write(rel, text) {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}
function social({ type, title, desc, url, image }) {
  return [
    '<link rel="canonical" href="' + esc(url) + '">',
    '<meta property="og:type" content="' + type + '">',
    '<meta property="og:site_name" content="' + esc(NAME) + '">',
    '<meta property="og:title" content="' + esc(title) + '">',
    '<meta property="og:description" content="' + esc(desc) + '">',
    '<meta property="og:url" content="' + esc(url) + '">',
    '<meta property="og:image" content="' + esc(image || SITE + '/icon-512.png') + '">',
    '<meta name="twitter:card" content="' + (image ? 'summary_large_image' : 'summary') + '">',
  ];
}

// ---------- 5. home page ----------
const homeTitle = tidy((/<title>([\s\S]*?)<\/title>/.exec(tpl) || [])[1] || NAME);                       // already HTML-escaped in the file
const homeDesc = tidy((/<meta name="description" content="([^"]*)"/.exec(tpl) || [])[1] || '');           // already HTML-escaped in the file
const featured = listings.find((l) => l.featured) || listings[0];
const homeImage = featured && featured.images[0] ? abs(featured.images[0]) : null;
const homeHead = [
  '<!-- seo:start -->',
  '<title>' + homeTitle + '</title>',
  '<meta name="description" content="' + homeDesc + '">',
  ...social({ type: 'website', title: 'Used Extraction Co. — Used Extraction, Distillation & Processing Equipment', desc: homeDesc.replace(/&amp;/g, '&'), url: SITE + '/', image: homeImage }),
  ld({ '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', '@id': SITE + '/#org', name: NAME, alternateName: 'Used Extraction', url: SITE + '/', logo: SITE + '/icon-512.png', email: 'sales@usedextraction.com', telephone: '+1-714-253-7596',
      address: { '@type': 'PostalAddress', addressLocality: 'Anaheim', addressRegion: 'CA', addressCountry: 'US' } },
    { '@type': 'WebSite', '@id': SITE + '/#site', name: 'Used Extraction', alternateName: [NAME, 'usedextraction.com'], url: SITE + '/', publisher: { '@id': SITE + '/#org' } },
  ] }),
  '<!-- seo:end -->',
].join('\n');
write('index.html', page(homeHead, draw('viewHome')));

// ---------- 6. one page per listing ----------
const urls = [SITE + '/'];
let made = 0;
for (const l of listings) {
  try {
    const url = SITE + '/equipment/' + encodeURIComponent(l.slug) + '/';
    const sold = String(l.status || '').toLowerCase() === 'sold';
    const title = tidy(l.seo_title) || tidy(l.title) + (sold ? ' (Sold)' : ' for Sale') + ' | Used Extraction';
    const desc = clip(tidy(l.seo_description) || l.short || l.overview || tidy(l.title) + ': used ' + String(l.category || 'processing').toLowerCase() + ' equipment from Used Extraction Co. in Anaheim, CA.', 300);
    const images = (l.images || []).filter(Boolean).map(abs);
    const head = ['<!-- seo:start -->', '<title>' + esc(title) + '</title>', '<meta name="description" content="' + esc(desc) + '">',
      ...social({ type: 'product', title: tidy(l.title), desc, url, image: images[0] })];
    const price = priceNumber(l.price);
    if (price) {   // Google only accepts product data that carries a price
      const product = { '@context': 'https://schema.org', '@type': 'Product', name: tidy(l.title), description: clip(l.overview || l.short || l.title, 4000), url,
        category: [l.category, l.subcategory].filter(Boolean).join(' > '), itemCondition: condition(l.condition) };
      if (images.length) product.image = images.slice(0, 10);
      if (l.manufacturer) product.brand = { '@type': 'Brand', name: tidy(l.manufacturer) };
      if (l.model) product.model = tidy(l.model);
      product.offers = { '@type': 'Offer', url, priceCurrency: 'USD', price, availability: availability(l.status), itemCondition: condition(l.condition), seller: { '@type': 'Organization', name: NAME, url: SITE + '/' } };
      head.push(ld(product));
    }
    head.push(ld({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: SITE + '/' },
      { '@type': 'ListItem', position: 2, name: tidy(l.title), item: url },
    ] }));
    head.push('<!-- seo:end -->');
    const body = draw('viewDetail', l.slug);
    if (body && !body.includes(esc(l.title))) warn('the drawn page for "' + l.slug + '" does not mention its own title');
    write(path.join('equipment', l.slug, 'index.html'), page(head.join('\n'), body));
    urls.push(url); made++;
  } catch (err) { warn('listing "' + (l && l.slug) + '" skipped: ' + err.message); }
}

// ---------- 7. not-found page, sitemap, robots ----------
write('404.html', page(['<!-- seo:start -->', '<title>Page not found | ' + NAME + '</title>', '<meta name="robots" content="noindex">', '<!-- seo:end -->'].join('\n'), draw('viewNotFound')));
write('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  urls.map((u) => '  <url><loc>' + esc(u) + '</loc></url>').join('\n') + '\n</urlset>\n');
write('robots.txt', 'User-agent: *\nAllow: /\n\nSitemap: ' + SITE + '/sitemap.xml\n');
// Cloudflare Pages reads _headers. This rule keeps the spare *.pages.dev copy of the site out of search
// engines; the real address is not affected. Other hosts just serve it as a small text file.
write('_headers', '# Keep the *.pages.dev copy of the site out of search results. The real address is not affected.\nhttps://:project.pages.dev/*\n  X-Robots-Tag: noindex\n');

console.log('Built ' + path.relative(ROOT, OUT) + '/: home page + ' + made + ' listing pages (' + (app ? 'content written in' : 'head tags only') + '), 404.html, sitemap.xml (' + urls.length + ' addresses), robots.txt' +
  (warnings.length ? ' — ' + warnings.length + ' warning(s) above' : ''));
