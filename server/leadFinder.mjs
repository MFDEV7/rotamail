import dns from 'node:dns/promises';
import * as cheerio from 'cheerio';
import { dbAll, dbGet, dbRun } from './db.mjs';
import { isSafePublicUrl, safeFetch } from './security.mjs';
import {
  COUNTRIES,
  COUNTRY_BY_CODE,
  COUNTRY_GROUPS,
  INDUSTRY_PROFILES,
} from './globalCatalog.mjs';

export { COUNTRIES, COUNTRY_GROUPS };

const USER_AGENT =
  'RotaMail-GlobalContactDiscovery/3.0 (+https://rotamail.local; public B2B directory scanner)';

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
  'duckduckgo.com',
  'wikipedia.org',
  'wikimedia.org',
  'wikidata.org',
  'openstreetmap.org',
  'amazon.com',
  'amazonaws.com',
  'godaddy.com',
  'squarespace.com',
  'shopify.com',
  'mailchimp.com',
  'hubspot.com',
  'zendesk.com',
  'intercom.io',
  'crisp.chat',
  'tawk.to',
]);

const SKIPPED_WEB_HOSTS = new Set([
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'wikipedia.org',
  'wikidata.org',
  'yelp.com',
  'tripadvisor.com',
  'indeed.com',
  'glassdoor.com',
  'amazon.com',
  'ebay.com',
  'alibaba.com',
  'aliexpress.com',
  'reddit.com',
  'quora.com',
  'medium.com',
  'crunchbase.com',
  'zoominfo.com',
  'dnb.com',
  'bloomberg.com',
  'reuters.com',
  'forbes.com',
  'yellowpages.com',
  'kompass.com',
  'europages.com',
  'europages.co.uk',
  'duckduckgo.com',
  'google.com',
  'bing.com',
  'yahoo.com',
  'apple.com',
  'play.google.com',
  'apps.apple.com',
  'github.com',
  'trustpilot.com',
  'clutch.co',
  'goodfirms.co',
  'mapquest.com',
  'foursquare.com',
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
  'careers',
  'career',
  'jobs',
  'job',
  'ik',
  'hr',
  'insankaynaklari',
  'recruitment',
  'recruiting',
  'press',
  'media',
  'investor',
  'investors',
  'legal',
  'compliance',
  'billing',
  'invoice',
  'invoices',
  'muhasebe',
  'accounting',
];

const HIGH_VALUE_LOCAL_REGEX =
  /^(info|iletisim|satis|sales|operasyon|operations|operation|teklif|lojistik|logistics|freight|shipping|dispatch|export|import|hello|contact|kontakt|vertrieb|spedizioni|commercial|business|office|ofis|kurumsal|rfq|quote|quotes|cargo|chartering|enquiry|inquiry|mail|trade|partner|partners|partnership|cooperation|agency|acente|customs|gumruk|supply|booking|bookings|ocean|air|road|sea|forwarding|forwarder|customerservice|cs|support|desk)$/i;

export const activeDiscoveryState = new Map();
const cancelTokens = new Map();
const discoveryWaveCounter = new Map();

export function cancelLeadDiscovery(campaignId) {
  const cid = Number(campaignId);
  const ctrl = cancelTokens.get(cid);
  if (ctrl) {
    ctrl.cancelled = true;
    const state = activeDiscoveryState.get(cid);
    if (state && state.status === 'running') {
      state.stage = 'Tarama durduruluyor; bulunan firmalar kaydediliyor...';
    }
    return true;
  }
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeOverpassRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

function isSkippedWebHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
  if (!host) return true;
  if (SKIPPED_WEB_HOSTS.has(host)) return true;
  for (const blocked of SKIPPED_WEB_HOSTS) {
    if (host.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

export function normalizeBusinessEmail(raw) {
  if (!raw) return null;
  const email = String(raw)
    .trim()
    .toLowerCase()
    .replace(/^mailto:/i, '')
    .split('?')[0]
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  if (email.length < 6 || email.length > 120) return null;
  if (email.includes('..')) return null;
  if (!/^[a-z0-9._%+-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,16}$/.test(email)) {
    return null;
  }

  const [local, domain] = email.split('@');
  if (!local || !domain) return null;
  if (/\.(png|jpg|jpeg|gif|svg|webp|ico|css|js|woff|woff2|pdf|zip|mp4|xml|json|map)$/i.test(email)) {
    return null;
  }
  if (/^[0-9a-f]{24,}$/.test(local)) return null;
  if (/^\d{6,}$/.test(local)) return null;
  if (/^\d{2,}(info|contact|kontakt|sales|satis|iletisim|mail|office|hello|export|import|logistics|lojistik|operasyon|operations)/i.test(local)) {
    return null;
  }
  if (local === 'hasebe' || local.endsWith('muhasebe')) return null;
  if (BLOCKED_EMAIL_DOMAINS.has(domain)) return null;
  for (const blocked of BLOCKED_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return null;
  }
  for (const prefix of BLOCKED_EMAIL_PREFIXES) {
    if (
      local === prefix ||
      local.startsWith(`${prefix}.`) ||
      local.startsWith(`${prefix}_`) ||
      local.startsWith(`${prefix}-`)
    ) {
      return null;
    }
  }
  return email;
}

export function isValidBusinessEmail(raw) {
  return Boolean(normalizeBusinessEmail(raw));
}

function getTtlCache(map, key) {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function setTtlCache(map, key, value, ttlMs, maxSize) {
  if (map.size >= maxSize && !map.has(key)) {
    const now = Date.now();
    for (const [k, v] of map.entries()) {
      if (now > v.expiresAt) map.delete(k);
    }
    if (map.size >= maxSize) map.clear();
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

const mxCache = new Map();

export async function verifyEmailMx(email) {
  const domain = String(email).split('@')[1]?.toLowerCase();
  if (!domain) return false;
  const cached = getTtlCache(mxCache, domain);
  if (cached !== undefined) return cached;
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, reject) => setTimeout(() => reject(new Error('MX timeout')), 3500)),
    ]);
    const ok = Array.isArray(records) && records.length > 0;
    setTtlCache(mxCache, domain, ok, ok ? 6 * 3600_000 : 10 * 60_000, 5000);
    return ok;
  } catch (err) {
    const code = err?.code;
    // Cache definitive NXDOMAIN/ENODATA briefly; never poison cache on transient timeouts
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      setTtlCache(mxCache, domain, false, 10 * 60_000, 5000);
    }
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

  if (HIGH_VALUE_LOCAL_REGEX.test(local)) {
    score += 18;
  }

  if (!/(gmail|hotmail|yahoo|outlook|yandex|icloud|gmx|web\.de|aol|live|qq|163|mail\.ru)\./i.test(domain)) {
    score += 7;
  }

  if (website) score += 3;
  if (phone) score += 2;

  return Math.min(100, score);
}

export function extractContactsFromHtml(html) {
  const emails = new Set();
  let phone = '';
  if (!html) return { emails: [], phone };

  try {
    const $ = cheerio.load(html);

    // 1. mailto:, tel: & Cloudflare data-cfemail links (case-insensitive & multi-recipient safe)
    $('a[href]').each((_, el) => {
      const rawHref = ($(el).attr('href') || '').trim();
      if (/^mailto:/i.test(rawHref)) {
        const addrPart = rawHref.replace(/^mailto:/i, '').split('?')[0];
        let decoded = addrPart;
        try {
          decoded = decodeURIComponent(addrPart);
        } catch {
          // keep raw addrPart if malformed percent encoding
        }
        for (const part of decoded.split(/[,;]+/)) {
          const cleaned = normalizeBusinessEmail(part);
          if (cleaned) emails.add(cleaned);
        }
      } else if (!phone && /^tel:/i.test(rawHref)) {
        const t = rawHref.replace(/^tel:/i, '').split('?')[0].trim();
        if (t.length >= 7 && t.length <= 25) phone = t;
      }
    });

    $('[data-cfemail]').each((_, el) => {
      const hex = String($(el).attr('data-cfemail') || '').trim();
      if (!/^[0-9a-f]{6,256}$/i.test(hex) || hex.length % 2 !== 0) return;
      const key = parseInt(hex.slice(0, 2), 16);
      let decoded = '';
      for (let i = 2; i < hex.length; i += 2) {
        decoded += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
      }
      const cleaned = normalizeBusinessEmail(decoded);
      if (cleaned) emails.add(cleaned);
    });

    // 2. Structured JSON-LD (Schema.org Organization / LocalBusiness / ContactPoint)
    $('script[type="application/ld+json"]').each((_, el) => {
      const rawJson = $(el).html() || '';
      const jsonEmails = rawJson.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g);
      if (jsonEmails) {
        for (const e of jsonEmails) {
          const cleaned = normalizeBusinessEmail(e);
          if (cleaned) emails.add(cleaned);
        }
      }
      if (!phone) {
        const telMatch = /"telephone"\s*:\s*"([^"]{7,25})"/i.exec(rawJson);
        if (telMatch) phone = telMatch[1].trim();
      }
    });

    // 3. Visible text + human obfuscations ("info [at] firma [dot] com")
    // Insert spaces after common tags so adjacent phone numbers ("98") never glue onto emails ("98info@...")
    $('script, style, noscript').remove();
    $('br, p, div, li, td, th, span, a, strong, b').after(' ');
    const text = $.root().text();
    const regex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const cleaned = normalizeBusinessEmail(m[0]);
      if (cleaned) emails.add(cleaned);
    }

    // Explicit bracketed at-obfuscation ("info [at] firma.com", "info (at) firma [dot] com")
    const obfBracketRegex =
      /([a-zA-Z0-9._%+-]+)\s*(?:\[at\]|\(at\)|\{at\})\s*([a-zA-Z0-9.-]+)\s*(?:\[dot\]|\(dot\)|\{dot\}|\sdot\s|\.)\s*([a-zA-Z]{2,10})/gi;
    while ((m = obfBracketRegex.exec(text)) !== null) {
      const assembled = `${m[1]}@${m[2]}.${m[3]}`.toLowerCase();
      const cleaned = normalizeBusinessEmail(assembled);
      if (cleaned) emails.add(cleaned);
    }

    // Plain-word "at" ONLY when paired with explicit obfuscated dot (never plain '.', which matches prose like "Visit us at domain.com")
    const obfWordRegex =
      /([a-zA-Z0-9._%+-]+)\s+at\s+([a-zA-Z0-9.-]+)\s*(?:\[dot\]|\(dot\)|\{dot\}|\sdot\s)\s*([a-zA-Z]{2,10})/gi;
    while ((m = obfWordRegex.exec(text)) !== null) {
      const assembled = `${m[1]}@${m[2]}.${m[3]}`.toLowerCase();
      const cleaned = normalizeBusinessEmail(assembled);
      if (cleaned) emails.add(cleaned);
    }
  } catch {
    // fallback below
  }

  // 4. Raw HTML attribute fallback
  const rawRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;
  let m;
  while ((m = rawRegex.exec(html)) !== null) {
    const cleaned = normalizeBusinessEmail(m[0]);
    if (cleaned) emails.add(cleaned);
  }

  return { emails: Array.from(emails), phone };
}

const safeHostCache = new Map();

async function isSafePublicUrlCached(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const key = `${u.protocol}//${u.hostname.toLowerCase()}`;
    const cached = getTtlCache(safeHostCache, key);
    if (cached !== undefined) return cached;
    const ok = await isSafePublicUrl(url);
    // Short 60s TTL on positive results prevents long-lived DNS-rebinding SSRF;
    // never permanently cache negative results on transient DNS timeouts.
    if (ok) {
      setTtlCache(safeHostCache, key, true, 60_000, 4000);
    }
    return ok;
  } catch {
    return false;
  }
}

async function readResponseTextCapped(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    return t.slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let totalBytes = 0;
  let result = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      result += decoder.decode(value, { stream: true });
      if (totalBytes >= maxBytes) {
        reader.cancel().catch(() => {});
        break;
      }
    }
    result += decoder.decode();
    return result.slice(0, maxBytes);
  } finally {
    reader.releaseLock();
  }
}

// SSRF-safe (validates EVERY redirect hop) + streaming byte-capped body read (zero OOM / zero hung sockets!)
async function fetchTextWithTimeout(url, timeoutMs = 5500, maxBytes = 450_000, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await safeFetch(url, {
      signal: controller.signal,
      maxRedirects: 4,
      validateUrl: isSafePublicUrlCached,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,tr;q=0.8,de;q=0.7,fr;q=0.6,es;q=0.5',
        ...headers,
      },
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || (!contentType.includes('text/html') && !contentType.includes('text/plain') && !contentType.includes('xhtml'))) {
      res.body?.cancel?.().catch(() => {});
      return { ok: res.ok, status: res.status, contentType, text: '' };
    }
    const text = await readResponseTextCapped(res, maxBytes);
    return { ok: res.ok, status: res.status, contentType, text };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 11000, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await safeFetch(url, {
      signal: controller.signal,
      maxRedirects: 3,
      validateUrl: isSafePublicUrlCached,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...headers,
      },
    });
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {});
      return { ok: false, status: res.status, data: null };
    }
    const raw = await readResponseTextCapped(res, 2_500_000);
    const data = JSON.parse(raw);
    return { ok: true, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function extractContactFromWebsite(websiteUrl, lang = 'en', maxEmails = 3) {
  const normalized = normalizeWebsite(websiteUrl);
  if (!normalized) return { email: null, emails: [], phone: '' };

  let origin;
  let hostname;
  try {
    const u = new URL(normalized);
    origin = u.origin;
    hostname = u.hostname;
  } catch {
    return { email: null, emails: [], phone: '' };
  }

  const allEmails = new Set();
  const contactLinks = new Set();
  let foundPhone = '';

  // 1. Scan homepage
  try {
    const res = await fetchTextWithTimeout(normalized, 5500, 450_000);
    if (
      res.ok &&
      (res.contentType.includes('text/html') ||
        res.contentType.includes('text/plain') ||
        res.contentType.includes('xhtml'))
    ) {
      const html = res.text;
      const extracted = extractContactsFromHtml(html);
      for (const e of extracted.emails) allEmails.add(e);
      if (extracted.phone) foundPhone = extracted.phone;

      if (allEmails.size < maxEmails) {
        const normalizedCanonical = (() => {
          try {
            const u = new URL(normalized);
            u.hash = '';
            return u.origin + (u.pathname === '/' ? '' : u.pathname) + u.search;
          } catch {
            return normalized;
          }
        })();
        try {
          const $ = cheerio.load(html);
          $('a[href]').each((_, el) => {
            const href = $(el).attr('href') || '';
            const label = $(el).text().toLowerCase();
            if (
              /iletisim|iletişim|contact|kontakt|impressum|contatti|contacto|contato|bize-ulasin|mentions-legales|aviso-legal|hakkimizda|about|over-ons|chi-siamo|o-nas|export|sales|logistics|kontakty|subeler|offices|locations|freight|quote|teklif/i.test(
                `${href} ${label}`
              )
            ) {
              try {
                const resolved = new URL(href, normalized);
                resolved.hash = '';
                const canonical =
                  resolved.origin +
                  (resolved.pathname === '/' ? '' : resolved.pathname) +
                  resolved.search;
                if (
                  resolved.hostname === hostname &&
                  (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
                  canonical !== normalizedCanonical &&
                  !/\.(pdf|jpg|png|zip|doc|docx|xls|xlsx)$/i.test(resolved.pathname)
                ) {
                  contactLinks.add(canonical);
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
  } catch {
    // site unreachable or timed out
  }

  // 2. Deep check up to 3 multilingual contact/imprint/office pages
  const targetDepth = allEmails.size === 0 ? 3 : maxEmails > 1 ? 1 : 0;
  if (targetDepth > 0 && allEmails.size < maxEmails) {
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
      ar: [`${origin}/contact`, `${origin}/contact-us`, `${origin}/en/contact`],
      ja: [`${origin}/contact`, `${origin}/en/contact`, `${origin}/company`],
      ko: [`${origin}/contact`, `${origin}/en/contact`, `${origin}/company`],
      zh: [`${origin}/contact`, `${origin}/en/contact`, `${origin}/about`],
      en: [`${origin}/contact`, `${origin}/contact-us`, `${origin}/about`],
    };

    const prioritized = [
      ...Array.from(contactLinks).slice(0, 2),
      ...(langFallbacks[lang] || langFallbacks.en),
    ];
    const uniquePaths = Array.from(new Set(prioritized)).slice(0, targetDepth);

    for (const contactUrl of uniquePaths) {
      if (allEmails.size >= maxEmails) break;
      try {
        const res = await fetchTextWithTimeout(contactUrl, 4500, 320_000);
        if (
          res.ok &&
          (res.contentType.includes('text/html') ||
            res.contentType.includes('text/plain') ||
            res.contentType.includes('xhtml'))
        ) {
          const extracted = extractContactsFromHtml(res.text);
          for (const e of extracted.emails) allEmails.add(e);
          if (!foundPhone && extracted.phone) foundPhone = extracted.phone;
        }
      } catch {
        // skip
      }
    }
  }

  if (allEmails.size === 0) return { email: null, emails: [], phone: foundPhone };

  const cleanHost = hostname.replace(/^www\./i, '').toLowerCase();
  const sorted = Array.from(allEmails).sort(
    (a, b) =>
      computeLeadScore({ email: b, siteHostname: hostname }) -
      computeLeadScore({ email: a, siteHostname: hostname })
  );

  // When keeping multiple emails from one company, prioritize matching-domain or high-value departmental addresses
  const selected = [];
  for (const addr of sorted) {
    if (selected.length >= maxEmails) break;
    if (selected.length === 0) {
      selected.push(addr);
      continue;
    }
    const [local = '', domain = ''] = addr.split('@');
    const sameDomain =
      cleanHost &&
      (domain === cleanHost || cleanHost.endsWith(`.${domain}`) || domain.endsWith(`.${cleanHost}`));
    if (sameDomain || HIGH_VALUE_LOCAL_REGEX.test(local)) {
      selected.push(addr);
    }
  }

  return { email: selected[0] || null, emails: selected, phone: foundPhone };
}

// --- ENGINE 1: Wikidata Global Corporate Registry (Dual Fast Indexed SPARQL Queries — <1.5s/country!) ---
async function executeWikidataSparql(sparql, countryCode, lang) {
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;
  try {
    const res = await fetchJsonWithTimeout(url, 10000, {
      Accept: 'application/sparql-results+json',
    });
    if (!res.ok || !res.data) return [];
    const bindings = res.data?.results?.bindings || [];

    return bindings
      .map((b) => {
        const name = b.itemLabel?.value || '';
        const website = normalizeWebsite(b.website?.value || '');
        const city = b.hqLabel?.value || '';
        if (!name || !website || /^Q\d+$/.test(name)) {
          return null;
        }
        return {
          company_name: name.trim(),
          website,
          directEmail: '',
          phone: '',
          city: /^Q\d+$/.test(city) ? '' : city.trim(),
          country: countryCode,
          lang,
          source: 'wikidata',
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function queryWikidataCompanies({ countryCode, matchedProfiles, keywordsList, offset = 0 }) {
  const countryMeta = COUNTRY_BY_CODE.get(countryCode);
  if (!countryMeta?.wikidataQid) return [];

  const industryQids = Array.from(
    new Set(matchedProfiles.flatMap((p) => p.wikidataIndustries || []))
  ).slice(0, 10);
  const classQids = Array.from(
    new Set(matchedProfiles.flatMap((p) => p.wikidataClasses || []))
  ).slice(0, 6);

  const queries = [];

  if (industryQids.length > 0) {
    const indValues = industryQids.map((q) => `wd:${q}`).join(' ');
    queries.push(`
SELECT DISTINCT ?itemLabel ?website ?hqLabel WHERE {
  VALUES ?ind { ${indValues} }
  ?item wdt:P17 wd:${countryMeta.wikidataQid} ;
        wdt:P452 ?ind ;
        wdt:P856 ?website .
  OPTIONAL { ?item wdt:P159 ?hq . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,tr,de,fr,es,it,nl,pl,pt,ru". }
} LIMIT 90 OFFSET ${offset}`);
  }

  if (classQids.length > 0) {
    const clsValues = classQids.map((q) => `wd:${q}`).join(' ');
    queries.push(`
SELECT DISTINCT ?itemLabel ?website ?hqLabel WHERE {
  VALUES ?cls { ${clsValues} }
  ?item wdt:P17 wd:${countryMeta.wikidataQid} ;
        wdt:P31 ?cls ;
        wdt:P856 ?website .
  OPTIONAL { ?item wdt:P159 ?hq . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,tr,de,fr,es,it,nl,pl,pt,ru". }
} LIMIT 90 OFFSET ${offset}`);
  }

  if (queries.length === 0) {
    const rawKw = String(keywordsList[0] || '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/"/g, '')
      .trim();
    if (rawKw.length < 3) return [];
    const sparqlRegexKw = escapeOverpassRegex(rawKw).replace(/\\/g, '\\\\');
    queries.push(`
SELECT DISTINCT ?itemLabel ?website ?hqLabel WHERE {
  ?item wdt:P17 wd:${countryMeta.wikidataQid} ;
        wdt:P31/wdt:P279* wd:Q4830453 ;
        wdt:P856 ?website ;
        rdfs:label ?lbl .
  FILTER(REGEX(?lbl, "${sparqlRegexKw}", "i"))
  OPTIONAL { ?item wdt:P159 ?hq . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,tr,de,fr,es". }
} LIMIT 50 OFFSET ${offset}`);
  }

  const results = await Promise.all(
    queries.map((q) => executeWikidataSparql(q, countryCode, countryMeta.lang))
  );
  return results.flat();
}

// --- ENGINE 2: OpenStreetMap Overpass (BBOX Tag-Indexed Queries — Never stalls on nested areas!) ---
const cityBboxCache = new Map();

async function getCityBbox(city, countryCode) {
  const key = `${countryCode}:${city}`.toLowerCase();
  const cached = getTtlCache(cityBboxCache, key);
  if (cached !== undefined) return cached;
  try {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
      city
    )}&countrycodes=${encodeURIComponent(countryCode.toLowerCase())}&format=jsonv2&limit=1`;
    const res = await fetchJsonWithTimeout(url, 6000);
    if (res.ok && Array.isArray(res.data)) {
      const bb = res.data[0]?.boundingbox;
      if (Array.isArray(bb) && bb.length === 4) {
        // Nominatim returns [south, north, west, east]; Overpass expects (south,west,north,east)
        const bbox = `${bb[0]},${bb[2]},${bb[1]},${bb[3]}`;
        setTtlCache(cityBboxCache, key, bbox, 24 * 3600_000, 500);
        return bbox;
      }
      // Genuine empty result from Nominatim (200 OK): short 15m TTL, never permanent
      setTtlCache(cityBboxCache, key, null, 15 * 60_000, 500);
      return null;
    }
  } catch {
    // Transient network / 429 / timeout: do NOT poison cityBboxCache
  }
  return null;
}

async function postOverpass(query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: `data=${encodeURIComponent(query)}`,
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.elements) ? data.elements : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function extractOsmEmails(raw) {
  if (!raw) return [];
  return Array.from(
    new Set(
      String(raw)
        .split(/[;,\s]+/)
        .map((part) => normalizeBusinessEmail(part))
        .filter(Boolean)
    )
  );
}

function mapOverpassElements(elements, fallbackCity, countryCode, lang) {
  return elements
    .map((el) => {
      const tags = el.tags || {};
      const name = tags.name || tags['name:en'] || tags['name:tr'] || tags.operator || '';
      const website = normalizeWebsite(tags.website || tags['contact:website'] || tags.url || '');
      const directEmails = extractOsmEmails(tags.email || tags['contact:email'] || '');
      const phone = tags.phone || tags['contact:phone'] || '';
      if (!name || (!website && directEmails.length === 0)) return null;
      return {
        company_name: name.trim(),
        website,
        directEmail: directEmails[0] || '',
        directEmails,
        phone: phone.trim(),
        city: tags['addr:city'] || fallbackCity || '',
        country: countryCode,
        lang,
        source: 'osm_overpass',
      };
    })
    .filter(Boolean);
}

async function queryOverpass({ countryCode, city, matchedProfiles }) {
  const countryMeta = COUNTRY_BY_CODE.get(countryCode) || {
    code: countryCode,
    name: countryCode,
    lang: 'en',
  };
  const tagFilters = Array.from(new Set(matchedProfiles.flatMap((p) => p.osmFilters || [])));
  if (tagFilters.length === 0) return [];

  const safeCity = String(city || '').trim().replace(/"/g, '');
  let query = '';

  if (safeCity) {
    const bbox = await getCityBbox(safeCity, countryCode);
    if (!bbox) return [];
    const clauses = tagFilters.slice(0, 5).map((tf) => `nwr${tf}(${bbox});`);
    query = `[out:json][timeout:14];(\n  ${clauses.join('\n  ')}\n);\nout tags 120;`;
  } else {
    const clauses = tagFilters.slice(0, 4).map((tf) => `nwr${tf}(area.searchArea);`);
    query = `[out:json][timeout:14];\narea["ISO3166-1"="${countryCode}"][admin_level=2]->.searchArea;\n(\n  ${clauses.join('\n  ')}\n);\nout tags 120;`;
  }

  const elements = await postOverpass(query);
  return mapOverpassElements(elements, safeCity, countryCode, countryMeta.lang);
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
  )}&countrycodes=${encodeURIComponent(countryCode.toLowerCase())}&format=jsonv2&extratags=1&addressdetails=1&limit=40`;

  try {
    const res = await fetchJsonWithTimeout(url, 10000, { Accept: 'application/json' });
    if (!res.ok || !Array.isArray(res.data)) return [];
    const rows = res.data;

    return rows
      .map((item) => {
        const extra = item.extratags || {};
        const name = item.name || (item.display_name || '').split(',')[0] || '';
        const website = normalizeWebsite(extra.website || extra['contact:website'] || extra.url || '');
        const directEmails = extractOsmEmails(extra.email || extra['contact:email'] || '');
        const phone = extra.phone || extra['contact:phone'] || '';
        const foundCity =
          item.address?.city ||
          item.address?.town ||
          item.address?.province ||
          item.address?.state ||
          city ||
          '';
        if (!name || (!website && directEmails.length === 0)) return null;
        return {
          company_name: name.trim(),
          website,
          directEmail: directEmails[0] || '',
          directEmails,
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

// --- ENGINE 4: Public Open-Web B2B Search (DuckDuckGo HTML — strictly polite, zero challenge bypass) ---
async function queryPublicWebSearch({ keyword, locationHint, countryCode, lang }) {
  const query = `${keyword} ${locationHint} contact email`.trim();
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

  try {
    const res = await fetchTextWithTimeout(url, 8000, 350_000, {
      Accept: 'text/html',
    });
    // Strictly respect rate limits or non-200 responses — never bypass challenges
    if (res.status !== 200 || !res.ok) {
      return { items: [], blocked: true };
    }
    const html = res.text;
    if (/anomaly\.js|captcha|verify you are human|bot check|challenge-form/i.test(html)) {
      return { items: [], blocked: true };
    }

    const $ = cheerio.load(html);
    const items = [];
    const seenOrigins = new Set();

    $('a.result__a').each((_, el) => {
      if (items.length >= 18) return;
      const rawHref = $(el).attr('href') || '';
      const title = $(el).text().trim();
      let targetUrl = rawHref;
      try {
        if (rawHref.includes('uddg=')) {
          const u = new URL(rawHref, 'https://html.duckduckgo.com');
          const decoded = u.searchParams.get('uddg');
          if (decoded) targetUrl = decoded;
        }
        const parsed = new URL(targetUrl);
        if (!parsed.protocol.startsWith('http')) return;
        if (isSkippedWebHost(parsed.hostname)) return;
        if (seenOrigins.has(parsed.origin)) return;
        seenOrigins.add(parsed.origin);

        const companyName =
          title
            .split(/\s[-|–—·:]\s/)[0]
            ?.trim()
            .slice(0, 80) || parsed.hostname.replace(/^www\./, '');

        items.push({
          company_name: companyName,
          website: parsed.origin,
          directEmail: '',
          phone: '',
          city: locationHint || '',
          country: countryCode,
          lang: lang || 'en',
          source: 'open_web',
        });
      } catch {
        // ignore malformed href
      }
    });

    return { items, blocked: false };
  } catch {
    return { items: [], blocked: false };
  }
}

export function normalizeCountryCodes(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',').map((s) => s.trim())
      : ['TR'];

  const valid = rawList
    .map((s) => (typeof s === 'string' ? s.trim().toUpperCase() : ''))
    .filter((code) => COUNTRY_BY_CODE.has(code));

  return Array.from(new Set(valid.length > 0 ? valid : ['TR']));
}

// Round-robin interleave candidates across countries & prioritize direct emails + varied sources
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

function rotateArray(arr, offset) {
  if (!arr.length) return [];
  const shift = ((offset % arr.length) + arr.length) % arr.length;
  return [...arr.slice(shift), ...arr.slice(0, shift)];
}

export function createInitialDiscoveryState({ campaignId, countryCodes, stage }) {
  const now = new Date().toISOString();
  const codes = Array.isArray(countryCodes) && countryCodes.length > 0 ? countryCodes : ['TR'];
  return {
    runId: 0,
    campaignId: Number(campaignId),
    status: 'running',
    stage: stage || `${codes.length} ülke için 4 motorlu küresel tarama başlatılıyor...`,
    candidatesFound: 0,
    sitesScanned: 0,
    leadsAdded: 0,
    duplicatesSkipped: 0,
    invalidSkipped: 0,
    countriesTotal: codes.length,
    countriesScanned: 0,
    sources: { wikidata: 0, overpass: 0, nominatim: 0, web: 0 },
    recentLogs: [
      {
        time: new Date().toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul' }),
        message: `${codes.length} ülke için küresel keşif kuyruğa alındı...`,
      },
    ],
    startedAt: now,
    finishedAt: null,
  };
}

/**
 * Synchronously registers a complete DiscoveryProgress object in activeDiscoveryState
 * BEFORE any async database/network call begins, eliminating race conditions on Turso + Render.
 */
export function startLeadDiscoveryJob({
  campaign,
  keywords,
  cities,
  countries,
  maxLeads = 60,
  multiEmailPerCompany = true,
}) {
  const cid = Number(campaign.id);
  const keywordList = String(keywords !== undefined ? keywords : campaign.keywords || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const cityList = String(cities !== undefined ? cities : campaign.cities || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const countryCodes = normalizeCountryCodes(countries || campaign.countries || 'TR');
  const clampedMax = Math.min(500, Math.max(5, Number(maxLeads) || 60));

  const countryLabels =
    countryCodes.length <= 5
      ? countryCodes.map((c) => COUNTRY_BY_CODE.get(c)?.name || c).join(', ')
      : `${countryCodes
          .slice(0, 4)
          .map((c) => COUNTRY_BY_CODE.get(c)?.name || c)
          .join(', ')} +${countryCodes.length - 4} ülke`;

  const progress = createInitialDiscoveryState({
    campaignId: cid,
    countryCodes,
    stage: `${countryLabels} için 4 motorlu küresel keşif başlatıldı...`,
  });

  // Register synchronously!
  activeDiscoveryState.set(cid, progress);
  const ctrl = { cancelled: false };
  cancelTokens.set(cid, ctrl);

  const promise = executeDiscovery({
    campaign,
    keywordList,
    cityList,
    countryCodes,
    countryLabels,
    maxLeads: clampedMax,
    multiEmailPerCompany: multiEmailPerCompany !== false,
    progress,
    ctrl,
  });

  return { progress, promise };
}

async function executeDiscovery({
  campaign,
  keywordList,
  cityList,
  countryCodes,
  countryLabels,
  maxLeads,
  multiEmailPerCompany,
  progress,
  ctrl,
}) {
  const campaignId = Number(campaign.id);
  const startedAt = progress.startedAt;
  const maxDurationMs = 7 * 60 * 1000; // 7-minute watchdog
  const deadline = Date.now() + maxDurationMs;

  const isStopped = () => ctrl.cancelled || Date.now() > deadline;

  const pushLog = (msg) => {
    progress.recentLogs = [
      {
        time: new Date().toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul' }),
        message: msg,
      },
      ...(Array.isArray(progress.recentLogs) ? progress.recentLogs : []),
    ].slice(0, 80);
  };

  let runId = 0;

  try {
    const runInsert = await dbRun(
      `INSERT INTO discovery_runs (campaign_id, keywords, cities, countries, status, started_at, log_summary)
       VALUES (?, ?, ?, ?, 'running', ?, ?)`,
      campaignId,
      keywordList.join(', '),
      cityList.join(', ') || 'Tüm Ülke',
      countryCodes.join(','),
      startedAt,
      `4 motorlu küresel tarama başlatıldı (${countryLabels})...`
    );
    runId = Number(runInsert.lastInsertRowid) || 0;
    progress.runId = runId;

    // Pre-load known emails & suppression list in 2 fast queries so duplicates are skipped without extra Turso round-trips
    const [existingLeadRows, suppressedRows] = await Promise.all([
      dbAll('SELECT LOWER(email) AS email FROM leads WHERE campaign_id = ?', campaignId),
      dbAll('SELECT LOWER(email) AS email FROM suppression_list'),
    ]);
    const knownEmails = new Set([
      ...existingLeadRows.map((r) => String(r.email || '').toLowerCase()),
      ...suppressedRows.map((r) => String(r.email || '').toLowerCase()),
    ]);

    // Wave rotation so repeated scans across many countries discover fresh hubs & countries
    const wave = discoveryWaveCounter.get(campaignId) || 0;
    discoveryWaveCounter.set(campaignId, wave + 1);

    const candidateMap = new Map();
    const matchedProfiles = INDUSTRY_PROFILES.filter((p) =>
      p.match.test(`${keywordList.join(' ')} ${campaign.sector || ''}`)
    );

    const addCandidate = (item, sourceBucket) => {
      const key = (item.website || item.directEmail || `${item.country}:${item.company_name}`).toLowerCase();
      if (!candidateMap.has(key)) {
        candidateMap.set(key, item);
        if (sourceBucket && progress.sources && sourceBucket in progress.sources) {
          progress.sources[sourceBucket] += 1;
        }
        return true;
      }
      return false;
    };

    // Prioritize rotated slice up to 35 countries per wave so even "All ~200 Countries" works smoothly & fast
    const maxCountriesPerWave = Math.min(countryCodes.length, 35);
    const rotatedCountries =
      countryCodes.length > maxCountriesPerWave
        ? rotateArray(countryCodes, wave * 15).slice(0, maxCountriesPerWave)
        : rotateArray(countryCodes, wave > 0 ? wave : 0);

    const touchedCountries = new Set();
    const markCountryTouched = (code) => {
      touchedCountries.add(code);
      progress.countriesScanned = touchedCountries.size;
    };

    // Per-engine candidate budgets so ALL 4 engines always contribute (no Wikidata monopoly!)
    const targetCandidatePool = Math.max(120, maxLeads * 4);
    const wikidataBudget = Math.max(50, Math.round(targetCandidatePool * 0.4));
    const overpassBudget = Math.max(60, Math.round(targetCandidatePool * 0.4));
    const nominatimBudget = Math.max(30, Math.round(targetCandidatePool * 0.25));
    const webBudget = Math.max(35, Math.round(targetCandidatePool * 0.25));

    // =========================================================================
    // RUN ALL 4 ENGINES IN PARALLEL (Wikidata + Overpass + Nominatim + Open Web)
    // =========================================================================
    progress.stage = `4 motor aynı anda çalışıyor: ${countryLabels} taranıyor...`;
    const primaryProfile = matchedProfiles[0];

    const runWikidataStage = async () => {
      let wdCollected = 0;
      const wdOffset = (wave % 3) * 50;
      for (const code of rotatedCountries.slice(0, 18)) {
        if (isStopped() || wdCollected >= wikidataBudget) break;
        const cName = COUNTRY_BY_CODE.get(code)?.name || code;
        markCountryTouched(code);
        const wdItems = await queryWikidataCompanies({
          countryCode: code,
          matchedProfiles,
          keywordsList: keywordList,
          offset: wdOffset,
        });
        let added = 0;
        for (const item of wdItems) {
          if (addCandidate(item, 'wikidata')) {
            added++;
            wdCollected++;
          }
        }
        progress.candidatesFound = candidateMap.size;
        if (added > 0) {
          pushLog(`[Wikidata] ${cName}: +${added} kurumsal firma ve web sitesi bulundu.`);
        }
        await sleep(200);
      }
    };

    const runOverpassStage = async () => {
      const overpassTargets = [];
      if (rotatedCountries.length === 1 && cityList.length > 0) {
        for (const city of cityList.slice(0, 8)) {
          overpassTargets.push({ countryCode: rotatedCountries[0], city });
        }
      } else {
        for (const code of rotatedCountries) {
          const meta = COUNTRY_BY_CODE.get(code);
          const hubs = meta?.hubs || [];
          if (hubs.length > 0) {
            const rotatedHubs = rotateArray(hubs, wave);
            const hubLimit =
              rotatedCountries.length === 1 ? 4 : rotatedCountries.length <= 4 ? 2 : 1;
            for (const hub of rotatedHubs.slice(0, hubLimit)) {
              overpassTargets.push({ countryCode: code, city: hub });
            }
          } else {
            overpassTargets.push({ countryCode: code, city: '' });
          }
        }
      }

      let osmCollected = 0;
      for (const target of overpassTargets.slice(0, 4)) {
        if (isStopped() || osmCollected >= overpassBudget) break;
        const cName = COUNTRY_BY_CODE.get(target.countryCode)?.name || target.countryCode;
        const scope = target.city ? `${target.city} (${cName})` : `${cName} geneli`;
        markCountryTouched(target.countryCode);

        const items = await queryOverpass({
          countryCode: target.countryCode,
          city: target.city,
          matchedProfiles,
        });
        let added = 0;
        for (const item of items) {
          if (addCandidate(item, 'overpass')) {
            added++;
            osmCollected++;
          }
        }
        progress.candidatesFound = candidateMap.size;
        if (added > 0) {
          pushLog(`[OpenStreetMap] ${scope}: +${added} işletme bulundu.`);
        }
        await sleep(300);
      }
    };

    const runNominatimStage = async () => {
      let nomCollected = 0;
      const nomCountryLimit = Math.min(rotatedCountries.length, 10);
      for (const code of rotatedCountries.slice(0, nomCountryLimit)) {
        if (isStopped() || nomCollected >= nominatimBudget) break;
        const cMeta = COUNTRY_BY_CODE.get(code) || { name: code, lang: 'en', hubs: [] };
        const localizedTerms =
          primaryProfile?.nominatimByLang?.[cMeta.lang] ||
          primaryProfile?.nominatimByLang?.en ||
          keywordList.slice(0, 2);

        const rotatedTerms = rotateArray(localizedTerms, wave);
        const hubs = rotateArray(cMeta.hubs || [], wave);
        const searchPairs = [];

        if (rotatedCountries.length === 1 && cityList.length > 0) {
          for (const city of cityList.slice(0, 3)) {
            searchPairs.push({ term: rotatedTerms[0] || keywordList[0], city });
          }
          if (rotatedTerms[1]) {
            searchPairs.push({ term: rotatedTerms[1], city: cityList[0] });
          }
        } else {
          // Broad country query + top commercial hub query for maximum SME coverage!
          searchPairs.push({ term: rotatedTerms[0] || keywordList[0], city: '' });
          if (rotatedCountries.length <= 5 && hubs[0]) {
            searchPairs.push({ term: rotatedTerms[1] || rotatedTerms[0] || keywordList[0], city: hubs[0] });
          }
        }

        for (const pair of searchPairs) {
          if (isStopped() || nomCollected >= nominatimBudget) break;
          markCountryTouched(code);
          const nomItems = await queryNominatimGlobal({
            keyword: pair.term,
            city: pair.city,
            countryCode: code,
          });
          let added = 0;
          for (const item of nomItems) {
            if (addCandidate(item, 'nominatim')) {
              added++;
              nomCollected++;
            }
          }
          progress.candidatesFound = candidateMap.size;
          if (added > 0) {
            const label = pair.city ? `${cMeta.name} / ${pair.city}` : cMeta.name;
            pushLog(`[Nominatim] ${label} ("${pair.term}"): +${added} işletme bulundu.`);
          }
          await sleep(1050);
        }
      }
    };

    const runWebStage = async () => {
      let webCollected = 0;
      let openWebAvailable = true;
      for (const code of rotatedCountries.slice(0, 8)) {
        if (isStopped() || !openWebAvailable || webCollected >= webBudget) break;
        const cMeta = COUNTRY_BY_CODE.get(code) || { name: code, lang: 'en', hubs: [] };
        const localizedTerms =
          primaryProfile?.nominatimByLang?.[cMeta.lang] ||
          primaryProfile?.nominatimByLang?.en ||
          keywordList;
        const term = rotateArray(localizedTerms, wave)[0] || keywordList[0] || 'logistics';
        const locHint =
          (rotatedCountries.length === 1 && cityList[0]) ||
          (cMeta.hubs?.length ? rotateArray(cMeta.hubs, wave)[0] : cMeta.name);

        markCountryTouched(code);
        const webRes = await queryPublicWebSearch({
          keyword: term,
          locationHint: locHint,
          countryCode: code,
          lang: cMeta.lang,
        });

        if (webRes.blocked) {
          openWebAvailable = false;
          pushLog('[Web Keşfi] Harici web araması hız sınırında; Wikidata, OSM ve Nominatim ile devam ediliyor.');
          break;
        }

        let added = 0;
        for (const item of webRes.items) {
          if (addCandidate(item, 'web')) {
            added++;
            webCollected++;
          }
        }
        progress.candidatesFound = candidateMap.size;
        if (added > 0) {
          pushLog(`[Web Keşfi] ${cMeta.name} (${locHint}): +${added} yeni firma sitesi bulundu.`);
        }
        await sleep(650);
      }
    };

    await Promise.all([
      runWikidataStage(),
      runOverpassStage(),
      runNominatimStage(),
      runWebStage(),
    ]);

    // =========================================================================
    // STAGE 5: Balanced Multi-Country Website Deep Crawling + MX Verification
    // =========================================================================
    const candidates = balanceCandidatesByCountry(Array.from(candidateMap.values()));

    if (!isStopped()) {
      progress.stage = `${candidates.length} firmanın web sitelerinden çok dilli iletişim & MX doğrulaması yapılıyor...`;
      pushLog(
        `Web tarama & MX doğrulama başladı (${candidates.length} aday · hedef: ${maxLeads} doğrulanmış e-posta).`
      );
    }

    const CONCURRENCY = 10;
    const emailsPerCompany = multiEmailPerCompany ? 3 : 1;
    let index = 0;
    let reservedLeads = 0;

    async function worker() {
      while (!isStopped() && index < candidates.length && reservedLeads < maxLeads) {
        const current = candidates[index++];
        if (!current) break;

        try {
          let foundEmails = Array.isArray(current.directEmails) && current.directEmails.length > 0
            ? [...current.directEmails]
            : current.directEmail
            ? [current.directEmail]
            : [];
          let phone = current.phone || '';
          let source = current.source;

          // If we don't have an email yet — OR multi-email mode is on and we have a website — crawl website
          if (current.website && (foundEmails.length === 0 || (multiEmailPerCompany && foundEmails.length < 2))) {
            progress.sitesScanned++;
            const extracted = await extractContactFromWebsite(
              current.website,
              current.lang || 'en',
              emailsPerCompany
            );
            for (const e of extracted.emails) {
              if (!foundEmails.includes(e)) foundEmails.push(e);
            }
            if (!phone && extracted.phone) phone = extracted.phone;
            if (extracted.emails.length > 0 && !current.directEmail) {
              source =
                current.source === 'wikidata'
                  ? 'wikidata+web'
                  : current.source === 'open_web'
                  ? 'open_web'
                  : 'web_crawl';
            }
          }

          foundEmails = Array.from(
            new Set(foundEmails.map((e) => normalizeBusinessEmail(e)).filter(Boolean))
          ).slice(0, emailsPerCompany);

          if (foundEmails.length === 0) {
            progress.invalidSkipped++;
            continue;
          }

          let hostname = '';
          try {
            if (current.website) hostname = new URL(current.website).hostname;
          } catch {
            // ignore
          }

          for (const normalizedEmail of foundEmails) {
            if (isStopped() || reservedLeads >= maxLeads) break;

            if (knownEmails.has(normalizedEmail)) {
              progress.duplicatesSkipped++;
              continue;
            }

            // Optimistically reserve lead slot + email before async MX/DB calls so concurrent workers never exceed maxLeads
            knownEmails.add(normalizedEmail);
            reservedLeads++;

            let inserted = false;
            try {
              const mxOk = await verifyEmailMx(normalizedEmail);
              if (!mxOk) {
                progress.invalidSkipped++;
                continue;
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
                inserted = true;
                progress.leadsAdded++;
                pushLog(`✓ [${current.country}] ${current.company_name} → ${normalizedEmail} (Skor: ${score})`);
              } else {
                progress.duplicatesSkipped++;
              }
            } finally {
              if (!inserted) {
                reservedLeads = Math.max(progress.leadsAdded, reservedLeads - 1);
              }
            }
          }
        } catch {
          // Never let a single malformed site or network glitch kill a worker
          progress.invalidSkipped++;
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

    const finishedAt = new Date().toISOString();
    const finalStatus = ctrl.cancelled ? 'cancelled' : 'completed';
    const summary = ctrl.cancelled
      ? `Tarama durduruldu: ${progress.leadsAdded} doğrulanmış yeni e-posta kaydedildi (${progress.sitesScanned} site tarandı).`
      : Date.now() > deadline
      ? `Süre sınırında güvenle tamamlandı: ${progress.leadsAdded} doğrulanmış e-posta eklendi (${progress.sitesScanned} site tarandı).`
      : `${countryLabels}: ${candidates.length} aday incelendi, ${progress.sitesScanned} site tarandı, ${progress.leadsAdded} doğrulanmış kurumsal e-posta eklendi (${progress.duplicatesSkipped} mükerrer atlandı).`;

    progress.status = finalStatus;
    progress.stage = summary;
    progress.finishedAt = finishedAt;
    pushLog(summary);

    if (runId > 0) {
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
      ).catch(() => {});
    }

    await dbRun(
      `UPDATE campaigns SET last_discovery_at = ?, countries = ?, updated_at = ? WHERE id = ?`,
      finishedAt,
      countryCodes.join(','),
      finishedAt,
      campaignId
    ).catch(() => {});

    return progress;
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const message = err instanceof Error ? err.message : String(err);
    progress.status = 'failed';
    progress.stage = `Hata: ${message}`;
    progress.finishedAt = finishedAt;
    pushLog(`Hata: ${message}`);

    if (runId > 0) {
      await dbRun(
        `UPDATE discovery_runs SET status = 'failed', log_summary = ?, finished_at = ? WHERE id = ?`,
        message,
        finishedAt,
        runId
      ).catch(() => {});
    }
    await dbRun(
      `UPDATE campaigns SET last_discovery_at = ?, updated_at = ? WHERE id = ?`,
      finishedAt,
      finishedAt,
      campaignId
    ).catch(() => {});
    return progress;
  } finally {
    if (cancelTokens.get(campaignId) === ctrl) {
      cancelTokens.delete(campaignId);
    }
  }
}

// Backwards-compatible wrapper used by scheduler.mjs auto-discovery
export async function runLeadDiscovery({
  campaignId,
  keywords,
  cities,
  countries,
  maxLeads = 40,
  multiEmailPerCompany = true,
}) {
  const cid = Number(campaignId);
  const existing = activeDiscoveryState.get(cid);
  if (existing && existing.status === 'running') {
    return existing;
  }

  const campaign = await dbGet('SELECT * FROM campaigns WHERE id = ?', cid);
  if (!campaign) {
    throw new Error('Kampanya bulunamadı.');
  }
  const keywordList = String(keywords !== undefined ? keywords : campaign.keywords || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (keywordList.length === 0) {
    throw new Error('En az bir sektör veya anahtar kelime girin.');
  }

  const { promise } = startLeadDiscoveryJob({
    campaign,
    keywords,
    cities,
    countries,
    maxLeads,
    multiEmailPerCompany,
  });
  return await promise;
}
