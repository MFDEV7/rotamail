import dns from 'node:dns/promises';
import * as cheerio from 'cheerio';
import { dbGet, dbRun, isEmailSuppressed } from './db.mjs';
import { isSafePublicUrl } from './security.mjs';
import {
  COUNTRIES,
  COUNTRY_BY_CODE,
  COUNTRY_GROUPS,
  INDUSTRY_PROFILES,
} from './globalCatalog.mjs';

export { COUNTRIES, COUNTRY_GROUPS };

const USER_AGENT =
  'RotaMail-GlobalContactDiscovery/2.0 (+https://rotamail.local; public B2B directory scanner)';

const BLOCKED_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'sentry.io',
  'wixpress.com',
  'wix.com',
  'wordpress.org',
  'wordpress.com',
  'cloudflare.com',
  'googleapis.com',
  'gstatic.com',
  'w3.org',
  'schema.org',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'youtube.com',
  'google.com',
  'apple.com',
  'microsoft.com',
  'github.com',
  'gravatar.com',
  'jsdelivr.net',
  'unpkg.com',
  'domain.com',
  'yourdomain.com',
  'email.com',
  'test.com',
  'localhost',
]);

const BLOCKED_EMAIL_PREFIXES = [
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'webmaster',
  'abuse',
  'privacy',
  'gdpr',
  'kvkk',
  'dpo',
  'datenschutz',
  'security',
  'root',
  'hostmaster',
  'unsubscribe',
  'bounce',
];

export const activeDiscoveryState = new Map();
const cancelTokens = new Map();

export function cancelLeadDiscovery(campaignId) {
  const cid = Number(campaignId);
  const ctrl = cancelTokens.get(cid);
  if (ctrl) {
    ctrl.cancelled = true;
    return true;
  }
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeOverpassRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeWebsite(raw) {
  if (!raw) return '';
  let url = String(raw).trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    url = `https://${url}`;
  }
  try {
    const parsed = new URL(url);
    if (!parsed.hostname || !parsed.hostname.includes('.')) return '';
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname);
  } catch {
    return '';
  }
}

export function isValidBusinessEmail(raw) {
  if (!raw) return false;
  const email = String(raw)
    .trim()
    .toLowerCase()
    .replace(/^mailto:/i, '')
    .split('?')[0]
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  if (email.length < 6 || email.length > 120) return false;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/.test(email)) return false;

  const [local, domain] = email.split('@');
  if (!local || !domain) return false;
  if (/\.(png|jpg|jpeg|gif|svg|webp|ico|css|js|woff|woff2|pdf|zip|mp4|xml)$/i.test(email)) {
    return false;
  }
  if (/^[0-9a-f]{24,}$/.test(local)) return false; // Hex hash / Sentry ID
  if (BLOCKED_EMAIL_DOMAINS.has(domain)) return false;
  for (const blocked of BLOCKED_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return false;
  }
  for (const prefix of BLOCKED_EMAIL_PREFIXES) {
    if (local === prefix || local.startsWith(`${prefix}.`) || local.startsWith(`${prefix}_`) || local.startsWith(`${prefix}-`)) {
      return false;
    }
  }
  return true;
}

const mxCache = new Map();

export async function verifyEmailMx(email) {
  const domain = String(email).split('@')[1]?.toLowerCase();
  if (!domain) return false;
  if (mxCache.has(domain)) return mxCache.get(domain);
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, reject) => setTimeout(() => reject(new Error('MX timeout')), 3500)),
    ]);
    const ok = Array.isArray(records) && records.length > 0;
    mxCache.set(domain, ok);
    return ok;
  } catch {
    mxCache.set(domain, false);
    return false;
  }
}

export function computeLeadScore({ email, siteHostname = '', mxVerified = false, phone = '', website = '' }) {
  const lower = String(email || '').toLowerCase();
  const [local = '', domain = ''] = lower.split('@');
  let score = 20;

  if (mxVerified) score += 25;

  const cleanHost = siteHostname.replace(/^www\./i, '').toLowerCase();
  if (cleanHost && (domain === cleanHost || cleanHost.endsWith(`.${domain}`) || domain.endsWith(`.${cleanHost}`))) {
    score += 25;
  }

  if (
    /^(info|iletisim|satis|sales|operasyon|operations|operation|teklif|lojistik|logistics|freight|shipping|dispatch|export|import|hello|contact|kontakt|vertrieb|spedizioni|commercial|business|office|ofis|kurumsal|rfq|quote|quotes|cargo|chartering|enquiry|inquiry|mail)$/i.test(
      local
    )
  ) {
    score += 18;
  }

  if (!/(gmail|hotmail|yahoo|outlook|yandex|icloud|gmx|web\.de|aol|live)\./i.test(domain)) {
    score += 7;
  }

  if (website) score += 3;
  if (phone) score += 2;

  return Math.min(100, score);
}

function extractContactsFromHtml(html) {
  const emails = new Set();
  let phone = '';
  if (!html) return { emails: [], phone };

  try {
    const $ = cheerio.load(html);

    // 1. mailto: & tel: links
    $('a[href^="mailto:"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      try {
        const cleaned = decodeURIComponent(href)
          .replace(/^mailto:/i, '')
          .split('?')[0]
          .trim()
          .toLowerCase();
        if (isValidBusinessEmail(cleaned)) emails.add(cleaned);
      } catch {
        // ignore malformed URI encoding
      }
    });

    $('a[href^="tel:"]').each((_, el) => {
      if (phone) return;
      const t = ($(el).attr('href') || '').replace(/^tel:/i, '').trim();
      if (t.length >= 7 && t.length <= 25) phone = t;
    });

    // 2. Structured JSON-LD (Schema.org Organization / LocalBusiness / ContactPoint)
    $('script[type="application/ld+json"]').each((_, el) => {
      const rawJson = $(el).html() || '';
      const jsonEmails = rawJson.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g);
      if (jsonEmails) {
        for (const e of jsonEmails) {
          if (isValidBusinessEmail(e)) emails.add(e.toLowerCase());
        }
      }
      if (!phone) {
        const telMatch = /"telephone"\s*:\s*"([^"]{7,25})"/i.exec(rawJson);
        if (telMatch) phone = telMatch[1].trim();
      }
    });

    // 3. Visible text + common human obfuscations ("info [at] firma [dot] com")
    $('script, style, noscript').remove();
    const text = $.root().text();
    const regex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;
    let m;
    while ((m = regex.exec(text)) !== null) {
      if (isValidBusinessEmail(m[0])) emails.add(m[0].toLowerCase());
    }

    // De-obfuscate "name [at] domain [dot] tld"
    const obfRegex =
      /([a-zA-Z0-9._%+-]+)\s*(?:\[at\]|\(at\)|\sat\s)\s*([a-zA-Z0-9.-]+)\s*(?:\[dot\]|\(dot\)|\sdot\s|\.)\s*([a-zA-Z]{2,10})/gi;
    while ((m = obfRegex.exec(text)) !== null) {
      const assembled = `${m[1]}@${m[2]}.${m[3]}`.toLowerCase();
      if (isValidBusinessEmail(assembled)) emails.add(assembled);
    }
  } catch {
    // fallback below
  }

  // 4. Raw HTML attribute fallback
  const rawRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;
  let m;
  while ((m = rawRegex.exec(html)) !== null) {
    if (isValidBusinessEmail(m[0])) emails.add(m[0].toLowerCase());
  }

  return { emails: Array.from(emails), phone };
}

async function fetchWithTimeout(url, timeoutMs = 6500, headers = {}) {
  const safe = await isSafePublicUrl(url);
  if (!safe) {
    throw new Error('Engellenen özel/yerel ağ adresi (SSRF koruması).');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,tr;q=0.8,de;q=0.7,fr;q=0.6,es;q=0.5',
        ...headers,
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function extractContactFromWebsite(websiteUrl, lang = 'en') {
  const normalized = normalizeWebsite(websiteUrl);
  if (!normalized) return { email: null, phone: '' };

  let origin;
  let hostname;
  try {
    const u = new URL(normalized);
    origin = u.origin;
    hostname = u.hostname;
  } catch {
    return { email: null, phone: '' };
  }

  const allEmails = new Set();
  const contactLinks = new Set();
  let foundPhone = '';

  // 1. Scan homepage
  try {
    const res = await fetchWithTimeout(normalized, 6500);
    if (res.ok) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('text/html') || ct.includes('text/plain')) {
        const html = (await res.text()).slice(0, 500_000);
        const extracted = extractContactsFromHtml(html);
        for (const e of extracted.emails) allEmails.add(e);
        if (extracted.phone) foundPhone = extracted.phone;

        if (allEmails.size === 0) {
          try {
            const $ = cheerio.load(html);
            $('a[href]').each((_, el) => {
              const href = $(el).attr('href') || '';
              const label = $(el).text().toLowerCase();
              if (
                /iletisim|iletişim|contact|kontakt|impressum|contatti|contacto|contato|bize-ulasin|mentions-legales|aviso-legal|hakkimizda|about|over-ons|chi-siamo|o-nas|export|sales|logistics|kontakty/i.test(
                  `${href} ${label}`
                )
              ) {
                try {
                  const resolved = new URL(href, origin);
                  if (resolved.hostname === hostname && resolved.protocol.startsWith('http')) {
                    contactLinks.add(resolved.href);
                  }
                } catch {
                  // ignore
                }
              }
            });
          } catch {
            // ignore
          }
        }
      }
    }
  } catch {
    // site unreachable
  }

  // 2. Deep check up to 3 multilingual contact/imprint pages if homepage lacked an email
  if (allEmails.size === 0) {
    const langFallbacks = {
      tr: [`${origin}/iletisim`, `${origin}/tr/iletisim`, `${origin}/contact`],
      de: [`${origin}/impressum`, `${origin}/kontakt`, `${origin}/contact`],
      fr: [`${origin}/contact`, `${origin}/mentions-legales`, `${origin}/nous-contacter`],
      it: [`${origin}/contatti`, `${origin}/contact`, `${origin}/chi-siamo`],
      es: [`${origin}/contacto`, `${origin}/contact`, `${origin}/aviso-legal`],
      pt: [`${origin}/contato`, `${origin}/contactos`, `${origin}/contact`],
      nl: [`${origin}/contact`, `${origin}/over-ons`],
      pl: [`${origin}/kontakt`, `${origin}/contact`],
      ru: [`${origin}/contacts`, `${origin}/kontakty`, `${origin}/contact`],
      en: [`${origin}/contact`, `${origin}/contact-us`, `${origin}/about`],
    };

    const prioritized = [
      ...Array.from(contactLinks).slice(0, 2),
      ...(langFallbacks[lang] || langFallbacks.en),
    ];
    const uniquePaths = Array.from(new Set(prioritized)).slice(0, 3);

    for (const contactUrl of uniquePaths) {
      if (allEmails.size > 0) break;
      try {
        const res = await fetchWithTimeout(contactUrl, 5500);
        if (res.ok) {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('text/html') || ct.includes('text/plain')) {
            const html = (await res.text()).slice(0, 350_000);
            const extracted = extractContactsFromHtml(html);
            for (const e of extracted.emails) allEmails.add(e);
            if (!foundPhone && extracted.phone) foundPhone = extracted.phone;
          }
        }
      } catch {
        // skip
      }
    }
  }

  if (allEmails.size === 0) return { email: null, phone: foundPhone };

  const sorted = Array.from(allEmails).sort(
    (a, b) =>
      computeLeadScore({ email: b, siteHostname: hostname }) -
      computeLeadScore({ email: a, siteHostname: hostname })
  );
  return { email: sorted[0], phone: foundPhone };
}

// --- ENGINE 1: OpenStreetMap Overpass (Hub-aware + Country-wide) ---
async function postOverpass(query) {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 24000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(query)}`,
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      return Array.isArray(data?.elements) ? data.elements : [];
    } catch {
      clearTimeout(timer);
    }
  }
  return [];
}

function mapOverpassElements(elements, fallbackCity, countryCode, lang) {
  return elements
    .map((el) => {
      const tags = el.tags || {};
      const name = tags.name || tags['name:en'] || tags['name:tr'] || tags.operator || '';
      const website = normalizeWebsite(tags.website || tags['contact:website'] || tags.url || '');
      const directEmail = (tags.email || tags['contact:email'] || '').trim().toLowerCase();
      const phone = tags.phone || tags['contact:phone'] || '';
      if (!name || (!website && !directEmail)) return null;
      return {
        company_name: name.trim(),
        website,
        directEmail: isValidBusinessEmail(directEmail) ? directEmail : '',
        phone: phone.trim(),
        city: tags['addr:city'] || fallbackCity || '',
        country: countryCode,
        lang,
        source: 'osm_overpass',
      };
    })
    .filter(Boolean);
}

async function queryOverpass({ countryCode, city, keywordsList, matchedProfiles }) {
  const countryMeta = COUNTRY_BY_CODE.get(countryCode) || {
    code: countryCode,
    name: countryCode,
    lang: 'en',
  };

  const escapedKeywords = keywordsList
    .map((k) => k.trim())
    .filter((k) => k.length >= 2)
    .map(escapeOverpassRegex);

  const presetRegexParts = matchedProfiles.map((p) => p.multilingualRegex);
  const nameRegex = [...new Set([...escapedKeywords, ...presetRegexParts])].join('|');
  const tagFilters = matchedProfiles.flatMap((p) => p.osmFilters);

  const safeCity = String(city || '').trim().replace(/"/g, '');
  const areaDecl = safeCity
    ? `area["ISO3166-1"="${countryCode}"][admin_level=2]->.countryArea;\narea["name"~"^${escapeOverpassRegex(
        safeCity
      )}$",i]["boundary"="administrative"](area.countryArea)->.searchArea;`
    : `area["ISO3166-1"="${countryCode}"][admin_level=2]->.searchArea;`;

  const queryClauses = [];
  for (const tf of tagFilters.slice(0, 6)) {
    queryClauses.push(
      `nwr${tf}["email"](area.searchArea);`,
      `nwr${tf}["contact:email"](area.searchArea);`,
      `nwr${tf}["website"](area.searchArea);`,
      `nwr${tf}["contact:website"](area.searchArea);`
    );
  }
  if (nameRegex) {
    queryClauses.push(
      `nwr["name"~"${nameRegex}",i]["email"](area.searchArea);`,
      `nwr["name"~"${nameRegex}",i]["contact:email"](area.searchArea);`,
      `nwr["name"~"${nameRegex}",i]["website"](area.searchArea);`,
      `nwr["name"~"${nameRegex}",i]["contact:website"](area.searchArea);`
    );
  }

  const limit = safeCity ? 100 : 140;
  const query = `
[out:json][timeout:22];
${areaDecl}
(
  ${queryClauses.join('\n  ')}
);
out tags center ${limit};
`;

  let elements = await postOverpass(query);
  if (elements.length === 0 && safeCity) {
    const fallbackQuery = `
[out:json][timeout:20];
area["name"~"^${escapeOverpassRegex(safeCity)}$",i]["boundary"="administrative"]->.searchArea;
(
  ${queryClauses.join('\n  ')}
);
out tags center 90;
`;
    elements = await postOverpass(fallbackQuery);
  }

  return mapOverpassElements(elements, safeCity, countryCode, countryMeta.lang);
}

// --- ENGINE 2: Wikidata Global Corporate Registry (SPARQL — 100% Free, Worldwide!) ---
async function queryWikidataCompanies({ countryCode, matchedProfiles, keywordsList }) {
  const countryMeta = COUNTRY_BY_CODE.get(countryCode);
  if (!countryMeta?.wikidataQid) return [];

  const industryQids = Array.from(
    new Set(matchedProfiles.flatMap((p) => p.wikidataIndustries || []))
  ).slice(0, 8);

  let sparql = '';
  if (industryQids.length > 0) {
    const values = industryQids.map((q) => `wd:${q}`).join(' ');
    sparql = `
SELECT DISTINCT ?itemLabel ?website ?hqLabel WHERE {
  VALUES ?ind { ${values} }
  ?item wdt:P17 wd:${countryMeta.wikidataQid} ;
        wdt:P452 ?ind ;
        wdt:P856 ?website .
  OPTIONAL { ?item wdt:P159 ?hq . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,tr,de,fr,es,it,nl,pl,pt". }
} LIMIT 55`;
  } else {
    const kw = escapeOverpassRegex(keywordsList[0] || '').replace(/"/g, '');
    if (!kw || kw.length < 3) return [];
    sparql = `
SELECT DISTINCT ?itemLabel ?website ?hqLabel WHERE {
  ?item wdt:P17 wd:${countryMeta.wikidataQid} ;
        wdt:P31/wdt:P279* wd:Q4830453 ;
        wdt:P856 ?website ;
        rdfs:label ?lbl .
  FILTER(REGEX(?lbl, "${kw}", "i"))
  OPTIONAL { ?item wdt:P159 ?hq . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,tr,de,fr,es". }
} LIMIT 40`;
  }

  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;
  try {
    const res = await fetchWithTimeout(url, 14000, {
      Accept: 'application/sparql-results+json',
    });
    if (!res.ok) return [];
    const data = await res.json();
    const bindings = data?.results?.bindings || [];

    return bindings
      .map((b) => {
        const name = b.itemLabel?.value || '';
        const website = normalizeWebsite(b.website?.value || '');
        const city = b.hqLabel?.value || '';
        if (!name || !website || /^Q\d+$/.test(name)) return null;
        return {
          company_name: name.trim(),
          website,
          directEmail: '',
          phone: '',
          city: /^Q\d+$/.test(city) ? '' : city.trim(),
          country: countryCode,
          lang: countryMeta.lang,
          source: 'wikidata',
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

// --- ENGINE 3: OpenStreetMap Nominatim Global Country-Filtered Search ---
async function queryNominatimGlobal({ keyword, city, countryCode }) {
  const countryMeta = COUNTRY_BY_CODE.get(countryCode) || {
    code: countryCode,
    name: countryCode,
    lang: 'en',
  };
  const q = [keyword, city].filter(Boolean).join(' ').trim();
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
    q
  )}&countrycodes=${encodeURIComponent(countryCode.toLowerCase())}&format=jsonv2&extratags=1&addressdetails=1&limit=35`;

  try {
    const res = await fetchWithTimeout(url, 12000, { Accept: 'application/json' });
    if (!res.ok) return [];
    const rows = await res.json();
    if (!Array.isArray(rows)) return [];

    return rows
      .map((item) => {
        const extra = item.extratags || {};
        const name = item.name || (item.display_name || '').split(',')[0] || '';
        const website = normalizeWebsite(extra.website || extra['contact:website'] || extra.url || '');
        const directEmail = (extra.email || extra['contact:email'] || '').trim().toLowerCase();
        const phone = extra.phone || extra['contact:phone'] || '';
        const foundCity =
          item.address?.city ||
          item.address?.town ||
          item.address?.province ||
          item.address?.state ||
          city ||
          '';
        if (!name || (!website && !directEmail)) return null;
        return {
          company_name: name.trim(),
          website,
          directEmail: isValidBusinessEmail(directEmail) ? directEmail : '',
          phone: phone.trim(),
          city: foundCity,
          country: countryCode,
          lang: countryMeta.lang,
          source: 'osm_nominatim',
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function normalizeCountryCodes(input) {
  const rawList = Array.isArray(input)
    ? input
    : String(input || 'TR')
        .split(',')
        .map((s) => s.trim());

  const valid = rawList
    .map((s) => s.toUpperCase())
    .filter((code) => COUNTRY_BY_CODE.has(code));

  return Array.from(new Set(valid.length > 0 ? valid : ['TR']));
}

// Round-robin interleave candidates across countries so multi-country scans stay evenly balanced
function balanceCandidatesByCountry(candidates) {
  const buckets = new Map();
  for (const item of candidates) {
    const key = item.country || 'TR';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  for (const list of buckets.values()) {
    list.sort((a, b) => (b.directEmail ? 1 : 0) - (a.directEmail ? 1 : 0));
  }
  const result = [];
  const keys = Array.from(buckets.keys());
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const k of keys) {
      const arr = buckets.get(k);
      if (arr.length > 0) {
        result.push(arr.shift());
        remaining = true;
      }
    }
  }
  return result;
}

export async function runLeadDiscovery({
  campaignId,
  keywords,
  cities,
  countries,
  maxLeads = 40,
}) {
  const campaign = await dbGet('SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (!campaign) {
    throw new Error('Kampanya bulunamadı.');
  }

  const keywordList = String(keywords || campaign.keywords || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const cityList = String(cities !== undefined ? cities : campaign.cities || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const countryCodes = normalizeCountryCodes(countries || campaign.countries || 'TR');

  if (keywordList.length === 0) {
    throw new Error('En az bir sektör veya anahtar kelime girin.');
  }

  const ctrl = { cancelled: false };
  cancelTokens.set(campaignId, ctrl);

  const countryLabels =
    countryCodes.length <= 5
      ? countryCodes.map((c) => COUNTRY_BY_CODE.get(c)?.name || c).join(', ')
      : `${countryCodes.slice(0, 4).map((c) => COUNTRY_BY_CODE.get(c)?.name || c).join(', ')} +${countryCodes.length - 4} ülke`;

  const startedAt = new Date().toISOString();
  const runInsert = await dbRun(
    `INSERT INTO discovery_runs (campaign_id, keywords, cities, countries, status, started_at, log_summary)
     VALUES (?, ?, ?, ?, 'running', ?, ?)`,
    campaignId,
    keywordList.join(', '),
    cityList.join(', ') || 'Tüm Ülke',
    countryCodes.join(','),
    startedAt,
    `3 motorlu küresel tarama başlatıldı (${countryLabels})...`
  );
  const runId = Number(runInsert.lastInsertRowid);

  const progress = {
    runId,
    campaignId,
    status: 'running',
    stage: `${countryLabels} için çok kaynaklı küresel keşif başlatıldı...`,
    candidatesFound: 0,
    sitesScanned: 0,
    leadsAdded: 0,
    duplicatesSkipped: 0,
    invalidSkipped: 0,
    sources: { wikidata: 0, overpass: 0, nominatim: 0 },
    recentLogs: [],
    startedAt,
    finishedAt: null,
  };
  activeDiscoveryState.set(campaignId, progress);

  const pushLog = (msg) => {
    progress.recentLogs = [
      { time: new Date().toLocaleTimeString('tr-TR'), message: msg },
      ...progress.recentLogs,
    ].slice(0, 60);
  };

  try {
    const candidateMap = new Map();
    const matchedProfiles = INDUSTRY_PROFILES.filter((p) =>
      p.match.test(`${keywordList.join(' ')} ${campaign.sector || ''}`)
    );

    const addCandidate = (item, sourceBucket) => {
      const key = (item.website || item.directEmail || `${item.country}:${item.company_name}`).toLowerCase();
      if (!candidateMap.has(key)) {
        candidateMap.set(key, item);
        if (sourceBucket && sourceBucket in progress.sources) {
          progress.sources[sourceBucket] += 1;
        }
        return true;
      }
      return false;
    };

    const maxCountriesToQuery = Math.min(countryCodes.length, 15);
    const activeCountries = countryCodes.slice(0, maxCountriesToQuery);

    // STAGE 1: Wikidata Global Company Registry (fast, structured worldwide corporations + websites)
    for (const code of activeCountries) {
      if (ctrl.cancelled || candidateMap.size >= maxLeads * 5) break;
      const cName = COUNTRY_BY_CODE.get(code)?.name || code;
      progress.stage = `[Wikidata] ${cName} şirket kayıtları taranıyor...`;
      const wdItems = await queryWikidataCompanies({
        countryCode: code,
        matchedProfiles,
        keywordsList: keywordList,
      });
      let added = 0;
      for (const item of wdItems) {
        if (addCandidate(item, 'wikidata')) added++;
      }
      progress.candidatesFound = candidateMap.size;
      if (added > 0) {
        pushLog(`[Wikidata] ${cName}: +${added} kurumsal şirket ve web sitesi bulundu.`);
      }
      await sleep(250);
    }

    // STAGE 2: OpenStreetMap Overpass Smart Hub + Country Queries
    const overpassTargets = [];
    if (activeCountries.length === 1 && cityList.length > 0) {
      for (const city of cityList.slice(0, 6)) {
        overpassTargets.push({ countryCode: activeCountries[0], city });
      }
    } else {
      for (const code of activeCountries) {
        const meta = COUNTRY_BY_CODE.get(code);
        const hubs = meta?.hubs || [];
        if (hubs.length > 0) {
          // Pick 2 top trade/port hubs per large country so Overpass responds fast without timeouts
          const hubLimit = activeCountries.length === 1 ? 4 : activeCountries.length <= 3 ? 2 : 1;
          for (const hub of hubs.slice(0, hubLimit)) {
            overpassTargets.push({ countryCode: code, city: hub });
          }
        } else {
          overpassTargets.push({ countryCode: code, city: '' });
        }
      }
    }

    for (const target of overpassTargets.slice(0, 14)) {
      if (ctrl.cancelled || candidateMap.size >= maxLeads * 5) break;
      const cName = COUNTRY_BY_CODE.get(target.countryCode)?.name || target.countryCode;
      const scope = target.city ? `${target.city} (${cName})` : `${cName} geneli`;
      progress.stage = `[OpenStreetMap] ${scope} taranıyor...`;
      const items = await queryOverpass({
        countryCode: target.countryCode,
        city: target.city,
        keywordsList: keywordList,
        matchedProfiles,
      });
      let added = 0;
      for (const item of items) {
        if (addCandidate(item, 'overpass')) added++;
      }
      progress.candidatesFound = candidateMap.size;
      pushLog(`[OpenStreetMap] ${scope}: +${added} işletme bulundu (Toplam aday: ${candidateMap.size}).`);
      await sleep(400);
    }

    // STAGE 3: Multilingual Nominatim Country-Filtered Supplement
    const primaryProfile = matchedProfiles[0];
    for (const code of activeCountries.slice(0, 8)) {
      if (ctrl.cancelled || candidateMap.size >= maxLeads * 5) break;
      const cMeta = COUNTRY_BY_CODE.get(code) || { name: code, lang: 'en' };
      const localizedTerms =
        primaryProfile?.nominatimByLang?.[cMeta.lang] ||
        primaryProfile?.nominatimByLang?.en ||
        keywordList.slice(0, 1);

      const cityHint = activeCountries.length === 1 && cityList.length > 0 ? cityList[0] : '';
      for (const term of localizedTerms.slice(0, 1)) {
        if (ctrl.cancelled) break;
        progress.stage = `[Nominatim] ${cMeta.name} — "${term}" araması...`;
        const nomItems = await queryNominatimGlobal({
          keyword: term,
          city: cityHint,
          countryCode: code,
        });
        let added = 0;
        for (const item of nomItems) {
          if (addCandidate(item, 'nominatim')) added++;
        }
        progress.candidatesFound = candidateMap.size;
        if (added > 0) {
          pushLog(`[Nominatim] ${cMeta.name} ("${term}"): +${added} ek işletme bulundu.`);
        }
        await sleep(1050);
      }
    }

    // STAGE 4: Balanced Multi-Country Website Contact Crawling + MX Verification + Scoring
    const candidates = balanceCandidatesByCountry(Array.from(candidateMap.values()));

    if (!ctrl.cancelled) {
      progress.stage = `${candidates.length} firmanın web sitelerinden çok dilli iletişim & MX doğrulaması yapılıyor...`;
      pushLog(
        `Web tarama & MX doğrulama başladı (${candidates.length} dengelenmiş aday, hedef: ${maxLeads}).`
      );
    }

    const CONCURRENCY = 7;
    let index = 0;

    async function worker() {
      while (!ctrl.cancelled && index < candidates.length && progress.leadsAdded < maxLeads) {
        const current = candidates[index++];
        if (!current) break;

        let email = current.directEmail;
        let phone = current.phone || '';
        let source = current.source;

        if (!email && current.website) {
          progress.sitesScanned++;
          const extracted = await extractContactFromWebsite(current.website, current.lang || 'en');
          email = extracted.email;
          if (!phone && extracted.phone) phone = extracted.phone;
          source = current.source === 'wikidata' ? 'wikidata+web' : 'web_crawl';
        }

        if (!email || !isValidBusinessEmail(email)) {
          progress.invalidSkipped++;
          continue;
        }

        const normalizedEmail = email.trim().toLowerCase();
        if (await isEmailSuppressed(normalizedEmail)) {
          progress.duplicatesSkipped++;
          continue;
        }

        const mxOk = await verifyEmailMx(normalizedEmail);
        if (!mxOk) {
          progress.invalidSkipped++;
          continue;
        }

        let hostname = '';
        try {
          if (current.website) hostname = new URL(current.website).hostname;
        } catch {
          // ignore
        }

        const score = computeLeadScore({
          email: normalizedEmail,
          siteHostname: hostname,
          mxVerified: true,
          phone,
          website: current.website,
        });

        const res = await dbRun(
          `INSERT OR IGNORE INTO leads (
            campaign_id, company_name, email, website, phone, city, country, sector,
            source, mx_verified, quality_score, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'pending', ?)`,
          campaignId,
          current.company_name,
          normalizedEmail,
          current.website || '',
          phone,
          current.city || '',
          current.country || countryCodes[0],
          campaign.sector || keywordList[0],
          source,
          score,
          new Date().toISOString()
        );

        if (res.changes > 0) {
          progress.leadsAdded++;
          pushLog(`✓ [${current.country}] ${current.company_name} → ${normalizedEmail} (Skor: ${score})`);
        } else {
          progress.duplicatesSkipped++;
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

    const finishedAt = new Date().toISOString();
    const finalStatus = ctrl.cancelled ? 'cancelled' : 'completed';
    const summary = ctrl.cancelled
      ? `Tarama durduruldu: ${progress.leadsAdded} doğrulanmış yeni e-posta kaydedildi (${progress.sitesScanned} site tarandı).`
      : `${countryLabels}: ${candidates.length} aday incelendi, ${progress.sitesScanned} site tarandı, ${progress.leadsAdded} doğrulanmış kurumsal e-posta eklendi (${progress.duplicatesSkipped} mükerrer atlandı).`;

    progress.status = finalStatus;
    progress.stage = summary;
    progress.finishedAt = finishedAt;
    pushLog(summary);

    await dbRun(
      `UPDATE discovery_runs
       SET status = ?, sites_scanned = ?, leads_found = ?, duplicates_skipped = ?, log_summary = ?, finished_at = ?
       WHERE id = ?`,
      finalStatus,
      progress.sitesScanned,
      progress.leadsAdded,
      progress.duplicatesSkipped,
      summary,
      finishedAt,
      runId
    );

    await dbRun(
      `UPDATE campaigns SET last_discovery_at = ?, countries = ?, updated_at = ? WHERE id = ?`,
      finishedAt,
      countryCodes.join(','),
      finishedAt,
      campaignId
    );

    return progress;
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const message = err instanceof Error ? err.message : String(err);
    progress.status = 'failed';
    progress.stage = `Hata: ${message}`;
    progress.finishedAt = finishedAt;
    pushLog(`Hata: ${message}`);

    await dbRun(
      `UPDATE discovery_runs SET status = 'failed', log_summary = ?, finished_at = ? WHERE id = ?`,
      message,
      finishedAt,
      runId
    );
    throw err;
  } finally {
    cancelTokens.delete(campaignId);
  }
}
