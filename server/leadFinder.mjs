import dns from 'node:dns/promises';
import * as cheerio from 'cheerio';
import { dbGet, dbRun, isEmailSuppressed } from './db.mjs';
import { isSafePublicUrl } from './security.mjs';

const USER_AGENT =
  'RotaMail-PublicDirectoryBot/1.1 (+https://rotamail.local; public B2B contact discovery)';

export const COUNTRIES = [
  { code: 'TR', name: 'Türkiye', region: 'tr', nativeNames: ['Türkiye', 'Turkey'], lang: 'tr' },
  { code: 'DE', name: 'Almanya', region: 'eu', nativeNames: ['Deutschland', 'Germany'], lang: 'de' },
  { code: 'NL', name: 'Hollanda', region: 'eu', nativeNames: ['Nederland', 'Netherlands'], lang: 'nl' },
  { code: 'IT', name: 'İtalya', region: 'eu', nativeNames: ['Italia', 'Italy'], lang: 'it' },
  { code: 'FR', name: 'Fransa', region: 'eu', nativeNames: ['France'], lang: 'fr' },
  { code: 'GB', name: 'İngiltere', region: 'eu', nativeNames: ['United Kingdom'], lang: 'en' },
  { code: 'BE', name: 'Belçika', region: 'eu', nativeNames: ['België', 'Belgique', 'Belgium'], lang: 'nl' },
  { code: 'ES', name: 'İspanya', region: 'eu', nativeNames: ['España', 'Spain'], lang: 'es' },
  { code: 'PL', name: 'Polonya', region: 'eu', nativeNames: ['Polska', 'Poland'], lang: 'pl' },
  { code: 'AT', name: 'Avusturya', region: 'eu', nativeNames: ['Österreich', 'Austria'], lang: 'de' },
  { code: 'CH', name: 'İsviçre', region: 'eu', nativeNames: ['Schweiz', 'Suisse', 'Switzerland'], lang: 'de' },
  { code: 'CZ', name: 'Çekya', region: 'eu', nativeNames: ['Česko', 'Czechia'], lang: 'en' },
  { code: 'RO', name: 'Romanya', region: 'eu', nativeNames: ['România', 'Romania'], lang: 'en' },
  { code: 'BG', name: 'Bulgaristan', region: 'eu', nativeNames: ['България', 'Bulgaria'], lang: 'en' },
  { code: 'GR', name: 'Yunanistan', region: 'eu', nativeNames: ['Ελλάδα', 'Greece'], lang: 'en' },
  { code: 'HU', name: 'Macaristan', region: 'eu', nativeNames: ['Magyarország', 'Hungary'], lang: 'en' },
  { code: 'SE', name: 'İsveç', region: 'eu', nativeNames: ['Sverige', 'Sweden'], lang: 'en' },
  { code: 'DK', name: 'Danimarka', region: 'eu', nativeNames: ['Danmark', 'Denmark'], lang: 'en' },
  { code: 'AE', name: 'BAE (Dubai)', region: 'mena', nativeNames: ['United Arab Emirates'], lang: 'en' },
  { code: 'SA', name: 'Suudi Arabistan', region: 'mena', nativeNames: ['Saudi Arabia'], lang: 'en' },
  { code: 'QA', name: 'Katar', region: 'mena', nativeNames: ['Qatar'], lang: 'en' },
  { code: 'EG', name: 'Mısır', region: 'mena', nativeNames: ['Egypt'], lang: 'en' },
  { code: 'IQ', name: 'Irak', region: 'mena', nativeNames: ['Iraq'], lang: 'en' },
  { code: 'AZ', name: 'Azerbaycan', region: 'cis', nativeNames: ['Azərbaycan', 'Azerbaijan'], lang: 'tr' },
  { code: 'GE', name: 'Gürcistan', region: 'cis', nativeNames: ['Georgia'], lang: 'en' },
  { code: 'KZ', name: 'Kazakistan', region: 'cis', nativeNames: ['Kazakhstan'], lang: 'en' },
  { code: 'UZ', name: 'Özbekistan', region: 'cis', nativeNames: ['Uzbekistan'], lang: 'en' },
  { code: 'US', name: 'ABD', region: 'americas', nativeNames: ['United States'], lang: 'en' },
  { code: 'CA', name: 'Kanada', region: 'americas', nativeNames: ['Canada'], lang: 'en' },
  { code: 'MX', name: 'Meksika', region: 'americas', nativeNames: ['México', 'Mexico'], lang: 'es' },
  { code: 'CN', name: 'Çin', region: 'asia', nativeNames: ['China'], lang: 'en' },
  { code: 'SG', name: 'Singapur', region: 'asia', nativeNames: ['Singapore'], lang: 'en' },
  { code: 'JP', name: 'Japonya', region: 'asia', nativeNames: ['Japan'], lang: 'en' },
  { code: 'KR', name: 'Güney Kore', region: 'asia', nativeNames: ['South Korea'], lang: 'en' },
  { code: 'IN', name: 'Hindistan', region: 'asia', nativeNames: ['India'], lang: 'en' },
];

export const COUNTRY_GROUPS = [
  { id: 'tr', label: 'Türkiye', codes: ['TR'] },
  {
    id: 'eu_top',
    label: 'Ana Avrupa Hatları',
    codes: ['DE', 'NL', 'IT', 'FR', 'BE', 'AT', 'PL', 'ES', 'GB'],
  },
  {
    id: 'eu_all',
    label: 'Tüm Avrupa',
    codes: ['DE', 'NL', 'IT', 'FR', 'GB', 'BE', 'ES', 'PL', 'AT', 'CH', 'CZ', 'RO', 'BG', 'GR', 'HU', 'SE', 'DK'],
  },
  { id: 'mena', label: 'Orta Doğu & Körfez', codes: ['AE', 'SA', 'QA', 'EG', 'IQ'] },
  { id: 'cis', label: 'Kafkasya & Orta Asya', codes: ['AZ', 'GE', 'KZ', 'UZ'] },
  { id: 'americas', label: 'Kuzey Amerika', codes: ['US', 'CA', 'MX'] },
  { id: 'asia', label: 'Asya Lojistik Üsleri', codes: ['CN', 'SG', 'JP', 'KR', 'IN'] },
];

const COUNTRY_BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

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
  'root',
];

const SECTOR_PRESETS = [
  {
    match: /lojistik|nakliye|taşıma|tasima|kargo|antrepo|depo|gümrük|gumruk|freight|logistics|transport|shipping|warehouse|spedition|forwarding|cargo/i,
    osmFilters: [
      '["office"="logistics"]',
      '["office"="transport"]',
      '["office"="moving_company"]',
      '["industrial"="warehouse"]',
      '["industrial"="logistics"]',
      '["craft"="logistics"]',
    ],
    multilingualRegex:
      'lojistik|nakliy|taşıma|tasima|kargo|antrepo|gümrük|gumruk|logistics|logistik|logistique|logistica|logistiek|logistyka|spedition|spedizioni|spedycja|freight|forwarding|transitaire|transport|shipping|cargo|expeditie',
    nominatimByLang: {
      tr: ['lojistik', 'nakliye'],
      en: ['logistics', 'freight forwarding'],
      de: ['Spedition', 'Logistik'],
      fr: ['logistique', 'transport fret'],
      it: ['logistica', 'spedizioni'],
      es: ['logistica', 'transporte carga'],
      nl: ['logistiek', 'transport expeditie'],
      pl: ['spedycja', 'logistyka'],
    },
  },
  {
    match: /inşaat|insaat|mimar|yapı|yapi|construction|architect|bau/i,
    osmFilters: ['["office"="architect"]', '["office"="construction_company"]', '["craft"="builder"]'],
    multilingualRegex: 'inşaat|insaat|mimar|yapı|yapi|construction|architect|bauunternehmen|ingegneria',
    nominatimByLang: {
      tr: ['inşaat', 'mimarlık'],
      en: ['construction company'],
      de: ['Bauunternehmen'],
      fr: ['construction'],
      it: ['costruzioni'],
      es: ['construccion'],
      nl: ['bouwbedrijf'],
      pl: ['budowlana'],
    },
  },
  {
    match: /yazılım|yazilim|teknoloji|bilişim|bilisim|ajans|software|tech|digital/i,
    osmFilters: ['["office"="it"]', '["office"="telecommunication"]', '["office"="advertising_agency"]'],
    multilingualRegex: 'yazılım|yazilim|teknoloji|bilişim|bilisim|software|digital|tech|systems|solutions',
    nominatimByLang: {
      tr: ['yazılım', 'teknoloji'],
      en: ['software company'],
      de: ['Softwareentwicklung'],
      fr: ['logiciel'],
      it: ['software'],
      es: ['software'],
      nl: ['software'],
      pl: ['software'],
    },
  },
  {
    match: /üretim|uretim|fabrika|sanayi|makine|tekstil|mobilya|metal|plastik|manufacturing|factory|industrial/i,
    osmFilters: ['["industrial"="factory"]', '["man_made"="works"]', '["office"="company"]'],
    multilingualRegex: 'sanayi|fabrika|makine|tekstil|mobilya|metal|plastik|manufacturing|industrial|maschinenbau|industrie',
    nominatimByLang: {
      tr: ['sanayi', 'fabrika'],
      en: ['manufacturing', 'industrial'],
      de: ['Maschinenbau', 'Industrie'],
      fr: ['industrie'],
      it: ['industria'],
      es: ['industria'],
      nl: ['industrie'],
      pl: ['produkcja'],
    },
  },
  {
    match: /otel|turizm|seyahat|hotel|tourism|travel/i,
    osmFilters: ['["tourism"="hotel"]', '["office"="travel_agent"]'],
    multilingualRegex: 'otel|hotel|turizm|seyahat|travel|resort',
    nominatimByLang: {
      tr: ['otel', 'turizm'],
      en: ['hotel'],
      de: ['Hotel'],
      fr: ['hotel'],
      it: ['hotel'],
      es: ['hotel'],
      nl: ['hotel'],
      pl: ['hotel'],
    },
  },
  {
    match: /sağlık|saglik|klinik|hastane|diş|dis|medikal|health|clinic|medical/i,
    osmFilters: ['["amenity"="clinic"]', '["healthcare"="clinic"]', '["amenity"="dentist"]'],
    multilingualRegex: 'klinik|sağlık|saglik|hastane|medikal|clinic|medical|healthcare',
    nominatimByLang: {
      tr: ['klinik', 'medikal'],
      en: ['medical clinic'],
      de: ['Klinik'],
      fr: ['clinique'],
      it: ['clinica'],
      es: ['clinica'],
      nl: ['kliniek'],
      pl: ['klinika'],
    },
  },
  {
    match: /otomotiv|galeri|servis|yedek parça|auto|car|automotive/i,
    osmFilters: ['["shop"="car"]', '["shop"="car_repair"]', '["shop"="car_parts"]'],
    multilingualRegex: 'otomotiv|automotive|motors|autohaus',
    nominatimByLang: {
      tr: ['otomotiv'],
      en: ['automotive'],
      de: ['Autohaus'],
      fr: ['automobile'],
      it: ['automotive'],
      es: ['automotriz'],
      nl: ['automotive'],
      pl: ['motoryzacja'],
    },
  },
  {
    match: /gıda|gida|catering|food|tarım|tarim|export|import|ithalat|ihracat/i,
    osmFilters: ['["industrial"="food"]', '["shop"="wholesale"]'],
    multilingualRegex: 'gıda|gida|food|wholesale|export|import|trading|handel',
    nominatimByLang: {
      tr: ['gıda toptan', 'ihracat'],
      en: ['food wholesale', 'import export'],
      de: ['Großhandel', 'Import Export'],
      fr: ['import export'],
      it: ['alimentari'],
      es: ['alimentos'],
      nl: ['groothandel'],
      pl: ['hurtownia'],
    },
  },
];

export const activeDiscoveryState = new Map();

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
  const email = String(raw).trim().toLowerCase().replace(/^mailto:/i, '').split('?')[0];
  if (email.length < 6 || email.length > 120) return false;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/.test(email)) return false;

  const [local, domain] = email.split('@');
  if (!local || !domain) return false;
  if (/\.(png|jpg|jpeg|gif|svg|webp|ico|css|js|woff|woff2|pdf|zip)$/i.test(email)) return false;
  if (BLOCKED_EMAIL_DOMAINS.has(domain)) return false;
  for (const blocked of BLOCKED_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return false;
  }
  for (const prefix of BLOCKED_EMAIL_PREFIXES) {
    if (local === prefix || local.startsWith(`${prefix}.`) || local.startsWith(`${prefix}_`)) {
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

function scoreEmail(email, siteHostname = '') {
  const lower = email.toLowerCase();
  const [local, domain] = lower.split('@');
  let score = 0;
  const cleanHost = siteHostname.replace(/^www\./i, '').toLowerCase();
  if (cleanHost && (domain === cleanHost || cleanHost.endsWith(`.${domain}`))) {
    score += 50;
  }
  if (
    /^(info|iletisim|satis|sales|operasyon|operations|operation|teklif|lojistik|logistics|freight|shipping|dispatch|export|import|hello|contact|kontakt|vertrieb|spedizioni|commercial|office|ofis|kurumsal|mail|enquiry|inquiry)$/i.test(
      local
    )
  ) {
    score += 30;
  }
  if (!/(gmail|hotmail|yahoo|outlook|yandex|icloud|gmx|web\.de)\./i.test(domain)) {
    score += 15;
  }
  return score;
}

function extractEmailsFromHtml(html) {
  const found = new Set();
  if (!html) return [];

  try {
    const $ = cheerio.load(html);
    $('a[href^="mailto:"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const cleaned = decodeURIComponent(href)
        .replace(/^mailto:/i, '')
        .split('?')[0]
        .trim()
        .toLowerCase();
      if (isValidBusinessEmail(cleaned)) {
        found.add(cleaned);
      }
    });
    $('script, style, noscript').remove();
    const text = $.root().text();
    const regex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const candidate = m[0].toLowerCase();
      if (isValidBusinessEmail(candidate)) found.add(candidate);
    }
  } catch {
    // fallback below
  }

  const rawRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;
  let m;
  while ((m = rawRegex.exec(html)) !== null) {
    const candidate = m[0].toLowerCase();
    if (isValidBusinessEmail(candidate)) found.add(candidate);
  }

  return Array.from(found);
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
        'Accept-Language': 'en-US,en;q=0.9,tr;q=0.8,de;q=0.7,fr;q=0.6',
        ...headers,
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function extractContactEmailFromWebsite(websiteUrl, lang = 'en') {
  const normalized = normalizeWebsite(websiteUrl);
  if (!normalized) return null;

  let origin;
  let hostname;
  try {
    const u = new URL(normalized);
    origin = u.origin;
    hostname = u.hostname;
  } catch {
    return null;
  }

  const allEmails = new Set();
  const contactLinks = new Set();

  // 1. Fetch homepage
  try {
    const res = await fetchWithTimeout(normalized, 6500);
    if (res.ok) {
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('text/html') || contentType.includes('text/plain')) {
        const html = (await res.text()).slice(0, 450_000);
        for (const e of extractEmailsFromHtml(html)) allEmails.add(e);

        if (allEmails.size === 0) {
          try {
            const $ = cheerio.load(html);
            $('a[href]').each((_, el) => {
              const href = $(el).attr('href') || '';
              const label = $(el).text().toLowerCase();
              // Multilingual contact & legal imprint paths (TR, EN, DE, FR, IT, ES, NL, PL)
              if (
                /iletisim|iletişim|contact|kontakt|impressum|contatti|contacto|bize-ulasin|mentions-legales|aviso-legal|hakkimizda|about|over-ons|chi-siamo|o-nas/i.test(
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
    // skip unreachable
  }

  // 2. Check multilingual contact/imprint fallback pages if homepage had no email
  if (allEmails.size === 0) {
    const langFallbacks = {
      tr: [`${origin}/iletisim`, `${origin}/contact`],
      de: [`${origin}/impressum`, `${origin}/kontakt`, `${origin}/contact`],
      fr: [`${origin}/contact`, `${origin}/mentions-legales`],
      it: [`${origin}/contatti`, `${origin}/contact`],
      es: [`${origin}/contacto`, `${origin}/contact`],
      nl: [`${origin}/contact`, `${origin}/over-ons`],
      pl: [`${origin}/kontakt`, `${origin}/contact`],
      en: [`${origin}/contact`, `${origin}/contact-us`],
    };
    const candidates = [
      ...Array.from(contactLinks).slice(0, 2),
      ...(langFallbacks[lang] || langFallbacks.en),
    ];
    const uniquePaths = Array.from(new Set(candidates)).slice(0, 3);

    for (const contactUrl of uniquePaths) {
      if (allEmails.size > 0) break;
      try {
        const res = await fetchWithTimeout(contactUrl, 5500);
        if (res.ok) {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('text/html') || ct.includes('text/plain')) {
            const html = (await res.text()).slice(0, 350_000);
            for (const e of extractEmailsFromHtml(html)) allEmails.add(e);
          }
        }
      } catch {
        // skip
      }
    }
  }

  if (allEmails.size === 0) return null;

  const sorted = Array.from(allEmails).sort(
    (a, b) => scoreEmail(b, hostname) - scoreEmail(a, hostname)
  );
  return sorted[0];
}

async function postOverpass(query) {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 26000);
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

async function queryOverpassByCountryOrCity({ countryCode, city, keywordsList }) {
  const countryMeta = COUNTRY_BY_CODE.get(countryCode) || {
    code: countryCode,
    name: countryCode,
    lang: 'en',
  };
  const combinedText = keywordsList.join(' ');
  const matchedPresets = SECTOR_PRESETS.filter((p) => p.match.test(combinedText));

  const escapedKeywords = keywordsList
    .map((k) => k.trim())
    .filter((k) => k.length >= 2)
    .map(escapeOverpassRegex);

  const presetRegexParts = matchedPresets.map((p) => p.multilingualRegex);
  const nameRegex = [...new Set([...escapedKeywords, ...presetRegexParts])].join('|');
  const tagFilters = matchedPresets.flatMap((p) => p.osmFilters);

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

  const limit = safeCity ? 120 : 160;
  const query = `
[out:json][timeout:25];
${areaDecl}
(
  ${queryClauses.join('\n  ')}
);
out tags center ${limit};
`;

  let elements = await postOverpass(query);

  // If city-restricted query returned 0 inside countryArea (e.g. localized city spelling), try city standalone
  if (elements.length === 0 && safeCity) {
    const fallbackQuery = `
[out:json][timeout:25];
area["name"~"^${escapeOverpassRegex(safeCity)}$",i]["boundary"="administrative"]->.searchArea;
(
  ${queryClauses.join('\n  ')}
);
out tags center 100;
`;
    elements = await postOverpass(fallbackQuery);
  }

  return mapOverpassElements(elements, safeCity, countryCode, countryMeta.lang);
}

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

export async function runLeadDiscovery({
  campaignId,
  keywords,
  cities,
  countries,
  maxLeads = 35,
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

  const countryLabels = countryCodes.map((c) => COUNTRY_BY_CODE.get(c)?.name || c).join(', ');
  const startedAt = new Date().toISOString();
  const runInsert = await dbRun(
    `INSERT INTO discovery_runs (campaign_id, keywords, cities, countries, status, started_at, log_summary)
     VALUES (?, ?, ?, ?, 'running', ?, ?)`,
    campaignId,
    keywordList.join(', '),
    cityList.join(', ') || 'Tüm Ülke',
    countryCodes.join(','),
    startedAt,
    `Küresel tarama başlatıldı (${countryLabels})...`
  );
  const runId = Number(runInsert.lastInsertRowid);

  const progress = {
    runId,
    campaignId,
    status: 'running',
    stage: `${countryLabels} için küresel işletme dizinleri sorgulanıyor...`,
    candidatesFound: 0,
    sitesScanned: 0,
    leadsAdded: 0,
    duplicatesSkipped: 0,
    invalidSkipped: 0,
    recentLogs: [],
    startedAt,
    finishedAt: null,
  };
  activeDiscoveryState.set(campaignId, progress);

  const pushLog = (msg) => {
    progress.recentLogs = [
      { time: new Date().toLocaleTimeString('tr-TR'), message: msg },
      ...progress.recentLogs,
    ].slice(0, 50);
  };

  try {
    const candidateMap = new Map();
    const matchedPreset = SECTOR_PRESETS.find((p) => p.match.test(keywordList.join(' ')));

    // Step 1: Query OpenStreetMap Overpass per selected country (and cities if single country + cities entered)
    const targets = [];
    if (countryCodes.length === 1 && cityList.length > 0) {
      for (const city of cityList.slice(0, 6)) {
        targets.push({ countryCode: countryCodes[0], city });
      }
    } else {
      for (const code of countryCodes.slice(0, 12)) {
        targets.push({ countryCode: code, city: '' });
      }
    }

    for (const target of targets) {
      if (candidateMap.size >= maxLeads * 4) break;
      const cName = COUNTRY_BY_CODE.get(target.countryCode)?.name || target.countryCode;
      const scopeLabel = target.city ? `${target.city} (${cName})` : `${cName} geneli`;
      progress.stage = `${scopeLabel} taranıyor...`;
      pushLog(`${scopeLabel} — OpenStreetMap küresel sorgusu başlatıldı.`);

      const items = await queryOverpassByCountryOrCity({
        countryCode: target.countryCode,
        city: target.city,
        keywordsList: keywordList,
      });

      for (const item of items) {
        const key = (item.website || item.directEmail || item.company_name).toLowerCase();
        if (!candidateMap.has(key)) candidateMap.set(key, item);
      }
      progress.candidatesFound = candidateMap.size;
      pushLog(`${scopeLabel} — ${items.length} firma adayı bulundu (Toplam: ${candidateMap.size}).`);
      await sleep(450);
    }

    // Step 2: Multilingual Nominatim supplement per country
    for (const code of countryCodes.slice(0, 6)) {
      if (candidateMap.size >= maxLeads * 4) break;
      const cMeta = COUNTRY_BY_CODE.get(code) || { name: code, lang: 'en' };
      const localizedTerms =
        matchedPreset?.nominatimByLang?.[cMeta.lang] ||
        matchedPreset?.nominatimByLang?.en ||
        keywordList.slice(0, 1);

      const cityForNom = countryCodes.length === 1 && cityList.length > 0 ? cityList[0] : '';
      for (const term of localizedTerms.slice(0, 1)) {
        progress.stage = `${cMeta.name} — "${term}" için ek firma kayıtları aranıyor...`;
        const nomItems = await queryNominatimGlobal({
          keyword: term,
          city: cityForNom,
          countryCode: code,
        });
        let addedHere = 0;
        for (const item of nomItems) {
          const key = (item.website || item.directEmail || item.company_name).toLowerCase();
          if (!candidateMap.has(key)) {
            candidateMap.set(key, item);
            addedHere++;
          }
        }
        progress.candidatesFound = candidateMap.size;
        if (addedHere > 0) {
          pushLog(`${cMeta.name} ("${term}") — +${addedHere} yeni aday eklendi.`);
        }
        await sleep(1100);
      }
    }

    const candidates = Array.from(candidateMap.values());
    // Balance across multiple countries using round-robin + directEmail priority
    candidates.sort((a, b) => (b.directEmail ? 1 : 0) - (a.directEmail ? 1 : 0));

    progress.stage = `${candidates.length} firmanın web sitelerinden çok dilli e-posta çıkarılıyor...`;
    pushLog(
      `${candidates.length} aday işletme için çok dilli iletişim/impressum taraması ve MX doğrulaması başlıyor.`
    );

    const CONCURRENCY = 6;
    let index = 0;

    async function worker() {
      while (index < candidates.length && progress.leadsAdded < maxLeads) {
        const current = candidates[index++];
        if (!current) break;

        let email = current.directEmail;
        let source = current.source;

        if (!email && current.website) {
          progress.sitesScanned++;
          email = await extractContactEmailFromWebsite(current.website, current.lang || 'en');
          source = 'web_crawl';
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

        const res = await dbRun(
          `INSERT OR IGNORE INTO leads (
            campaign_id, company_name, email, website, phone, city, country, sector,
            source, mx_verified, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          campaignId,
          current.company_name,
          normalizedEmail,
          current.website || '',
          current.phone || '',
          current.city || '',
          current.country || countryCodes[0],
          campaign.sector || keywordList[0],
          source,
          1,
          new Date().toISOString()
        );

        if (res.changes > 0) {
          progress.leadsAdded++;
          pushLog(`✓ [${current.country}] ${current.company_name} (${normalizedEmail})`);
        } else {
          progress.duplicatesSkipped++;
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

    const finishedAt = new Date().toISOString();
    const summary = `${countryLabels}: ${candidates.length} firma incelendi, ${progress.sitesScanned} web sitesi tarandı, ${progress.leadsAdded} doğrulanmış yeni e-posta eklendi (${progress.duplicatesSkipped} mükerrer atlandı).`;

    progress.status = 'completed';
    progress.stage = summary;
    progress.finishedAt = finishedAt;
    pushLog(`Tarama tamamlandı: ${summary}`);

    await dbRun(
      `UPDATE discovery_runs
       SET status = 'completed', sites_scanned = ?, leads_found = ?, duplicates_skipped = ?, log_summary = ?, finished_at = ?
       WHERE id = ?`,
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
    pushLog(`Hata oluştu: ${message}`);

    await dbRun(
      `UPDATE discovery_runs SET status = 'failed', log_summary = ?, finished_at = ? WHERE id = ?`,
      message,
      finishedAt,
      runId
    );

    throw err;
  }
}
