// The advertiser's media kit page as a full website: reach, audience, commercials (rate tables), why
// partner, the PDFs and contact. The words and rates are NOT in this file, because this repository is
// public: they are kept in KV under "kit:content" (see KitContent below) and only appear on a valid link.
//   A rate section belongs to one PDF (files: [id]). It shows only when that PDF was picked for the link,
//   and only while the PDF is not newer than the saved rates, so a page never shows rates older than its PDF.
import type { KitFile, KitLink, KitSettings } from './mediakit.ts'

export interface KitRow {
  name: string
  detail?: string
  rate: string
  /** Where the ad sits on the website picture: top, start, video, end, side, sky or float. */
  slot?: string
  /** Not bookable now (for example "Sold"). */
  off?: boolean
}
export interface KitSection {
  id: string
  files: string[]
  title: string
  text: string
  rows: KitRow[]
  /** "website" draws the page with its ad places; "cover" shows a magazine cover. */
  picture?: 'website' | 'cover'
  cover?: string
  coverNote?: string
  listTitle?: string
  list?: string[]
}
export interface KitContent {
  updatedAt: string
  title: string
  covers: string[]
  numbers: { n: string; t: string }[]
  audience: { t: string; d: string }[]
  platforms: { t: string; d: string }[]
  sections: KitSection[]
  why: { t: string; d: string }[]
  coverage: string[]
  source?: string
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** The rate sections this link may show. */
export function sectionsFor(content: KitContent, files: Pick<KitFile, 'id' | 'updated_at'>[]): KitSection[] {
  const saved = Date.parse(content.updatedAt)
  const ok = new Set(files.filter((f) => Date.parse(f.updated_at) <= saved).map((f) => f.id))
  return content.sections.filter((s) => s.files.some((id) => ok.has(id)))
}

export const SITE_STYLE = `
:root{--ink:#17171a;--mute:#5c5c63;--line:#dcdad5;--orange:#fba519;--paper:#fff;--soft:#f5f4f1;--slab:'Roboto Slab',Rockwell,Georgia,serif;--sans:Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
*{box-sizing:border-box;min-width:0}html{-webkit-text-size-adjust:100%;scroll-padding-top:130px}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 var(--sans);overflow-x:clip}
a{color:inherit}img{max-width:100%;height:auto;display:block}h1,h2,h3,p,ul,dl,dd,figure{margin:0}ul{list-style:none;padding:0}
.in{max-width:1180px;margin:0 auto;padding:0 max(20px,env(safe-area-inset-left,0px))}
:focus-visible{outline:3px solid #1c62d6;outline-offset:3px}
.top{position:sticky;top:0;z-index:5;background:var(--ink);color:#fff}
.top .in{display:flex;align-items:center;gap:28px;min-height:72px}
.top img{height:42px;width:auto}
.top nav{display:flex;gap:4px;margin-left:auto;overflow-x:auto;scrollbar-width:none}
.top nav::-webkit-scrollbar{display:none}
.top nav a{flex:none;padding:12px 13px;font-size:15px;font-weight:500;text-decoration:none;color:#e9e8e4}
.top nav a:hover{color:var(--orange)}
h1,h2,h3{font-family:var(--slab);text-wrap:balance}
h1{font-weight:800;font-size:clamp(38px,5.4vw,66px);line-height:1.04;letter-spacing:-.025em}
h2{font-weight:800;font-size:clamp(30px,3.8vw,46px);line-height:1.1;letter-spacing:-.02em}
h3{font-weight:700;font-size:22px;line-height:1.25;letter-spacing:-.01em}
.hero{background:var(--orange);overflow:hidden}
.hero .in{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);gap:56px;align-items:center;padding-top:64px;padding-bottom:64px}
.for{font-size:18px;margin-bottom:20px}.for strong{font-weight:700}
.intro{margin-top:22px;font-size:17.5px;max-width:56ch}
.btns{display:flex;flex-wrap:wrap;gap:10px;margin-top:30px}
.btn{appearance:none;border:2px solid var(--ink);background:transparent;color:var(--ink);font:600 16px var(--sans);min-height:50px;padding:0 22px;border-radius:8px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center}
.btn.main{background:var(--ink);color:#fff}.btn:hover{background:var(--ink);color:#fff}.btn.main:hover{background:#000}
.stack{position:relative;height:clamp(330px,38vw,470px)}
.stack img{position:absolute;bottom:0;height:88%;width:auto;border-radius:3px;box-shadow:0 18px 34px rgba(90,48,0,.36)}
.stack img:nth-child(1){right:0;height:74%;bottom:7%}.stack img:nth-child(2){left:27%;height:81%;bottom:3.5%}.stack img:nth-child(3){left:0}
.band{padding:84px 0}.band.soft{background:var(--soft)}.band.dark{background:var(--ink);color:#fff}
.nums{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:32px}
.nums dt{font-family:var(--slab);font-weight:800;font-size:clamp(38px,5vw,62px);line-height:1;letter-spacing:-.035em}
.nums dd{margin-top:10px;font-size:16px;color:#cbcac6}.nums div{display:flex;flex-direction:column}
.dark .in{padding-top:0}.band.dark{padding:56px 0}
.lead{margin-top:14px;max-width:64ch;color:var(--mute);font-size:17px}
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 56px;margin-top:38px}
.facts>div{border-top:1px solid var(--line);padding:20px 0 24px}.facts p{margin-top:6px;color:var(--mute)}
.jump{display:flex;gap:22px;margin-top:22px;overflow-x:auto;padding-bottom:4px}.jump a{flex:none;font-weight:600;padding:10px 0;text-underline-offset:5px;text-decoration-thickness:2px;text-decoration-color:var(--orange)}
.rates{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:56px;align-items:start;padding-top:58px;margin-top:46px;border-top:2px solid var(--ink)}
.jump+.rates{margin-top:34px}
.rates.one{grid-template-columns:minmax(0,1fr)}
.rates p.t{margin-top:8px;color:var(--mute);max-width:62ch}
.rates h3{font-size:28px}
table{width:100%;border-collapse:collapse;margin-top:22px}
th{font-weight:500;font-size:14px;color:var(--mute);text-align:left;padding:0 0 10px}
td{border-top:1px solid var(--line);padding:14px 0;vertical-align:top}
th:last-child,td:last-child{text-align:right;padding-left:16px}
td b{display:block;font-weight:600;line-height:1.4}td small{display:block;font-size:14.5px;color:var(--mute);line-height:1.45;margin-top:2px}
td.r{font-family:var(--slab);font-weight:700;font-size:20px;letter-spacing:-.015em;white-space:nowrap;line-height:1.3;font-variant-numeric:tabular-nums}
td.r small{font-family:var(--sans);font-weight:400;letter-spacing:0}
tr.off td{color:#85858b}tr.off td.r{font-family:var(--sans);font-weight:500;font-size:16px}
.no{width:40px;padding-right:0}.no i{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--orange);font:700 14px var(--sans)}
.pic{position:sticky;top:110px}.pic figcaption{margin-top:12px;font-size:14.5px;color:var(--mute)}
.pic.cov img{width:min(100%,330px);box-shadow:0 14px 34px rgba(0,0,0,.2);border-radius:3px}
.site{background:#fff;border:1px solid #bdbbb5;border-radius:10px;padding:12px;display:grid;grid-template-columns:minmax(0,1fr) 27%;gap:10px;position:relative}
.site>*{border-radius:4px}.site .bar{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:8px}.site .bar img{height:24px;width:auto}
.ln{display:block;height:7px;border-radius:4px;background:#e4e2dd;margin:0 0 7px}.ln.b{height:12px;background:#cfcdc7}.bar .ln{width:42%;margin:0}
.ad{background:var(--orange);display:grid;place-items:center;font:700 15px var(--sans);border-radius:4px;min-height:32px}
.site .w{grid-column:1/-1}.col{display:grid;gap:9px;align-content:start}.ad.vid{aspect-ratio:16/9}.ad.sq{aspect-ratio:1}.ad.sky{min-height:150px;width:62%}
.more{margin-top:26px}.more h4{font:600 16px var(--sans);margin:0 0 6px}.more li{border-top:1px solid var(--line);padding:11px 0;color:#3c3c42}
.why{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:38px 44px;margin-top:40px}.why p{margin-top:8px;color:var(--mute)}
.cov-list{columns:3;column-gap:44px;margin-top:26px}.cov-list li{break-inside:avoid;border-top:1px solid var(--line);padding:11px 0}
.pdfs{display:grid;gap:0;margin-top:30px}
.pdf{display:grid;grid-template-columns:92px minmax(0,1fr) auto;gap:24px;align-items:center;border-top:1px solid var(--line);padding:20px 0}
.pdf .c{all:unset;cursor:pointer;display:block;width:92px;height:118px;background:#e6e4df top/cover no-repeat;border-radius:3px;box-shadow:0 4px 12px rgba(0,0,0,.14)}
.pdf .c:focus-visible{outline:3px solid #1c62d6;outline-offset:3px}.pdf p{color:var(--mute);font-size:15px;margin-top:4px}.pdf .btns{margin:0}
.talk{background:var(--orange);padding:78px 0}.talk .in{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:48px;align-items:end}
.talk dl{display:grid;gap:4px;font-size:18px}.talk dt{font-weight:700;font-size:20px}.talk dd{overflow-wrap:anywhere}.talk dd a{text-underline-offset:4px}
footer{background:var(--ink);color:#c5c4c0;font-size:14.5px;padding:34px 0 44px}footer p+p{margin-top:6px}
#viewer{position:fixed;inset:0;background:#2a2a2e;z-index:10;display:flex;flex-direction:column}#viewer[hidden]{display:none}
.vbar{display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--ink);color:#fff}
.vbar strong{flex:1;font-weight:600;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vbar .btn{border-color:rgba(255,255,255,.4);border-width:1px;color:#fff;padding:0 14px;min-height:44px;font-size:14px}#count{color:#cfcfca;font-size:14px;white-space:nowrap}
#pages{flex:1;overflow:auto;padding:16px 10px 40px;display:flex;flex-direction:column;align-items:center;gap:14px}
#pages .pg{background:#fff;width:min(100%,900px);box-shadow:0 4px 24px rgba(0,0,0,.35);position:relative}#pages canvas{display:block;width:100%;height:auto}.vmsg{color:#ddd;margin:40px auto;text-align:center}
@media (max-width:860px){
html{scroll-padding-top:122px}
.top .in{flex-wrap:wrap;gap:0;padding-top:10px}.top img{height:36px}.top nav{width:100%;margin:0 -13px}
.hero .in{grid-template-columns:minmax(0,1fr);gap:40px;padding-top:40px;padding-bottom:44px}.stack{height:min(88vw,400px)}
.band{padding:58px 0}.nums{grid-template-columns:repeat(2,minmax(0,1fr));gap:30px 22px}
.facts,.rates,.talk .in{grid-template-columns:minmax(0,1fr)}.rates{gap:30px;padding-top:40px}.pic{position:static}.pic.cov img{width:210px}
.why{grid-template-columns:repeat(2,minmax(0,1fr));gap:30px 28px}.cov-list{columns:2}
}
@media (max-width:560px){
.why{grid-template-columns:minmax(0,1fr)}.cov-list{columns:1}.hero .btn,.talk .btn{flex:1 1 100%}.rates h3{font-size:25px}
.pdf{grid-template-columns:76px minmax(0,1fr);gap:16px}.pdf .c{width:76px;height:98px}.pdf .btns{grid-column:1/-1}.pdf .btn{flex:1}td.r{font-size:18px}.no{width:36px}.vbar .hide-s{display:none}
}
@media print{.top{position:static}.top nav,.btns,#viewer{display:none}.band{padding:30px 0}}
`

function rateCell(r: KitRow): string {
  const m = /^(.*?)(?:\s*\/\s*(month))?$/i.exec(r.rate)!
  return r.off ? esc(r.rate) : `₹${esc(m[1].replace(/^₹\s*/, ''))}${m[2] ? '<small>per month</small>' : ''}`
}

/** A small drawing of an article page with the numbered ad places from the table. */
function sitePicture(rows: KitRow[], logo: string): string {
  const no = (slot: string) => rows.findIndex((r) => r.slot === slot) + 1
  const ad = (slot: string, cls = '') => (no(slot) ? `<span class="ad ${cls}">${no(slot)}</span>` : '')
  const lines = (...w: number[]) => `<div>${w.map((x) => `<span class="ln" style="width:${x}%"></span>`).join('')}</div>`
  return `<figure class="pic"><div class="site" role="img" aria-label="Where each numbered ad appears on an article page">
<div class="bar"><img src="${esc(logo)}" alt=""><span class="ln"></span></div>${ad('top', 'w')}
<div class="col"><div><span class="ln b"></span><span class="ln b" style="width:64%"></span></div>${ad('start')}${lines(100, 94, 98, 60)}${ad('video', 'vid')}${lines(100, 96, 72)}${ad('end')}</div>
<div class="col">${ad('side', 'sq')}${lines(100, 80)}${ad('sky', 'sky')}</div>${ad('float', 'w')}</div>
<figcaption>The numbers match the ad positions in the list. Number ${no('float') || ''} stays at the bottom of the screen while people scroll.</figcaption></figure>`
}

function section(s: KitSection, appUrl: string): string {
  const numbered = s.picture === 'website'
  const pic = numbered
    ? sitePicture(s.rows, `${appUrl}brand/logo.png`)
    : s.picture === 'cover' && s.cover
      ? `<figure class="pic cov"><img src="${esc(appUrl + s.cover)}" alt="Realty &amp; More magazine cover" loading="lazy" width="560" height="774">${s.coverNote ? `<figcaption>${esc(s.coverNote)}</figcaption>` : ''}</figure>`
      : ''
  const list = s.list?.length ? `<div class="more"><h4>${esc(s.listTitle ?? '')}</h4><ul>${s.list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''
  const side = pic || list
  return `<section class="rates${side ? '' : ' one'}" id="${esc(s.id)}"><div><h3>${esc(s.title)}</h3><p class="t">${esc(s.text)}</p>
<table><thead><tr>${numbered ? '<th class="no"><span aria-label="Number"></span></th>' : ''}<th>Position</th><th>Rate</th></tr></thead><tbody>${s.rows
    .map((r, i) => `<tr${r.off ? ' class="off"' : ''}>${numbered ? `<td class="no"><i>${i + 1}</i></td>` : ''}<td><b>${esc(r.name)}</b>${r.detail ? `<small>${esc(r.detail)}</small>` : ''}</td><td class="r">${rateCell(r)}</td></tr>`)
    .join('')}</tbody></table>${pic && list ? list : ''}</div>${pic || list}</section>`
}

export function siteBody(p: { link: KitLink; files: KitFile[]; settings: KitSettings; content: KitContent; appUrl: string; until: string; sizeOf: (n: number) => string; viewer: string }): string {
  const { link, files, settings: s, content: c, appUrl } = p
  const rates = sectionsFor(c, files)
  const digits = s.contactPhone.replace(/\D/g, '')
  const wa = digits ? (digits.length === 10 ? `91${digits}` : digits) : ''
  const hello = encodeURIComponent(`Hello, this is ${link.person ? `${link.person} from ` : ''}${link.company}. I have seen the Realty & More media kit and would like to know more.`)
  const talk = [
    wa && `<a class="btn main" href="https://wa.me/${wa}?text=${hello}" target="_blank" rel="noopener">WhatsApp us</a>`,
    s.contactPhone && `<a class="btn" href="tel:${esc(s.contactPhone.replace(/[^\d+]/g, ''))}">Call</a>`,
    s.contactEmail && `<a class="btn" href="mailto:${esc(s.contactEmail)}?subject=${encodeURIComponent(`Advertising with Realty & More: ${link.company}`)}">Email</a>`,
  ].filter(Boolean)
  const pairs = (a: { t: string; d: string }[]) => a.map((x) => `<div><h3>${esc(x.t)}</h3><p>${esc(x.d)}</p></div>`).join('')
  return `<header class="top"><div class="in"><a href="#top" aria-label="Realty &amp; More"><img src="${esc(appUrl)}brand/logo_white.png" alt="Realty &amp; More" width="75" height="42"></a>
<nav aria-label="Page"><a href="#audience">Audience</a>${rates.length ? '<a href="#commercials">Commercials</a>' : ''}<a href="#why">Why us</a><a href="#files">Rate cards</a><a href="#contact">Contact</a></nav></div></header>
<main id="top">
<section class="hero"><div class="in"><div><p class="for">Prepared for <strong>${esc(link.company)}</strong>${link.person ? `<br>Attention: ${esc(link.person)}` : ''}</p>
<h1>${esc(c.title)}</h1><p class="intro">${esc(s.intro)}</p>
<div class="btns">${rates.length ? '<a class="btn main" href="#commercials">See the commercials</a>' : '<a class="btn main" href="#files">Open the rate cards</a>'}<a class="btn" href="#contact">Talk to us</a></div></div>
<div class="stack" aria-hidden="true">${[...c.covers].slice(0, 3).reverse().map((x) => `<img src="${esc(appUrl + x)}" alt="" width="560" height="774">`).join('')}</div></div></section>
<section class="band dark" aria-label="Our reach"><div class="in"><dl class="nums">${c.numbers.map((x) => `<div><dt>${esc(x.n)}</dt><dd>${esc(x.t)}</dd></div>`).join('')}</dl></div></section>
<section class="band" id="audience"><div class="in"><h2>Who you will reach</h2><div class="facts">${pairs(c.audience)}</div>
<h2 style="margin-top:56px">Where we publish</h2><div class="facts">${pairs(c.platforms)}</div></div></section>
${
  rates.length
    ? `<section class="band soft" id="commercials"><div class="in"><h2>Commercials</h2><p class="lead">Rates are in Indian rupees. Availability and the final plan are confirmed when you book.</p>
${rates.length > 1 ? `<nav class="jump" aria-label="Commercials">${rates.map((r) => `<a href="#${esc(r.id)}">${esc(r.title)}</a>`).join('')}</nav>` : ''}${rates.map((r) => section(r, appUrl)).join('')}</div></section>`
    : ''
}
<section class="band" id="why"><div class="in"><h2>Why brands partner with us</h2><div class="why">${pairs(c.why)}</div>
<h3 style="margin-top:60px">What we cover</h3><ul class="cov-list">${c.coverage.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div></section>
<section class="band soft" id="files"><div class="in"><h2>Rate cards to keep</h2><div class="pdfs">${files
    .map(
      (f) => `<article class="pdf"><button class="c" data-view="${f.id}" data-title="${esc(f.title)}" aria-label="View ${esc(f.title)}" style="${f.has_cover ? `background-image:url('/k/${link.token}/c/${f.id}')` : ''}"></button>
<div><h3>${esc(f.title)}</h3><p>PDF${f.pages ? `, ${f.pages} pages` : ''}, ${p.sizeOf(f.size)}</p></div><div class="btns"><button class="btn main" data-view="${f.id}" data-title="${esc(f.title)}">View</button><a class="btn" href="/k/${link.token}/f/${f.id}?dl=1" download>Download</a></div></article>`,
    )
    .join('')}</div></div></section>
<section class="talk" id="contact"><div class="in"><div><h2>Plan your campaign with us</h2><p class="intro">Tell us your project, your dates and your budget. We will suggest the right mix of print, website and video.</p><div class="btns">${talk.join('')}</div></div>
<dl>${s.contactName ? `<dt>${esc(s.contactName)}</dt>` : '<dt>Realty &amp; More</dt>'}${s.contactTitle ? `<dd>${esc(s.contactTitle)}</dd>` : ''}${s.contactPhone ? `<dd>${esc(s.contactPhone)}</dd>` : ''}${s.contactEmail ? `<dd>${esc(s.contactEmail)}</dd>` : ''}</dl></div></section>
</main>
<footer><div class="in"><p>Shared privately with ${esc(link.company)}. This page works until ${p.until}.</p>${c.source ? `<p>${esc(c.source)}</p>` : ''}<p>© Realty &amp; More, <a href="https://realtynmore.com">realtynmore.com</a></p></div></footer>${p.viewer}`
}
