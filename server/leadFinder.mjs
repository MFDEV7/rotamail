import dns from 'node:dns/promises';
import * as cheerio from 'cheerio';
import { dbGet, dbRun, isEmailSuppressed } from './db.mjs';
import { isSafePublicUrl } from './security.mjs';

const USER_AGENT =
  'RotaMail-PublicDirectoryBot/1.0 (+http://localhost:3847; public contact discovery)';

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
  'root',
  'admin@wordpress',
];

const SECTOR_OSM_TAGS = [
  {
    match: /lojistik|nakliye|taşıma|tasima|kargo|antrepo|depo|gümrük|gumruk|freight|logistics|transport|shipping|warehouse|supply/i,
    osmFilters: [
      '["office"="logistics"]',
      '["office"="transport"]',
      '["office"="moving_company"]',
      '["industrial"="warehouse"]',
      '["industrial"="logistics"]',
      '["craft"="logistics"]',
    ],
    extraRegex: 'lojistik|nakliy|taşıma|tasima|kargo|antrepo|gümrük|gumruk|logistics|freight|transport|shipping|trans\\b|transp',
  },
  {
    match: /inşaat|insaat|mimar|yapı|yapi|construction|architect/i,
    osmFilters: ['["office"="architect"]', '["office"="construction_company"]', '["craft"="builder"]'],
    extraRegex: 'inşaat|insaat|mimar|yapı|yapi|construction|mühendislik|muhendislik',
  },
  {
    match: /yazılım|yazilim|teknoloji|bilişim|bilisim|ajans|software|tech|digital/i,
    osmFilters: ['["office"="it"]', '["office"="telecommunication"]', '["office"="advertising_agency"]'],
    extraRegex: 'yazılım|yazilim|teknoloji|bilişim|bilisim|software|digital|ajans',
  },
  {
    match: /üretim|uretim|fabrika|sanayi|makine|tekstil|mobilya|metal|plastik|manufacturing|factory/i,
    osmFilters: ['["industrial"="factory"]', '["man_made"="works"]', '["office"="company"]'],
    extraRegex: 'sanayi|fabrika|makine|tekstil|mobilya|metal|plastik|üretim|uretim',
  },
  {
    match: /otel|turizm|seyahat|hotel|tourism|travel/i,
    osmFilters: ['["tourism"="hotel"]', '["office"="travel_agent"]'],
    extraRegex: 'otel|hotel|turizm|seyahat|travel',
  },
  {
    match: /sağlık|saglik|klinik|hastane|diş|dis|medikal|health|clinic|medical/i,
    osmFilters: ['["amenity"="clinic"]', '["healthcare"="clinic"]', '["amenity"="dentist"]'],
    extraRegex: 'klinik|sağlık|saglik|hastane|medikal|diş|poliklinik',
  },
  {
    match: /otomotiv|galeri|servis|yedek parça|auto|car/i,
    osmFilters: ['["shop"="car"]', '["shop"="car_repair"]', '["shop"="car_parts"]'],
    extraRegex: 'otomotiv|oto|servis|yedek parça|motors',
  },
  {
    match: /gıda|gida|restoran|kafe|catering|food/i,
    osmFilters: ['["industrial"="food"]', '["shop"="wholesale"]'],
    extraRegex: 'gıda|gida|catering|tarım|tarim|food',
  },
];

// Active live discovery state for real-time UI progress polling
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
  if (/^(info|iletisim|satis|sales|operasyon|operation|teklif|lojistik|export|import|hello|contact|merhaba|kurumsal|ofis)$/i.test(local)) {
    score += 30;
  }
  if (!/(gmail|hotmail|yahoo|outlook|yandex|icloud)\./i.test(domain)) {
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
      const cleaned = href.replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase();
      if (isValidBusinessEmail(cleaned)) {
        found.add(cleaned);
      }
    });
    // Also remove script/style before text scan to reduce noise
    $('script, style, noscript').remove();
    const text = $.root().text();
    const regex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const candidate = m[0].toLowerCase();
      if (isValidBusinessEmail(candidate)) found.add(candidate);
    }
  } catch {
    // fallback plain regex
  }

  // Raw HTML fallback for obfuscated or attribute emails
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
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.7,en;q=0.5',
        ...headers,
      },
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export async function extractContactEmailFromWebsite(websiteUrl) {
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

        // Discover actual contact page links if no email yet
        if (allEmails.size === 0) {
          try {
            const $ = cheerio.load(html);
            $('a[href]').each((_, el) => {
              const href = $(el).attr('href') || '';
              const label = $(el).text().toLowerCase();
              if (
                /iletisim|iletişim|contact|bize-ulasin|bize_ulasin|hakkimizda|about/i.test(
                  href + ' ' + label
                )
              ) {
                try {
                  const resolved = new URL(href, origin);
                  if (resolved.hostname === hostname && resolved.protocol.startsWith('http')) {
                    contactLinks.add(resolved.href);
                  }
                } catch {
                  // ignore malformed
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
    // site unreachable or slow
  }

  // 2. If no email found on homepage, check up to 2 contact pages
  if (allEmails.size === 0) {
    const fallbackPaths = [
      ...Array.from(contactLinks).slice(0, 2),
      `${origin}/iletisim`,
      `${origin}/contact`,
    ];
    const uniquePaths = Array.from(new Set(fallbackPaths)).slice(0, 2);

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

async function queryOverpassForCity(city, keywordsList) {
  const combinedText = keywordsList.join(' ');
  const matchedPresets = SECTOR_OSM_TAGS.filter((p) => p.match.test(combinedText));

  const escapedKeywords = keywordsList
    .map((k) => k.trim())
    .filter((k) => k.length >= 2)
    .map(escapeOverpassRegex);

  const presetRegexParts = matchedPresets.map((p) => p.extraRegex);
  const nameRegex = [...new Set([...escapedKeywords, ...presetRegexParts])].join('|');

  const tagFilters = matchedPresets.flatMap((p) => p.osmFilters);
  const safeCity = city.trim().replace(/"/g, '');

  const queryClauses = [];
  if (nameRegex) {
    queryClauses.push(
      `nwr["name"~"${nameRegex}",i]["website"](area.searchArea);`,
      `nwr["name"~"${nameRegex}",i]["contact:website"](area.searchArea);`,
      `nwr["name"~"${nameRegex}",i]["email"](area.searchArea);`,
      `nwr["name"~"${nameRegex}",i]["contact:email"](area.searchArea);`
    );
  }
  for (const tf of tagFilters.slice(0, 6)) {
    queryClauses.push(
      `nwr${tf}["website"](area.searchArea);`,
      `nwr${tf}["contact:website"](area.searchArea);`,
      `nwr${tf}["email"](area.searchArea);`,
      `nwr${tf}["contact:email"](area.searchArea);`
    );
  }

  const overpassQuery = `
[out:json][timeout:25];
area["name"~"^${escapeOverpassRegex(safeCity)}$",i]["boundary"="administrative"]->.searchArea;
(
  ${queryClauses.join('\n  ')}
);
out tags center 120;
`;

  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(overpassQuery)}`,
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      const elements = Array.isArray(data?.elements) ? data.elements : [];
      return elements
        .map((el) => {
          const tags = el.tags || {};
          const name = tags.name || tags['name:tr'] || tags.operator || '';
          const website = normalizeWebsite(tags.website || tags['contact:website'] || tags.url || '');
          const directEmail = (tags.email || tags['contact:email'] || '').trim().toLowerCase();
          const phone = tags.phone || tags['contact:phone'] || '';
          if (!name || (!website && !directEmail)) return null;
          return {
            company_name: name.trim(),
            website,
            directEmail: isValidBusinessEmail(directEmail) ? directEmail : '',
            phone: phone.trim(),
            city: tags['addr:city'] || safeCity,
            source: 'osm_overpass',
          };
        })
        .filter(Boolean);
    } catch {
      clearTimeout(timer);
    }
  }

  return [];
}

async function queryNominatim(keyword, city) {
  const q = `${keyword.trim()} ${city.trim()}`.trim();
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
    q
  )}&format=jsonv2&extratags=1&addressdetails=1&limit=35`;

  try {
    const res = await fetchWithTimeout(url, 12000, {
      Accept: 'application/json',
    });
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
          item.address?.city || item.address?.province || item.address?.state || city.trim();
        if (!name || (!website && !directEmail)) return null;
        return {
          company_name: name.trim(),
          website,
          directEmail: isValidBusinessEmail(directEmail) ? directEmail : '',
          phone: phone.trim(),
          city: foundCity,
          source: 'osm_nominatim',
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function runLeadDiscovery({
  campaignId,
  keywords,
  cities,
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
  const cityList = String(cities || campaign.cities || 'İstanbul')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (keywordList.length === 0) {
    throw new Error('En az bir sektör veya anahtar kelime girin.');
  }

  const startedAt = new Date().toISOString();
  const runInsert = await dbRun(
    `INSERT INTO discovery_runs (campaign_id, keywords, cities, status, started_at, log_summary)
     VALUES (?, ?, ?, 'running', ?, ?)`,
    campaignId,
    keywordList.join(', '),
    cityList.join(', '),
    startedAt,
    'Kamuya açık işletme dizinleri taranıyor...'
  );
  const runId = Number(runInsert.lastInsertRowid);

  const progress = {
    runId,
    campaignId,
    status: 'running',
    stage: 'İşletme dizinleri sorgulanıyor (OpenStreetMap & Nominatim)...',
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
    ].slice(0, 40);
  };

  try {
    const candidateMap = new Map();

    // Step 1: Query OpenStreetMap Overpass for each city
    for (const city of cityList.slice(0, 6)) {
      progress.stage = `${city} için harita işletme kayıtları taranıyor...`;
      pushLog(`${city} — OpenStreetMap Overpass sorgusu başlatıldı.`);
      const osmItems = await queryOverpassForCity(city, keywordList);
      for (const item of osmItems) {
        const key = (item.website || item.directEmail || item.company_name).toLowerCase();
        if (!candidateMap.has(key)) candidateMap.set(key, item);
      }
      progress.candidatesFound = candidateMap.size;
      pushLog(`${city} — ${osmItems.length} aday işletme bulundu (Toplam: ${candidateMap.size}).`);
      await sleep(500);
    }

    // Step 2: Supplement with Nominatim search for top keywords x cities
    const nominatimPairs = [];
    for (const city of cityList.slice(0, 3)) {
      for (const kw of keywordList.slice(0, 2)) {
        nominatimPairs.push([kw, city]);
      }
    }
    for (const [kw, city] of nominatimPairs.slice(0, 5)) {
      if (candidateMap.size >= maxLeads * 3) break;
      progress.stage = `"${kw} ${city}" için ek firma kayıtları aranıyor...`;
      const nomItems = await queryNominatim(kw, city);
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
        pushLog(`"${kw} ${city}" — +${addedHere} yeni firma adayı eklendi.`);
      }
      await sleep(1100);
    }

    const candidates = Array.from(candidateMap.values());
    candidates.sort((a, b) => (b.directEmail ? 1 : 0) - (a.directEmail ? 1 : 0));

    progress.stage = `${candidates.length} firmanın kamuya açık iletişim e-postaları doğrulanıyor...`;
    pushLog(`${candidates.length} aday işletmeden kurumsal e-posta çıkarımı ve MX doğrulaması başlıyor.`);

    const CONCURRENCY = 5;
    let index = 0;

    async function worker() {
      while (index < candidates.length && progress.leadsAdded < maxLeads) {
        const current = candidates[index++];
        if (!current) break;

        let email = current.directEmail;
        let source = current.source;

        if (!email && current.website) {
          progress.sitesScanned++;
          email = await extractContactEmailFromWebsite(current.website);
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
            campaign_id, company_name, email, website, phone, city, sector,
            source, mx_verified, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          campaignId,
          current.company_name,
          normalizedEmail,
          current.website || '',
          current.phone || '',
          current.city || cityList[0] || '',
          campaign.sector || keywordList[0],
          source,
          1,
          new Date().toISOString()
        );

        if (res.changes > 0) {
          progress.leadsAdded++;
          pushLog(`✓ ${current.company_name} (${normalizedEmail}) eklendi.`);
        } else {
          progress.duplicatesSkipped++;
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

    const finishedAt = new Date().toISOString();
    const summary = `${candidates.length} firma incelendi, ${progress.sitesScanned} web sitesi tarandı, ${progress.leadsAdded} doğrulanmış yeni e-posta eklendi (${progress.duplicatesSkipped} mükerrer atlandı).`;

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
      `UPDATE campaigns SET last_discovery_at = ?, updated_at = ? WHERE id = ?`,
      finishedAt,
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
