import { sectionsFor, type KitContent } from './kitSite.ts'
import { describe, expect, it } from 'vitest'
import { buildPushPayload } from '@block65/webcrypto-web-push'
import { buildNotices, isValidSubscription, matching, newSince, type NewsItem } from './index.ts'

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url')
const fromB64u = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'))
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) (out.set(p, o), (o += p.length))
  return out
}
const enc = (s: string) => new TextEncoder().encode(s)

async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data))
}

/** Browser side of RFC 8291 (aes128gcm), written independently of the library. */
async function decrypt(body: Uint8Array, uaKeys: CryptoKeyPair, uaPublic: Uint8Array, auth: Uint8Array): Promise<string> {
  const salt = body.slice(0, 16)
  const idlen = body[20]
  const asPublic = body.slice(21, 21 + idlen)
  const cipher = body.slice(21 + idlen)
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, uaKeys.privateKey, 256))
  const prkKey = await hmac(auth, shared)
  const ikm = await hmac(prkKey, cat(enc('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])))
  const prk = await hmac(salt, ikm)
  const cek = (await hmac(prk, cat(enc('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16)
  const nonce = (await hmac(prk, cat(enc('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt'])
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher))
  let end = plain.length - 1
  while (plain[end] === 0) end--
  expect(plain[end]).toBe(2) // last-record delimiter
  return new TextDecoder().decode(plain.slice(0, end))
}

async function vapidKeys() {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey)
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))
  return { subject: 'mailto:desk@realtynmore.com', publicKey: b64u(pub), privateKey: jwk.d!, verifyKey: kp.publicKey }
}

describe('web push payload', () => {
  it('encrypts so a browser can decrypt it, and signs a valid VAPID token', async () => {
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
    const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey))
    const auth = crypto.getRandomValues(new Uint8Array(16))
    const vapid = await vapidKeys()
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', expirationTime: null, keys: { p256dh: b64u(uaPublic), auth: b64u(auth) } }
    const notice = { title: 'Realtynmore', body: 'UP RERA approves 15 projects', url: '#/article/1', tag: 'post-1' }

    const payload = await buildPushPayload({ data: notice, options: { ttl: 60 } }, sub, vapid)
    expect(payload.headers['content-encoding']).toBe('aes128gcm')

    const text = await decrypt(new Uint8Array(payload.body as ArrayBuffer), ua, uaPublic, auth)
    expect(JSON.parse(text)).toEqual(notice)

    // VAPID: "vapid t=<jwt>, k=<public key>", ES256 over header.payload, audience = push service origin
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(payload.headers.authorization)!
    expect(m[2]).toBe(vapid.publicKey)
    const [h, p, s] = m[1].split('.')
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString())
    expect(claims.aud).toBe('https://fcm.googleapis.com')
    expect(claims.sub).toBe('mailto:desk@realtynmore.com')
    expect(claims.exp * 1000).toBeLessThanOrEqual(Date.now() + 24 * 3600 * 1000)
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vapid.verifyKey, fromB64u(s), enc(`${h}.${p}`))
    expect(ok).toBe(true)
  })
})

describe('new post detection', () => {
  const latest: NewsItem[] = [5, 4, 3, 2, 1].map((id) => ({ id, title: `Story ${id}`, excerpt: '', categories: [] }))

  it('finds posts above the last notified one', () => {
    expect(newSince(latest, 3).map((p) => p.id)).toEqual([5, 4])
    expect(newSince(latest, 5)).toEqual([])
  })
  it('sends nothing on the very first run', () => {
    expect(newSince(latest, null)).toEqual([])
  })
  it('falls back to higher ids when the last post is gone', () => {
    expect(newSince(latest, 0).length).toBe(5)
    expect(newSince([{ id: 9, title: 'x', excerpt: '', categories: [] }, { id: 7, title: 'y', excerpt: '', categories: [] }], 8).map((p) => p.id)).toEqual([9])
  })
  it('makes one notice per post, or one summary when many arrive', () => {
    expect(buildNotices(latest.slice(0, 2)).map((n) => n.url)).toEqual(['#/article/5', '#/article/4'])
    const many = buildNotices(latest)
    expect(many).toHaveLength(1)
    expect(many[0].title).toContain('5 new stories')
  })
})

describe('topic filters', () => {
  const posts: NewsItem[] = [
    { id: 1, title: 'UPRERA approves 15 projects', excerpt: 'Lucknow, Oct 14', categories: [1, 439] },
    { id: 2, title: 'New tower launched', excerpt: 'Gurugram, Oct 20: a developer…', categories: [1] },
    { id: 3, title: 'Office leasing rises', excerpt: 'Mumbai, Oct 21', categories: [1, 196] },
  ]
  it('sends everything when a device has no filters', () => {
    expect(matching(posts).length).toBe(3)
  })
  it('matches chosen sections or cities (in title or summary)', () => {
    expect(matching(posts, { topics: [439], cities: [] }).map((p) => p.id)).toEqual([1])
    expect(matching(posts, { topics: [], cities: ['Gurugram'] }).map((p) => p.id)).toEqual([2])
    expect(matching(posts, { topics: [196], cities: ['gurugram'] }).map((p) => p.id)).toEqual([2, 3])
  })
})

describe('subscription validation', () => {
  const keys = { p256dh: 'BExample', auth: 'abc' }
  it('accepts real push services only', () => {
    expect(isValidSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys })).toBe(true)
    expect(isValidSubscription({ endpoint: 'https://web.push.apple.com/abc', keys })).toBe(true)
    expect(isValidSubscription({ endpoint: 'https://evil.example/hook', keys })).toBe(false)
    expect(isValidSubscription({ endpoint: 'http://fcm.googleapis.com/x', keys })).toBe(false)
    expect(isValidSubscription({ endpoint: 'https://fcm.googleapis.com/x' })).toBe(false)
  })
})

describe('content studio rules', async () => {
  const { seoIssues, covered, tokens, slugify } = await import('./editor.ts')
  const base = { title: 'Inauguration of Dindoshi–Film City Flyover to Boost Mumbai’s East–West Connectivity', content: '<p>' + 'word '.repeat(500) + '</p>', hasImage: true, seoTitle: 'Short title', metaDescription: 'A clear summary of the story that is long enough to be useful in search results, about 120 chars long.', categories: [1, 26], tags: [5] }

  it('spots a URL cut off mid-word', () => {
    expect(slugify(base.title)).toBe('inauguration-of-dindoshi-film-city-flyover-to-boost-mumbais-east-west-connectivity')
    expect(seoIssues({ ...base, slug: 'inauguration-of-dindoshi-film-city-flyover-to-boos' }).join()).toMatch(/cut off/)
    expect(seoIssues({ ...base, slug: 'dindoshi-film-city-flyover' }).join()).not.toMatch(/cut off/)
  })
  it('flags missing descriptions, thin content, images without alt and no internal links', () => {
    const issues = seoIssues({ ...base, slug: 'x', metaDescription: null, content: '<p>short</p><img src="a.jpg">', tags: [] }).join(' | ')
    expect(issues).toMatch(/No meta description/)
    expect(issues).toMatch(/Only 1 words/)
    expect(issues).toMatch(/1 image\(s\) without alt/)
    expect(issues).toMatch(/No internal links/)
    expect(issues).toMatch(/No tags/)
  })
  it('treats a rival headline as covered when key words match one of ours', () => {
    const ours = [tokens('UP RERA Approves 15 Real Estate Projects Worth Rs 1,226 Crore Across Eight Districts')]
    expect(covered('UP RERA approves 15 real estate projects in eight districts', ours)).toBe(true)
    expect(covered('DLF launches luxury tower in Gurugram sector 63', ours)).toBe(false)
  })
})

describe('trend matching', async () => {
  const { isRealEstate } = await import('./editor.ts')
  it('matches whole words only', () => {
    expect(isRealEstate('aston villa vs man city england premier league')).toBe(false)
    expect(isRealEstate('rbi keeps repo rate unchanged, home loan emi')).toBe(true)
    expect(isRealEstate('noida airport opening date')).toBe(true)
  })
})

describe('competitor comparison', async () => {
  const { topicShares, cityCounts, perDay, peakHours, advise, hotWords } = await import('./competitors.ts')
  const mk = (title: string, hoursAgo = 1) => ({ title, date: new Date(Date.now() - hoursAgo * 3600000).toISOString(), link: `https://x/${encodeURIComponent(title)}` })
  const ours = [mk('I Don’t See a Luxury Housing Bubble: Anshuman Magazine interview'), mk('CEO says demand strong in Gurugram'), mk('UP RERA approves 15 projects')]
  const theirs = [
    mk('Accenture leases 5.8 lakh sq ft in Navi Mumbai'), mk('DLF Q2 profit rises 20%'), mk('Godrej acquires 10 acre land parcel in Pune'),
    mk('Mahindra Lifespaces Q2 net profit falls 66%'), mk('Blackstone leases office in Mumbai'), mk('Lodha raises Rs 2,000 crore via QIP'),
    mk('How to check RERA registration: a guide'), mk('Prestige leases mall space in Bengaluru'),
  ]
  it('classifies headlines into topics', () => {
    const t = topicShares(theirs)
    expect(t.deals).toBeGreaterThan(40)
    expect(t.finance).toBeGreaterThan(30)
    expect(topicShares(ours).people).toBeGreaterThan(50)
  })
  it('counts cities without double-counting Navi Mumbai as Mumbai', () => {
    const c = cityCounts(theirs)
    expect(c['Navi Mumbai']).toBe(1)
    expect(c.Mumbai).toBe(1)
    expect(c.Pune).toBe(1)
  })
  it('uses exact counts when known and IST hours', () => {
    expect(perDay({ name: 'x', items: [], posts7: 21, basis: '' })).toBe(3)
    expect(peakHours([{ title: 'a', date: '2026-10-24T04:30:00Z', link: '' }])).toEqual([10])
  })
  it('advises on gaps and strengths from the numbers', () => {
    const a = advise({ name: 'RealtyNMore', items: ours, posts7: 7, basis: '' }, [{ name: 'ET', items: theirs, posts7: 35, basis: '' }])
    const all = a.map((x) => x.text).join(' | ')
    expect(all).toMatch(/publish about 5 stories a day; RealtyNMore about 1/)
    expect(all).toMatch(/Cover more deals, leasing & land/)
    expect(all).toMatch(/Your edge: interviews & opinion/)
    expect(hotWords(theirs).map((w) => w.word)).toContain('leases')
  })
})

describe('our categories count as topics', async () => {
  const { topicShares } = await import('./competitors.ts')
  it('uses RealtyNMore categories when the headline has no topic words', () => {
    const items = [{ title: 'I Don’t See a Luxury Housing Bubble in the Near Future: Anshuman Magazine', date: new Date().toISOString(), link: 'x', tags: ['people'] }]
    expect(topicShares(items).people).toBe(100)
  })
})

describe('market news', async () => {
  const { matchNews, STOCKS } = await import('./market.ts')
  const now = Date.parse('2026-10-24T12:00:00Z')
  const h = (title: string, source = 'Mint', hoursAgo = 2) => ({ title, source, link: `https://x/${title}`, date: new Date(now - hoursAgo * 3600000).toISOString() })
  it('matches headlines that name the company, newest first, ours first, within 3 days', () => {
    const r = matchNews([
      h('Mahindra Lifespace Q2 net profit falls 66%', 'ET Realty', 5),
      h('Mahindra Lifespaces posts strong H1 sales', 'RealtyNMore', 1),
      h('DLF shares slip 2% after block deal'),
      h('Old DLF story', 'Mint', 100),
      h('Realty stocks drag Nifty; realty index falls 2.6%'),
      h('Godrej Industries results'),
    ], now)
    const mah = r.stocks.find((s) => s.symbol === 'MAHLIFE')!
    expect(mah.news.map((n) => n.source)).toEqual(['RealtyNMore', 'ET Realty'])
    expect(r.stocks.find((s) => s.symbol === 'DLF')!.news.map((n) => n.title)).toEqual(['DLF shares slip 2% after block deal'])
    expect(r.stocks.find((s) => s.symbol === 'GODREJPROP')!.news).toEqual([])
    expect(r.sector.length).toBe(1)
  })
  it('covers the realty stocks shown in the app', () => {
    expect(STOCKS.map((s) => s.symbol)).toEqual(expect.arrayContaining(['DLF', 'GODREJPROP', 'LODHA', 'OBEROIRLTY', 'PRESTIGE', 'PHOENIXLTD']))
  })
})

describe('nifty realty list', async () => {
  const { parseConstituents } = await import('./market.ts')
  it('reads NSE constituent CSV', () => {
    const csv = 'Company Name,Industry,Symbol,Series,ISIN Code\r\nAditya Birla Real Estate Ltd.,Realty,ABREL,EQ,INE055A01016\r\nGodrej Properties Ltd.,Realty,GODREJPROP,EQ,INE484J01027\r\n'
    expect(parseConstituents(csv)).toEqual([
      { symbol: 'ABREL', name: 'Aditya Birla Real Estate' },
      { symbol: 'GODREJPROP', name: 'Godrej Properties' },
    ])
    expect(parseConstituents('<html>blocked</html>')).toEqual([])
  })
})

describe('owner tools', async () => {
  const { cleanNotice, cleanSiteConfig, nextMonState, briefText, cleanIdea, sameKey } = await import('./owner.ts')

  it('cleans custom notifications and maps site links into the app', () => {
    const n = cleanNotice({ title: 'Exclusive', body: 'New interview with DLF CEO', url: 'https://realtynmore.com/dlf-ceo-interview/' })
    expect(n).toMatchObject({ title: 'Exclusive', body: 'New interview with DLF CEO', url: '#/read/dlf-ceo-interview' })
    expect(cleanNotice({ body: 'Hi', url: 'https://evil.example/x' })).toMatchObject({ url: '#/', title: 'Realtynmore' })
    expect(cleanNotice({ title: 'x' })).toBe('Write the message text.')
  })

  it('validates Editor’s Pick and banner, and can clear them', () => {
    const empty = { pin: null, banner: null }
    expect(cleanSiteConfig({ pin: { postId: 119112 } }, empty)).toMatchObject({ pin: { postId: 119112, until: null } })
    expect(cleanSiteConfig({ pin: { postId: 'x' } }, empty)).toBe('Pick a story to pin.')
    const b = cleanSiteConfig({ banner: { text: 'R&M Podium on 5 Nov', link: 'javascript:alert(1)' } }, empty)
    expect(b).toMatchObject({ banner: { text: 'R&M Podium on 5 Nov', link: '', tone: 'accent' } })
    expect(cleanSiteConfig({ banner: null }, { pin: null, banner: { id: 'b', text: 't', link: '', until: null, tone: 'accent' } })).toMatchObject({ banner: null })
  })

  it('alerts after two failed checks and once on recovery', () => {
    const up = { down: false, fails: 0, since: null }
    const a = nextMonState(up, false, 't1')
    expect(a.alert).toBeNull()
    const b = nextMonState(a.state, false, 't2')
    expect(b.alert).toBe('down')
    expect(b.state.since).toBe('t1')
    expect(nextMonState(b.state, false, 't3').alert).toBeNull()
    expect(nextMonState(b.state, true, 't4').alert).toBe('up')
  })

  it('writes a short morning brief', () => {
    expect(briefText({ views: 420, opens: 96, top: 'DLF Q2 results', uptime: 100, gap: 'jewar airport' })).toBe(
      'Yesterday: 420 screen views, 96 stories read. Top: DLF Q2 results. Website uptime 100%. Readers searched “jewar airport” and found nothing.',
    )
  })

  it('validates calendar items', () => {
    expect(cleanIdea({ title: ' Jewar airport explainer ', status: 'writing', due: '2026-11-02' })).toMatchObject({ title: 'Jewar airport explainer', status: 'writing', due: '2026-11-02' })
    expect(cleanIdea({ title: 'x', status: 'nonsense', due: 'tomorrow' })).toMatchObject({ status: 'idea', due: null })
    expect(cleanIdea({})).toBe('Write a title.')
  })

  it('compares keys safely', () => {
    expect(sameKey('abc', 'abc')).toBe(true)
    expect(sameKey('abc', 'abd')).toBe(false)
    expect(sameKey('', '')).toBe(false)
  })
})

describe('team attendance', async () => {
  const { isLate, workedMinutes, summarizeMonth, cleanReport, istClock } = await import('./team.ts')
  const s = { startTime: '10:00', graceMin: 15, reminderTime: '18:30' }
  // 10:10 IST = 04:40 UTC, 10:20 IST = 04:50 UTC, 18:40 IST = 13:10 UTC
  it('converts to IST and marks late after start + grace', () => {
    expect(istClock('2026-10-26T04:40:00Z')).toBe('10:10')
    expect(isLate('2026-10-26T04:40:00Z', s)).toBe(false)
    expect(isLate('2026-10-26T04:50:00Z', s)).toBe(true)
    expect(isLate(null, s)).toBe(false)
  })
  it('counts worked minutes', () => {
    expect(workedMinutes('2026-10-26T04:40:00Z', '2026-10-26T13:10:00Z')).toBe(510)
    expect(workedMinutes(null, null)).toBe(0)
    // still checked in: counts up to now on the same day
    expect(workedMinutes('2026-10-26T04:40:00Z', null, Date.parse('2026-10-26T06:40:00Z'))).toBe(120)
  })
  it('summarizes a month per person', () => {
    const att = [
      { person_id: 'a', name: 'Neha', day: '2026-10-26', check_in: '2026-10-26T04:40:00Z', check_out: '2026-10-26T13:10:00Z', mode: 'office', note: '' },
      { person_id: 'a', name: 'Neha', day: '2026-10-27', check_in: '2026-10-27T04:50:00Z', check_out: '2026-10-27T12:50:00Z', mode: 'office', note: '' },
      { person_id: 'b', name: 'Ravi', day: '2026-10-26', check_in: '2026-10-26T04:30:00Z', check_out: null, mode: 'remote', note: '' },
    ]
    const rows = summarizeMonth([{ id: 'a', name: 'Neha' }, { id: 'b', name: 'Ravi' }, { id: 'c', name: 'Asha' }], att, [{ person_id: 'a', day: '2026-10-26' }], s)
    expect(rows[0]).toMatchObject({ name: 'Neha', present: 2, late: 1, reports: 1, minutes: 990, avgCheckIn: '10:15' })
    expect(rows[0].days['2026-10-27']).toEqual({ in: '10:20', out: '18:20', late: true, report: false })
    expect(rows[1]).toMatchObject({ present: 1, late: 0, minutes: 0 })
    expect(rows[2]).toMatchObject({ present: 0, avgCheckIn: null })
  })
  it('requires real report text', () => {
    expect(cleanReport({ done: 'ok' })).toBe('Write what you worked on today.')
    expect(cleanReport({ done: 'Wrote 3 RERA stories', plan: 'Interview edit' })).toMatchObject({ done: 'Wrote 3 RERA stories', plan: 'Interview edit', blockers: '' })
  })
})

import { averageBy, pageChecks, sectionOf } from './website.ts'

describe('website stats', () => {
  it('picks the most specific section', () => {
    expect(sectionOf([1, 439])).toBe('RERA')
    expect(sectionOf([1])).toBe('News')
    expect(sectionOf([99999])).toBe('Other')
  })
  it('averages views per group and drops tiny groups', () => {
    const rows = [
      { views: 100, s: 'RERA' },
      { views: 300, s: 'RERA' },
      { views: 50, s: 'News' },
      { views: 70, s: 'News' },
      { views: 999, s: 'Events' },
    ]
    expect(averageBy(rows, (r: { s: string }) => r.s, 2)).toEqual([
      { key: 'RERA', stories: 2, avg: 200 },
      { key: 'News', stories: 2, avg: 60 },
    ])
  })
  it('checks a news page', () => {
    const good = `<html lang="en"><head><title>Godrej Properties launches Rs 500 crore Gurugram project</title>
      <meta name="description" content="Godrej Properties has launched a residential project in Sector 89, Gurugram, with a revenue potential of Rs 500 crore.">
      <meta name="viewport" content="width=device-width"><link rel="canonical" href="https://x.com/a">
      <meta property="og:title" content="t"><meta property="og:image" content="i"><meta name="twitter:card" content="summary">
      <script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2026-10-26","author":{"name":"Desk"}}</script>
      </head><body><h1>Godrej</h1></body></html>`
    const checks = pageChecks(good)
    expect(checks.filter((c) => !c.pass).map((c) => c.key)).toEqual([])
    const bad = pageChecks('<html><head><meta name="robots" content="noindex"></head><body><h1>a</h1><h1>b</h1></body></html>')
    expect(bad.find((c) => c.key === 'index')!.pass).toBe(false)
    expect(bad.find((c) => c.key === 'h1')!.pass).toBe(false)
    expect(bad.find((c) => c.key === 'schema')!.pass).toBe(false)
  })
})

import { cityOf, cleanContact, pinOf, quarterOf } from './magazine.ts'

describe('magazine list', () => {
  it('reads city and PIN from an address', () => {
    expect(cityOf('2201A, Global Foyer, Golf Course Road, Sector-43, Gurgaon, Haryana')).toBe('Gurugram')
    expect(cityOf('Plot 5, Knowledge Park, Greater Noida')).toBe('Greater Noida')
    expect(cityOf('Somewhere else')).toBeNull()
    expect(pinOf('Sector 47, Gurugram-122001')).toBe('122001')
    expect(pinOf('Film City, Noida, Uttar Pradesh - 201 301')).toBe('201301')
    expect(pinOf('Tower B, +91 98100 79064')).toBeNull()
  })
  it('cleans a contact and needs a name', () => {
    const c = cleanContact({ name: '  Ms.  Asha Singh ', address: 'Sohna Road, Sector 47, Gurugram-122001', phone: 9953823862 })
    expect(c).toMatchObject({ id: null, name: 'Ms. Asha Singh', city: 'Gurugram', pin: '122001', phone: '9953823862' })
    expect(() => cleanContact({ name: ' ' })).toThrow('Name is required.')
  })
  it('names the quarter in IST', () => {
    expect(quarterOf(new Date('2026-10-26T10:00:00Z'))).toEqual({ id: '2026-Q4', title: 'Oct–Dec 2026' })
    expect(quarterOf(new Date('2026-12-31T20:00:00Z'))).toEqual({ id: '2027-Q1', title: 'Jan–Mar 2027' })
  })
})

import { nseStamp, parseBhavcopy, parseIndexFile, weekStart } from './reels.ts'

describe('market close files', () => {
  it('reads NSE index closes', () => {
    const csv = 'Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value,Points Change,Change(%),Volume\n' +
      'Nifty 50,23-10-2026,22742.2,22787.25,22372,22600.0,-87.65,-.39,364190826\n' +
      'Nifty Realty,23-10-2026,802.15,802.2,770.95,784.35,-19.1,-2.38,1\n' +
      'NIFTY Smallcap 100,23-10-2026,1,2,1,17739.45,-1,-1.2,1\n' +
      'Nifty IT,23-10-2026,1,1,1,1,0,0,1\n'
    expect(parseIndexFile(csv)).toEqual([
      { name: 'Nifty 50', open: 22742.2, high: 22787.25, low: 22372, close: 22600, pts: -87.65, pct: -0.39 },
      { name: 'Nifty Realty', open: 802.15, high: 802.2, low: 770.95, close: 784.35, pts: -19.1, pct: -2.38 },
      { name: 'Nifty Smallcap 100', open: 1, high: 2, low: 1, close: 17739.45, pts: -1, pct: -1.2 },
    ])
  })
  it('reads closes from the bhavcopy, preferring EQ', () => {
    const csv = 'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE\n' +
      'DLF, EQ, 23-Oct-2026, 664.60, 661.85, 664.10, 647.75, 653.55, 657.00, 655\n' +
      'DLF, N1, 23-Oct-2026, 1, 1, 1, 1, 1, 1, 1\n' +
      'LOTUSDEV, BE, 23-Oct-2026, 246.25, 240, 241, 224, 225, 225.50, 230\n' +
      'TCS, EQ, 23-Oct-2026, 1, 1, 1, 1, 1, 1, 1\n'
    const rows = parseBhavcopy(csv, new Set(['DLF', 'LOTUSDEV']))
    expect(rows).toEqual([
      { symbol: 'DLF', series: 'EQ', prev: 664.6, open: 661.85, high: 664.1, low: 647.75, close: 657 },
      { symbol: 'LOTUSDEV', series: 'BE', prev: 246.25, open: 240, high: 241, low: 224, close: 225.5 },
    ])
  })
  it('names files and weeks', () => {
    expect(nseStamp('2026-10-23')).toBe('23102026')
    expect(weekStart('2026-10-23')).toBe('2026-10-19')
    expect(weekStart('2026-10-19')).toBe('2026-10-19')
    expect(weekStart('2026-10-25')).toBe('2026-10-19')
  })
})

import { cleanAnswer, keywords } from './ai.ts'

describe('Ask R&M', () => {
  it('searches on the specific words of a question', () => {
    expect(keywords('What is the latest news about DLF in Gurugram?')).toEqual(['gurugram', 'dlf'])
    expect(keywords('RERA kya hai Noida mein')).toEqual(['noida', 'rera'])
  })
  it('drops model thinking and citations to sources that do not exist', () => {
    expect(cleanAnswer('<think>hmm</think>DLF bought land [1]. Prices rose [7].', 3)).toEqual({ text: 'DLF bought land [1]. Prices rose .', cited: [1] })
  })
})

import { teamPeople } from './team.ts'

describe('team list', () => {
  it('lists staff only, never the owner, and keeps people whose key was removed', () => {
    const editors = [
      { id: 'k1', name: 'Kaushik', active: true },
      { id: 'k2', name: 'Old key', active: false },
    ]
    const att = [
      { person_id: 'owner', name: 'Palash Roy' },
      { person_id: 'k1', name: 'Kaushik' },
      { person_id: 'v9', name: 'Vimal' },
    ]
    expect(teamPeople(editors, att)).toEqual([
      { id: 'k1', name: 'Kaushik' },
      { id: 'v9', name: 'Vimal' },
    ])
  })
})

import { hashPassword, normPhone, passwordProblem } from './accounts.ts'

describe('accounts', () => {
  it('reads Indian mobile numbers in any common format', () => {
    expect(normPhone('+91 98100 79064')).toBe('9810079064')
    expect(normPhone('09810079064')).toBe('9810079064')
    expect(normPhone('98100-79064')).toBe('9810079064')
    expect(normPhone('1234567890')).toBeNull()
    expect(normPhone('98100')).toBeNull()
  })
  it('asks for a reasonable password', () => {
    expect(passwordProblem('short1')).toMatch(/8 characters/)
    expect(passwordProblem('onlyletters')).toMatch(/letters and numbers/)
    expect(passwordProblem('Realty2026')).toBeNull()
  })
  it('hashes with salt and pepper, and the same inputs give the same hash', async () => {
    const a = await hashPassword('Realty2026', 'pepper')
    const b = await hashPassword('Realty2026', 'pepper', Uint8Array.from(atob(a.salt), (c) => c.charCodeAt(0)))
    const c = await hashPassword('Realty2026', 'other-pepper', Uint8Array.from(atob(a.salt), (c) => c.charCodeAt(0)))
    expect(b.hash).toBe(a.hash)
    expect(c.hash).not.toBe(a.hash)
    expect(a.hash).not.toContain('Realty2026')
  })
})

import { daysBetween, leaveDays, sortTasks, type Task } from './work.ts'
import { summarizeMonth as summarize, workingDaysIn } from './team.ts'

describe('tasks and leave', () => {
  const task = (id: number, over: Partial<Task>): Task => ({ id, title: `T${id}`, details: '', assignee_id: 'a', assignee_name: 'A', due: null, priority: 'normal', status: 'open', created_by: 'O', created_at: `2026-10-2${id}T10:00:00Z`, done_at: null, done_note: null, ...over })
  it('puts overdue first, then high priority, then by due date, done last', () => {
    const list = sortTasks([task(1, { status: 'done' }), task(2, { due: '2026-10-30' }), task(3, { due: '2026-10-20' }), task(4, { priority: 'high' })], '2026-10-26')
    expect(list.map((t) => t.id)).toEqual([3, 4, 2, 1])
  })
  it('counts leave days without weekly offs, half days as 0.5', () => {
    expect(daysBetween('2026-10-30', '2026-11-02')).toEqual(['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02'])
    // 1 Nov 2026 is a Sunday
    expect(leaveDays({ from_day: '2026-10-30', to_day: '2026-11-02', half: 0 }, [0])).toHaveLength(3)
    expect(leaveDays({ from_day: '2026-10-30', to_day: '2026-11-02', half: 0 }, [0], '2026-10')).toEqual([
      { day: '2026-10-30', amount: 1 },
      { day: '2026-10-31', amount: 1 },
    ])
    expect(leaveDays({ from_day: '2026-10-27', to_day: '2026-10-27', half: 1 }, [0])).toEqual([{ day: '2026-10-27', amount: 0.5 }])
  })
  it('works out working days, leave and absences for salary', () => {
    expect(workingDaysIn('2026-10', [0], '2026-10-07')).toEqual(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-05', '2026-10-06', '2026-10-07'])
    const s = { startTime: '10:00', graceMin: 15, reminderTime: '18:30', weekOff: [0] }
    const att = ['2026-10-01', '2026-10-02', '2026-10-05'].map((day) => ({ person_id: 'a', name: 'A', day, check_in: `${day}T04:00:00Z`, check_out: `${day}T12:00:00Z`, mode: 'office', note: null }))
    const leaves = [
      { person_id: 'a', kind: 'sick' as const, from_day: '2026-10-03', to_day: '2026-10-03', half: 0 },
      { person_id: 'a', kind: 'casual' as const, from_day: '2026-10-06', to_day: '2026-10-06', half: 1 },
    ]
    const [row] = summarize([{ id: 'a', name: 'A' }], att, [], s, leaves, '2026-10', '2026-10-07')
    expect(row.workingDays).toBe(6)
    expect(row.present).toBe(3)
    expect(row.leave).toBe(1.5)
    expect(row.leaveByKind).toEqual({ 'Sick leave': 1, 'Casual leave': 0.5 })
    // 6 Oct: half-day leave, no check-in = 0.5 absent; 7 Oct: nothing = 1 absent
    expect(row.absent).toBe(1.5)
    expect(row.days['2026-10-03'].leave).toBe('Sick leave')
  })
})

describe('joining date', () => {
  it('does not count days before someone joined as absent', () => {
    const s = { startTime: '10:00', graceMin: 15, reminderTime: '18:30', weekOff: [0] }
    const [row] = summarize([{ id: 'n', name: 'New', since: '2026-10-05' }], [], [], s, [], '2026-10', '2026-10-07')
    expect(row.workingDays).toBe(3)
    expect(row.absent).toBe(3)
  })
})

describe('ad sales tracker', () => {
  it('adds GST and works out the balance only for booked deals', async () => {
    const { totalWithGst, balanceOf } = await import('./ads.ts')
    expect(totalWithGst({ amount: 100000, gst_pct: 18 })).toBe(118000)
    expect(balanceOf({ amount: 100000, gst_pct: 18, stage: 'confirmed', received: 50000 })).toBe(68000)
    expect(balanceOf({ amount: 100000, gst_pct: 18, stage: 'completed', received: 130000 })).toBe(0)
    expect(balanceOf({ amount: 100000, gst_pct: 18, stage: 'proposal', received: 0 })).toBe(0)
    expect(balanceOf({ amount: 100000, gst_pct: 18, stage: 'lost' })).toBe(0)
  })
  it('names the Indian financial year', async () => {
    const { fyOf } = await import('./ads.ts')
    expect(fyOf('2026-10-27')).toBe('2026-27')
    expect(fyOf('2027-03-31')).toBe('2026-27')
    expect(fyOf('2027-04-01')).toBe('2027-28')
    expect(fyOf('2099-12-01')).toBe('2099-00')
  })
  it('lists follow-ups due and overdue payments for the morning brief', async () => {
    const { adsBriefLine, dueToday } = await import('./ads.ts')
    const base = { client_id: 1, title: 't', medium: 'magazine', period: '', handled_by: '', next_action: '', invoice_no: '', notes: '', created_by: '', created_at: '', updated_at: '' }
    const deals = [
      { ...base, id: 1, amount: 50000, gst_pct: 18, stage: 'proposal' as const, next_date: '2026-10-27', due_day: null, received: 0 },
      { ...base, id: 2, amount: 100000, gst_pct: 18, stage: 'running' as const, next_date: null, due_day: '2026-10-20', received: 18000 },
      { ...base, id: 3, amount: 100000, gst_pct: 18, stage: 'lost' as const, next_date: '2026-10-01', due_day: '2026-10-01', received: 0 },
      { ...base, id: 4, amount: 100000, gst_pct: 18, stage: 'lead' as const, next_date: '2026-11-02', due_day: null, received: 0 },
    ]
    const d = dueToday(deals, '2026-10-27')
    expect(d.followUps.map((x) => x.id)).toEqual([1])
    expect(d.overdue.map((x) => x.id)).toEqual([2])
    expect(d.overdueAmount).toBe(100000)
    expect(adsBriefLine(deals, '2026-10-27')).toBe('Ads: 1 ad follow-up due, ₹1,00,000 ad payment overdue.')
    expect(adsBriefLine([], '2026-10-27')).toBeNull()
  })
})

describe('personal office hours and attendance reminders', () => {
  const base = { startTime: '10:00', endTime: '18:30', graceMin: 15, reminderTime: '18:30', weekOff: [0], people: {}, notifyCheckIn: true, notifyCheckOut: true, managerSummary: true, ownerLive: false }
  it('applies a person’s own hours and weekly off', async () => {
    const { forPerson, isLate } = await import('./team.ts')
    const s = { ...base, people: { 'ph:9000000001': { start: '09:00', end: '17:00', weekOff: [0, 6] } } }
    const p = forPerson(s, 'ph:9000000001')
    expect([p.startTime, p.endTime, p.weekOff]).toEqual(['09:00', '17:00', [0, 6]])
    expect(forPerson(s, 'other').startTime).toBe('10:00')
    // 09:20 IST is late for a 09:00 start (+15 grace), fine for the 10:00 office default.
    expect(isLate('2026-10-27T03:50:00Z', p)).toBe(true)
    expect(isLate('2026-10-27T03:50:00Z', s)).toBe(false)
  })
  it('cleans the per-person form', async () => {
    const { cleanPeopleTimes } = await import('./team.ts')
    expect(cleanPeopleTimes({ 'ph:1': { start: '09:30', end: 'x' }, 'bad id!': { start: '09:00' }, 'ed:2': {} })).toEqual({ 'ph:1': { start: '09:30' } })
    expect(() => cleanPeopleTimes({ 'ph:1': { start: '18:00', end: '09:00' } })).toThrow()
    // End only, earlier than the office start: a 6 PM typed as 06:00.
    expect(() => cleanPeopleTimes({ 'ph:1': { end: '06:00' } }, '10:00', '18:30')).toThrow('Did you mean 18:00')
    expect(cleanPeopleTimes({ 'ph:1': { end: '18:00' } }, '10:00', '18:30')).toEqual({ 'ph:1': { end: '18:00' } })
    const key = 'a'.repeat(64)
    expect(cleanPeopleTimes({ [key]: { start: '11:00' } })).toEqual({ [key]: { start: '11:00' } })
  })
  it('plans check-in and check-out reminders by each person’s time', async () => {
    const { planNudges } = await import('./team.ts')
    const s = { ...base, people: { early: { start: '09:00' } } }
    const people = [{ id: 'early', name: 'Neha Jain' }, { id: 'std', name: 'Ravi Kumar' }, { id: 'leave', name: 'Asha' }]
    const none = new Map()
    // Tuesday 27 Oct 2026, 09:15 IST: only the 09:00 person is due a check-in reminder.
    expect(planNudges(people, s, none, new Set(['leave']), '2026-10-27', 9 * 60 + 15).checkIn.map((p) => p.id)).toEqual(['early'])
    // 10:20 IST: the 10:00 people (not the one on leave).
    expect(planNudges(people, s, none, new Set(['leave']), '2026-10-27', 10 * 60 + 20).checkIn.map((p) => p.id)).toEqual(['std'])
    // 19:00 IST: still checked in 30 min after an 18:30 end.
    const att = new Map([['std', { check_in: '2026-10-27T04:30:00Z', check_out: null }]])
    expect(planNudges(people, s, att, new Set(), '2026-10-27', 19 * 60).checkOut.map((p) => p.id)).toEqual(['std'])
    // 18:10 IST: 20 min before an 18:30 end, checked in, no report yet → report reminder (not if reported).
    expect(planNudges(people, s, att, new Set(), '2026-10-27', 18 * 60 + 10).reportDue.map((p) => p.id)).toEqual(['std'])
    expect(planNudges(people, s, att, new Set(), '2026-10-27', 18 * 60 + 10, new Set(['std'])).reportDue).toEqual([])
    // Sunday is a weekly off: nothing.
    expect(planNudges(people, s, none, new Set(), '2026-11-01', 10 * 60 + 20).checkIn).toEqual([])
    // Reminders switched off.
    expect(planNudges(people, { ...s, notifyCheckIn: false }, none, new Set(), '2026-10-27', 10 * 60 + 20).checkIn).toEqual([])
  })
  it('writes the owner’s attendance summary', async () => {
    const { summaryText } = await import('./team.ts')
    const people = [{ id: 'a', name: 'Neha Jain' }, { id: 'b', name: 'Ravi Kumar' }, { id: 'c', name: 'Asha Rao' }, { id: 'd', name: 'Om' }]
    const att = new Map([
      ['a', { check_in: '2026-10-27T04:20:00Z' }],
      ['b', { check_in: '2026-10-27T04:55:00Z' }],
    ])
    expect(summaryText(people, base, att, new Set(['d']), '2026-10-27')).toBe('2 of 3 checked in · 1 late (Ravi) · not in yet: Asha · 1 on leave')
  })
})

describe('weekly newsletter', () => {
  const s = { auto: true, day: 6, time: '10:00', fromName: 'Realty & More', fromEmail: 'newsletter@realtynmore.com', replyTo: 'desk@realtynmore.com', address: '', intro: '', dailyCap: 300 }
  it('checks emails and names the week', async () => {
    const { isEmail, weekId } = await import('./newsletter.ts')
    expect(isEmail('a.b@realtynmore.com')).toBe(true)
    expect(isEmail('bad@')).toBe(false)
    expect(isEmail('x@y.c')).toBe(false)
    expect(isEmail('<script>@a.com')).toBe(false)
    expect(weekId('2026-10-31')).toBe('2026-W44')
    expect(weekId('2027-01-01')).toBe('2026-W53')
  })
  it('builds the issue with tracked links, safe text and an unsubscribe placeholder', async () => {
    const { buildIssue } = await import('./newsletter.ts')
    const issue = buildIssue(
      {
        week: '2026-W44',
        dateLabel: '31 October 2026',
        intro: 'Diwali special <b>',
        stories: [
          { id: 1, title: 'DLF <Q2> results', excerpt: 'Profit up', categories: [], link: 'https://realtynmore.com/dlf-q2/', image: 'https://realtynmore.com/a.jpg' },
          { id: 2, title: 'Second', excerpt: '', categories: [] },
        ],
        magazine: { title: 'April–June 2026', cover: 'https://x/c.jpg', link: 'https://realty-more.github.io/rnm-news/#/magazine/1' },
        video: null,
        market: { close: 812.5, weekPct: -1.234 },
        appUrl: 'https://realty-more.github.io/rnm-news/',
      },
      s,
    )
    expect(issue.subject).toBe('The week in real estate: DLF <Q2> results')
    expect(issue.html).toContain('DLF &lt;Q2&gt; results')
    expect(issue.html).not.toContain('<Q2>')
    expect(issue.html).toContain('Diwali special &lt;b&gt;')
    expect(issue.html).toContain('https://realtynmore.com/dlf-q2/?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=2026-W44')
    expect(issue.html).toContain('{{UNSUB}}')
    expect(issue.text).toContain('Unsubscribe: {{UNSUB}}')
    expect(issue.html).toContain('▼ 1.23%')
    expect(issue.html).toContain('#/article/2')
  })
})

describe('newsletter story picks and schedule', () => {
  it('works out this week’s send time in IST', async () => {
    const { scheduledMoment } = await import('./newsletter.ts')
    // Tue 27 Oct 2026 → Saturday 31 Oct 10:00 IST = 04:30 UTC.
    expect(new Date(scheduledMoment({ day: 6, time: '10:00' }, Date.parse('2026-10-27T06:00:00Z'))).toISOString()).toBe('2026-10-31T04:30:00.000Z')
    // Sunday is the last day of the ISO week: Sun 1 Nov 2026 belongs to the week of Mon 26 Oct.
    expect(new Date(scheduledMoment({ day: 0, time: '09:00' }, Date.parse('2026-10-27T06:00:00Z'))).toISOString()).toBe('2026-11-01T03:30:00.000Z')
    // Monday morning in IST (still Sunday in UTC) counts as the new week.
    expect(new Date(scheduledMoment({ day: 6, time: '10:00' }, Date.parse('2026-11-01T19:00:00Z'))).toISOString()).toBe('2026-11-07T04:30:00.000Z')
  })
  it('cleans the picked story list', async () => {
    const { cleanPicks } = await import('./newsletter.ts')
    expect(cleanPicks([5, '7', 5, -1, 'x', 9])).toEqual([5, 7, 9])
    expect(() => cleanPicks(Array.from({ length: 11 }, (_, i) => i + 1))).toThrow()
    expect(() => cleanPicks('1,2')).toThrow()
  })
})

describe('competitor sources', () => {
  it('unwraps Bing News click links to the article address', async () => {
    const { unwrapBing } = await import('./competitors.ts')
    expect(unwrapBing('http://www.bing.com/news/apiclick.aspx?ref=FexRss&aid=&tid=x&url=https%3a%2f%2fwww.rprealtyplus.com%2fnews-views%2fa-story.html&c=1')).toBe('https://www.rprealtyplus.com/news-views/a-story.html')
    expect(unwrapBing('https://realtyfirstmag.com/x/')).toBe('https://realtyfirstmag.com/x/')
    expect(unwrapBing('not a url')).toBe('not a url')
  })
})

describe('check-in location', () => {
  const office = { name: 'Noida Office', lat: 28.5355, lng: 77.391, radius: 150 }
  it('measures distance', async () => {
    const { distanceM } = await import('./team.ts')
    // About 1.11 km per 0.01 degree of latitude.
    expect(Math.round(distanceM({ lat: 28.5355, lng: 77.391 }, { lat: 28.5455, lng: 77.391 }))).toBeGreaterThan(1100)
    expect(Math.round(distanceM({ lat: 28.5355, lng: 77.391 }, { lat: 28.5455, lng: 77.391 }))).toBeLessThan(1120)
  })
  it('cleans positions from the app', async () => {
    const { cleanSpot } = await import('./team.ts')
    expect(cleanSpot({ lat: 28.53551234, lng: 77.39101234, acc: 12.4 })).toEqual({ lat: 28.535512, lng: 77.391012, acc: 12 })
    expect(cleanSpot({ lat: 0, lng: 0, acc: 5 })).toBeNull()
    expect(cleanSpot({ lat: 'x', lng: 77 })).toBeNull()
    expect(cleanSpot({ lat: 95, lng: 77 })).toBeNull()
    expect(cleanSpot(null)).toBeNull()
  })
  it('says whether a check-in was at the office', async () => {
    const { placeOf } = await import('./team.ts')
    expect(placeOf({ lat: 28.5356, lng: 77.3911, acc: 20 }, [office])?.label).toBe('At Noida Office')
    const away = placeOf({ lat: 28.5655, lng: 77.391, acc: 20 }, [office])!
    expect(away.office).toBeNull()
    expect(away.label).toBe('3.3 km from Noida Office')
    expect(placeOf({ lat: 28.5355, lng: 77.393, acc: 20 }, [office])?.label).toBe('195 m from Noida Office')
    expect(placeOf({ lat: 28.5, lng: 77.3, acc: 10 }, [])?.label).toBe('Location shared')
    expect(placeOf(null, [office])).toBeNull()
    // A rough network area right on the office never says "At Noida Office".
    expect(placeOf({ lat: 28.5356, lng: 77.3911, acc: 5000 }, [office])).toMatchObject({ office: null, meters: null, label: 'Rough area only' })
  })
  it('turns the connection area into a rough spot', async () => {
    const { roughSpot } = await import('./team.ts')
    expect(roughSpot({ latitude: '28.5355', longitude: '77.3910', city: 'Noida' })).toEqual({ lat: 28.5355, lng: 77.391, acc: 5000 })
    expect(roughSpot({})).toBeNull()
    expect(roughSpot(undefined)).toBeNull()
  })
  it('keeps at most 5 valid offices', async () => {
    const { cleanOffices } = await import('./team.ts')
    expect(cleanOffices([{ name: ' HQ ', lat: 28.5, lng: 77.3, radius: 10 }, { name: '', lat: 1, lng: 1 }, { name: 'Bad', lat: 200, lng: 1 }])).toEqual([{ name: 'HQ', lat: 28.5, lng: 77.3, radius: 50 }])
    expect(cleanOffices(Array.from({ length: 7 }, (_, i) => ({ name: `O${i}`, lat: 20 + i, lng: 70 })))).toHaveLength(5)
  })
})

describe('team profiles', () => {
  it('checks names, titles, photos and avatars', async () => {
    const { cleanProfile } = await import('./profile.ts')
    expect(cleanProfile({ name: '  Tanisha   Sharma ', title: 'Content Writer' })).toEqual({ name: 'Tanisha Sharma', title: 'Content Writer' })
    expect(() => cleanProfile({ name: 'T' })).toThrow()
    expect(cleanProfile({ avatar: '🦁' })).toEqual({ avatar: '🦁' })
    expect(() => cleanProfile({ avatar: '💩' })).toThrow()
    expect(cleanProfile({ photo: 'data:image/jpeg;base64,AAAA' })).toEqual({ photo: 'data:image/jpeg;base64,AAAA' })
    expect(() => cleanProfile({ photo: 'https://evil.example/x.jpg' })).toThrow()
    expect(() => cleanProfile({ photo: `data:image/jpeg;base64,${'A'.repeat(130000)}` })).toThrow()
    expect(cleanProfile({ photo: '' })).toEqual({ photo: '' })
  })
})

describe('daily team report email', () => {
  it('lists each person with times, place, report and absences', async () => {
    const { buildTeamEmail } = await import('./teamEmail.ts')
    const mail = buildTeamEmail(
      {
        day: '2026-10-27',
        summary: { total: 3, present: 1, late: 1, reports: 1, onLeave: 1 },
        people: [
          { name: 'Ravi <K>', checkIn: null, checkOut: null, mode: null, note: null, late: false, minutes: 0, report: null },
          { name: 'Neha', title: 'Writer', checkIn: '2026-10-27T04:50:00Z', checkOut: '2026-10-27T13:20:00Z', mode: 'office', note: null, late: true, minutes: 510, inPlace: { label: 'At Noida Office', office: 'Noida Office', lat: 28.5, lng: 77.3 }, outPlace: null, report: { done: 'Wrote 3 stories', plan: '', blockers: 'Laptop slow', links: '' }, tasks: { done: ['DLF story'], open: 1, overdue: 0 } },
          { name: 'Asha', checkIn: null, checkOut: null, mode: null, note: null, late: false, minutes: 0, report: null, leave: { kind: 'Sick leave', half: false } },
        ],
      },
      'https://realty-more.github.io/rnm-news/',
      Date.parse('2026-10-27T14:00:00Z'),
    )
    expect(mail.subject).toBe('Daily Team Report · Tue, 27 Oct · 1/3 in · 1 late · 1 absent')
    expect(mail.html).toContain('brand/logo_white.png')
    expect(mail.html).toContain('Action items')
    expect(mail.html).toContain('Good evening, Palash.')
    expect(mail.html).toContain('<b>Neha is blocked:</b> Laptop slow')
    expect(mail.html).toContain('Ravi &lt;K&gt;')
    expect(mail.html).toContain('At Noida Office')
    expect(mail.html).toContain('8h 30m')
    expect(mail.html).toContain('Laptop slow')
    expect(mail.html).toContain('Sick leave')
    // Cards: present first, then on leave, then absent.
    const cards = mail.html.slice(mail.html.indexOf('The team</td>'))
    expect(cards.indexOf('Neha')).toBeLessThan(cards.indexOf('Asha'))
    expect(cards.indexOf('Asha')).toBeLessThan(cards.indexOf('Ravi'))
    expect(mail.text).toContain('Neha (Writer): in 10:20 late (At Noida Office), out 18:50')
  })
  it('adds what was published on the website that day', async () => {
    const { buildTeamEmail } = await import('./teamEmail.ts')
    const day = { day: '2026-10-28', summary: { total: 1, present: 1, late: 0, reports: 1 }, people: [{ name: 'Neha', checkIn: '2026-10-28T05:00:00Z', checkOut: '2026-10-28T12:30:00Z', mode: 'office', note: null, late: false, minutes: 450, report: { done: 'Stories', plan: '', blockers: '', links: '' } }] }
    const site = {
      prevCount: 15,
      stories: [
        { id: 1, title: 'L&T Reports 33% Surge in Q2 PAT', link: 'https://realtynmore.com/lt/', time: '2026-10-28T06:08:00Z', section: 'News', views: 63 },
        { id: 2, title: 'The Rise of Home Elevators', link: 'https://realtynmore.com/elevators/', time: '2026-10-28T06:14:00Z', section: 'Guest Column', views: 15 },
      ],
    }
    const mail = buildTeamEmail(day, 'https://realty-more.github.io/rnm-news/', Date.parse('2026-10-28T14:00:00Z'), null, site)
    expect(mail.subject).toContain('· 2 stories published')
    expect(mail.html).toContain('Published on realtynmore.com')
    expect(mail.html).not.toContain('Most read')
    expect(mail.html).toContain('L&amp;T Reports 33% Surge in Q2 PAT')
    expect(mail.html).toContain('▼ 13 vs yesterday')
    expect(mail.html).toContain('78</b> views so far')
    expect(mail.text).toContain('- 11:38 am · L&T Reports 33% Surge in Q2 PAT (News, 63 views)')
    const none = buildTeamEmail(day, 'https://realty-more.github.io/rnm-news/', Date.parse('2026-10-28T14:00:00Z'), null, { stories: [] })
    expect(none.html).toContain('<b>No stories published</b> on realtynmore.com today')
  })
  it('lists only the videos uploaded on YouTube that day', async () => {
    const { buildTeamEmail } = await import('./teamEmail.ts')
    const day = { day: '2026-10-28', summary: { total: 1, present: 1, late: 0, reports: 1 }, people: [] }
    const yt = {
      prevUploads: 2,
      uploads: [
        { id: '1LOybnZ7tJM', title: 'How “Status Symbols” Flipped in Indian Real Estate', time: '2026-10-28T05:30:25.000Z', short: true, views: 876, likes: 6 },
        { id: 'ppT8pm46Wcc', title: 'Retail Meets Hospitality', time: '2026-10-28T10:30:39.000Z', short: false, views: 77, likes: 15 },
      ],
    }
    const mail = buildTeamEmail(day, 'https://realty-more.github.io/rnm-news/', Date.parse('2026-10-28T14:00:00Z'), null, null, yt)
    expect(mail.subject).toContain('· 2 videos')
    expect(mail.html).toContain('Uploaded on YouTube')
    expect(mail.html).toContain('(1 Short, 1 long)')
    expect(mail.html).toContain('same as yesterday')
    expect(mail.html).toContain('https://www.youtube.com/shorts/1LOybnZ7tJM')
    expect(mail.html).toContain('https://www.youtube.com/watch?v=ppT8pm46Wcc')
    expect(mail.html).toContain('953</b> views so far')
    expect(mail.text).toContain('- 11:00 am · How “Status Symbols” Flipped in Indian Real Estate (Short, 876 views)')
  })
})

describe('press release to story', () => {
  const now = Date.parse('2026-10-27T06:00:00Z')
  it('reads the dateline in any of the usual forms', async () => {
    const { datelineFrom } = await import('./press.ts')
    expect(datelineFrom('Title\nNew Delhi,27th October, 2026: G Square…', now)).toEqual({ city: 'New Delhi', date: 'October 27, 2026' })
    expect(datelineFrom('Mumbai, Oct 3, 2026: L&T…', now)).toEqual({ city: 'Mumbai', date: 'October 3, 2026' })
    expect(datelineFrom('New Delhi, October 2026: India’s flexible office market…', now)).toEqual({ city: 'New Delhi', date: 'October 27, 2026' })
    expect(datelineFrom('No dateline here at all', now)).toEqual({ city: 'New Delhi', date: 'October 27, 2026' })
  })
  it('drops About, contacts and tables', async () => {
    const { cleanRelease } = await import('./press.ts')
    const out = cleanRelease('Headline\nBody text here.\nAbout Larsen & Toubro:\nL&T is a…\nMedia Contact:\nx@y.com')
    expect(out).toBe('Headline\nBody text here.')
  })
  it('keeps quotes word for word and flags numbers that are not in the release', async () => {
    const { assemble } = await import('./press.ts')
    const raw = 'New Delhi,27th October, 2026: G Square Group has signed an MoU with JSW One Homes. It has 25,000 customers.\nMr. Bala Ramajayam, Founder, G Square Group, said, “At G Square, we believe that purchasing a plot and building a villa offers customers distinct advantages.”'
    const s = assemble(
      {
        headlines: ['G Square Group and JSW One Homes Partner to Streamline Turnkey Villa Construction.'],
        lead: 'G Square Group has signed an MoU with JSW One Homes',
        before: ['The group has over 25,000 customers and 12,000 acres.'],
        quotes: [{ n: 1, intro: 'Commenting on the partnership', name: 'Mr. Bala Ramajayam', designation: 'Founder', company: 'G Square Group' }],
        after: [],
      },
      raw,
      now,
    )
    expect(s.paragraphs[0]).toBe('**New Delhi, October 27, 2026:** G Square Group has signed an MoU with JSW One Homes, according to a company press release.')
    expect(s.paragraphs[2]).toBe('Commenting on the partnership, **Bala Ramajayam**, Founder, **G Square Group**, said, “At G Square, we believe that purchasing a plot and building a villa offers customers distinct advantages.”')
    expect(s.html).toContain('<p><strong>New Delhi, October 27, 2026:</strong> G Square Group')
    expect(s.headlines[0]).toBe('G Square Group and JSW One Homes Partner to Streamline Turnkey Villa Construction')
    expect(s.warnings.join(' ')).toContain('12000')
    expect(s.warnings.join(' ')).not.toContain('25000')
    expect(s.kind).toBe('news')
    expect(s.people).toEqual([{ name: 'Bala Ramajayam', designation: 'Founder', company: 'G Square Group', role: 'speaker' }])
  })
  it('writes appointments in the Leadership Updates style', async () => {
    const { assemble } = await import('./press.ts')
    const raw = 'Mumbai, October 21, 2026: WSB Real Estate Partners has announced the appointment of Akash Rastogi as Managing Partner.'
    const s = assemble({ category: 'leadership', appointees: [{ name: 'Mr. Akash Rastogi', designation: 'Managing Partner' }], headlines: ['WSB Real Estate Partners Appoints Akash Rastogi as Managing Partner'], lead: 'WSB Real Estate Partners has appointed Akash Rastogi as Managing Partner to lead its industrial and logistics platform' }, raw, now)
    expect(s.category).toBe('Leadership Updates')
    expect(s.paragraphs[0]).toBe('**Mumbai, October 21, 2026:** WSB Real Estate Partners has appointed **Akash Rastogi** as Managing Partner to lead its industrial and logistics platform, according to a press release.')
    expect(s.people[0]).toMatchObject({ name: 'Akash Rastogi', role: 'appointee' })
  })
  it('keeps a guest column as written, with byline and disclaimer', async () => {
    const { assembleGuest, looksLikeGuest } = await import('./press.ts')
    const raw = [
      'The Rise of Home Elevators in Luxury Villas',
      'Navin Rajagopalan',
      'Director, City Lifts India Limited',
      'Luxury housing in India is witnessing a significant transformation as home elevators are rapidly becoming an integral part of premium villas and bungalows across the country.',
      'Technology and Design',
      'Today’s residential elevators are compact, energy-efficient, aesthetically customizable, and capable of blending seamlessly with luxury interiors and smart homes.',
      'About the Author',
      'Navin Rajagopalan is the Director of City Lifts India Limited.',
    ].join('\n')
    expect(looksLikeGuest(raw)).toBe(true)
    expect(looksLikeGuest('Mumbai, October 21, 2026: WSB Real Estate Partners has announced the appointment of Akash Rastogi.')).toBe(false)
    const s = assembleGuest({ headlines: ['The Rise of Home Elevators in Luxury Villas & Bungalows'], author: { name: 'Navin Rajagopalan', designation: 'Director', company: 'City Lifts India Limited' } }, raw)
    expect(s.kind).toBe('guest')
    expect(s.dateline).toBe('')
    expect(s.paragraphs[0]).toBe('***By Navin Rajagopalan, Director, City Lifts India Limited***')
    expect(s.paragraphs[1]).toMatch(/^Luxury housing in India/)
    expect(s.paragraphs[2]).toBe('**Technology and Design**')
    expect(s.paragraphs.at(-1)).toContain('Disclaimer: Views expressed in this article are those of the author')
    expect(s.paragraphs.join(' ')).not.toContain('About the Author')
    expect(s.html).toContain('<p><strong><em>By Navin Rajagopalan, Director, City Lifts India Limited</em></strong></p>')
    expect(s.headlines).toEqual(['The Rise of Home Elevators in Luxury Villas', 'The Rise of Home Elevators in Luxury Villas & Bungalows'])
    expect(s.people[0].role).toBe('author')
  })
})

describe('media kit links', async () => {
  const { cleanLink, deviceOf, isBot, isToken } = await import('./mediakit.ts')
  it('does not count link previews as opens', () => {
    expect(isBot('WhatsApp/2.24.1.6 A')).toBe(true)
    expect(isBot('facebookexternalhit/1.1')).toBe(true)
    expect(isBot('TelegramBot (like TwitterBot)')).toBe(true)
    expect(isBot('')).toBe(true)
    expect(isBot('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36')).toBe(false)
    expect(isBot('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')).toBe(false)
  })
  it('names the device', () => {
    expect(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile')).toBe('Phone · iOS')
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130')).toBe('Computer · Windows')
  })
  it('checks a new share link', () => {
    const now = Date.parse('2026-10-28T06:00:00Z')
    const l = cleanLink({ company: '  Godrej  Properties ', person: 'Mr Mehta', phone: '98100 12345', files: ['abcd1234', 'zzzz9999', 'abcd1234'], days: 7 }, ['abcd1234'], now)
    expect(l).toMatchObject({ company: 'Godrej Properties', phone: '9810012345', files: ['abcd1234'] })
    expect(l.expires).toBe('2026-11-04T06:00:00.000Z')
    expect(cleanLink({ company: 'DLF', files: ['abcd1234'], days: 3 }, ['abcd1234'], now).expires).toBe('2026-11-12T06:00:00.000Z')
    expect(() => cleanLink({ company: 'D', files: ['abcd1234'] }, ['abcd1234'])).toThrow(/company/)
    expect(() => cleanLink({ company: 'DLF', files: [] }, ['abcd1234'])).toThrow(/Pick/)
    expect(() => cleanLink({ company: 'DLF', phone: '123', files: ['abcd1234'] }, ['abcd1234'])).toThrow(/mobile/)
    expect(isToken('Ab3_-Ab3_-Ab3_-Ab3_-Ab')).toBe(true)
    expect(isToken('short')).toBe(false)
  })
})

describe('reader accounts', () => {
  it('checks emails', async () => {
    const { normEmail } = await import('./reader.ts')
    expect(normEmail('  Kaushik@Gmail.com ')).toBe('kaushik@gmail.com')
    expect(normEmail('no-at-sign')).toBeNull()
    expect(normEmail('a@b')).toBeNull()
  })
  it('merges saved stories and feed choices across devices', async () => {
    const { mergeSync } = await import('./reader.ts')
    const now = Date.parse('2026-10-29T12:00:00Z')
    const server = { saved: [{ id: 1, savedAt: '2026-10-20T10:00:00Z', title: 'A' }, { id: 2, savedAt: '2026-10-21T10:00:00Z', title: 'B' }], removed: {}, prefs: { topics: ['rera'], updatedAt: '2026-10-20T00:00:00Z' } }
    // This phone saved story 3, removed story 1 after it was saved, and changed topics later.
    const out = mergeSync(server, { saved: [{ id: 3, savedAt: '2026-10-28T09:00:00Z', title: 'C' }], removed: { '1': '2026-10-27T00:00:00Z' }, prefs: { topics: ['launches'], cities: ['Noida'], updatedAt: '2026-10-28T00:00:00Z' } }, now)
    expect(out.saved.map((s) => s.id)).toEqual([3, 2])
    expect(out.prefs).toMatchObject({ topics: ['launches'], cities: ['Noida'] })
    // Saving story 1 again after the removal brings it back.
    const again = mergeSync(out, { saved: [{ id: 1, savedAt: '2026-10-29T08:00:00Z', title: 'A' }] }, now)
    expect(again.saved.map((s) => s.id)).toEqual([1, 3, 2])
    // Older feed choices from another phone do not overwrite newer ones.
    expect(mergeSync(out, { prefs: { topics: ['old'], updatedAt: '2026-10-01T00:00:00Z' } }, now).prefs.topics).toEqual(['launches'])
  })
})

describe('reader sign-in ids and Google', () => {
  it('reads an email or a mobile number', async () => {
    const { readId } = await import('./reader.ts')
    expect(readId('Ananya@Example.com')).toEqual({ email: 'ananya@example.com' })
    expect(readId('+91 98100 12345')).toEqual({ phone: '9810012345' })
    expect(readId('12345')).toBeNull()
  })
  it('accepts only a real Google token for our app', async () => {
    const { verifyGoogleToken } = await import('./reader.ts')
    const kp = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as { n: string; e: string }
    const keys = [{ kid: 'k1', n: jwk.n, e: jwk.e, kty: 'RSA' }]
    const u = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const now = Date.parse('2026-10-29T12:00:00Z')
    const make = async (claims: object) => {
      const head = `${u({ alg: 'RS256', kid: 'k1' })}.${u(claims)}`
      const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(head)))
      return `${head}.${Buffer.from(sig).toString('base64url')}`
    }
    const good = { sub: '123', email: 'Ananya@Gmail.com', email_verified: true, name: 'Ananya', aud: 'my-client', iss: 'https://accounts.google.com', exp: now / 1000 + 600 }
    expect((await verifyGoogleToken(await make(good), 'my-client', keys, now)).sub).toBe('123')
    await expect(verifyGoogleToken(await make({ ...good, aud: 'other-app' }), 'my-client', keys, now)).rejects.toThrow()
    await expect(verifyGoogleToken(await make({ ...good, exp: now / 1000 - 10 }), 'my-client', keys, now)).rejects.toThrow(/expired/)
    await expect(verifyGoogleToken(await make({ ...good, email_verified: false }), 'my-client', keys, now)).rejects.toThrow(/verified/)
    const t = await make(good)
    await expect(verifyGoogleToken(t.slice(0, -4) + 'AAAA', 'my-client', keys, now)).rejects.toThrow()
  })
})

describe('monthly report email', () => {
  it('builds a full month with people, tasks, leave, website and YouTube', async () => {
    const { buildMonthEmail, prevMonth } = await import('./monthEmail.ts')
    expect(prevMonth('2026-01')).toBe('2025-12')
    expect(prevMonth('2026-11')).toBe('2026-10')
    const p = (name: string, present: number, late: number, absent: number, minutes: number, reports: number) => ({ id: `ph:${name}`, name, present, late, reports, minutes, avgCheckIn: '10:12', workingDays: 26, leave: 26 - present - absent, leaveByKind: {}, absent, tasksDone: 4, tasksOpen: 1, tasksOverdue: 0 })
    const mail = buildMonthEmail(
      {
        month: '2026-10',
        people: [p('Tanisha Sharma', 24, 3, 0, 24 * 480, 22), p('Vimal Singh', 20, 1, 4, 20 * 470, 12)],
        tasks: { given: 12, done: 9, open: 3, overdue: 1, topDone: [{ title: 'Jewar airport reel', who: 'Vimal Singh' }] },
        leaves: [{ name: 'Tanisha Sharma', kind: 'Sick leave', from: '2026-10-14', to: '2026-10-15', days: 2, status: 'approved' }],
        site: { stories: 64, prevStories: 58, views: 18200, sections: [{ name: 'News', n: 40 }, { name: 'Guest Column', n: 8 }], top: [{ title: 'DLF Q2 results <b>', link: 'https://realtynmore.com/x', views: 2100, section: 'News' }] },
        yt: { uploads: 18, prevUploads: 20, shorts: 11, views: 52000, top: [{ id: 'abc', title: 'Interview', views: 9000, short: false }] },
        app: { views: 8400, prevViews: 7000, reads: 3100, prevReads: 2500, searches: [{ q: 'jewar', n: 40 }] },
      },
      'https://realty-more.github.io/rnm-news/',
    )
    expect(mail.subject).toContain('October 2026')
    expect(mail.html).toContain('Tanisha Sharma')
    expect(mail.html).toContain('DLF Q2 results &lt;b&gt;')
    expect(mail.html).toContain('Vimal Singh was absent 4 working days')
    expect(mail.text).toContain('64 stories')
    if (process.env.MONTH_PREVIEW) (await import('node:fs')).writeFileSync(process.env.MONTH_PREVIEW, mail.html)
  })
})

describe('media kit website page', () => {
  const content = { updatedAt: '2026-12-14T12:00:00.000Z', sections: [{ id: 'mag', files: ['magazine1'] }, { id: 'web', files: ['digital1'] }] } as unknown as KitContent
  const ids = (files: { id: string; updated_at: string }[]) => sectionsFor(content, files).map((s) => s.id)
  it('shows only the rates of the PDFs picked for the link', () => {
    expect(ids([{ id: 'magazine1', updated_at: '2026-10-28T00:00:00.000Z' }])).toEqual(['mag'])
  })
  it('hides rates that are older than their PDF', () => {
    expect(ids([{ id: 'magazine1', updated_at: '2026-10-28T00:00:00.000Z' }, { id: 'digital1', updated_at: '2026-12-20T00:00:00.000Z' }])).toEqual(['mag'])
  })
})
