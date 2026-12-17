const prisma = require('../prismaClient');
const { fetchTMDB } = require('./tmdb');

const MOVIE_WATCH_ENDPOINT_PARAMS = { append_to_response: 'release_dates,watch/providers' };
const MOVIE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PROVIDER_CATALOG_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// In-memory memoized provider logo catalog
let memoizedProviderCatalog = null;
let memoizedCatalogExpiresAt = 0;

/**
 * Known streaming services mapped to canonical TMDB provider IDs and clean display names.
 * Used both to match free-text `release_dates.note` tags on upcoming movies
 * and to clean up verbose JustWatch provider variants (e.g. "Netflix Standard with Ads").
 */
const KNOWN_STREAMER_PATTERNS = [
  { ids: [8, 1796], cleanName: 'Netflix', regex: /\bnetflix\b/i, studioRegex: /^netflix$/i },
  { ids: [337], cleanName: 'Disney+', regex: /\bdisney\s*(\+|plus)\b/i },
  { ids: [350], cleanName: 'Apple TV+', regex: /\bapple\s*tv\s*(\+|plus)\b/i },
  { ids: [9, 119, 2100], cleanName: 'Prime Video', regex: /\b(amazon\s*)?prime\s*video\b/i },
  { ids: [531], cleanName: 'Paramount+', regex: /\bparamount\s*(\+|plus)\b/i },
  { ids: [1899, 384], cleanName: 'Max', regex: /\b(hbo\s*max|^max$)\b/i },
  { ids: [15], cleanName: 'Hulu', regex: /\bhulu\b/i },
  { ids: [386, 387], cleanName: 'Peacock', regex: /\bpeacock\b/i },
  { ids: [39], cleanName: 'NOW', regex: /\bnow\s*tv\b|^now$/i },
  { ids: [29, 130], cleanName: 'Sky', regex: /\bsky\s*(cinema|go)\b/i },
  { ids: [11], cleanName: 'MUBI', regex: /\bmubi\b/i },
  { ids: [99], cleanName: 'Shudder', regex: /\bshudder\b/i },
  { ids: [38], cleanName: 'BBC iPlayer', regex: /\b(bbc\s*)?iplayer\b/i },
  { ids: [41], cleanName: 'ITVX', regex: /\bitvx\b|\bitv\s*hub\b/i },
  { ids: [103], cleanName: 'Channel 4', regex: /\bchannel\s*4\b|\ball\s*4\b/i },
  { ids: [283], cleanName: 'Crunchyroll', regex: /\bcrunchyroll\b/i },
  { ids: [230], cleanName: 'Crave', regex: /\bcrave\b/i },
  { ids: [21], cleanName: 'Stan', regex: /\bstan\b/i },
  { ids: [224], cleanName: 'BFI Player', regex: /\bbfi\s*player\b/i },
  { ids: [196], cleanName: 'Curzon', regex: /\bcurzon\b/i }
];

const ID_TO_CLEAN_NAME = new Map();
for (const entry of KNOWN_STREAMER_PATTERNS) {
  for (const id of entry.ids) {
    ID_TO_CLEAN_NAME.set(id, entry.cleanName);
  }
}

async function pMap(array, mapper, concurrency = 6) {
  let index = 0;
  const results = new Array(array.length);

  async function worker() {
    while (index < array.length) {
      const current = index++;
      if (current >= array.length) break;
      results[current] = await mapper(array[current]);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, array.length) }, worker);
  await Promise.all(workers);
  return results;
}

/**
 * Resolve the effective 2-letter ISO watch region for a user or system.
 * Defaults to 'GB' (United Kingdom).
 */
async function resolveWatchRegion(userId = null, systemSettings = null) {
  try {
    if (userId) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { watchRegion: true }
      });
      if (user?.watchRegion && /^[A-Z]{2}$/.test(user.watchRegion)) {
        return user.watchRegion;
      }
    }
    const sys = systemSettings || await prisma.systemSettings.findUnique({ where: { id: 1 } });
    if (sys?.watchRegion && /^[A-Z]{2}$/.test(sys.watchRegion)) {
      return sys.watchRegion;
    }
  } catch (err) {
    console.warn('Failed to resolve watchRegion from DB, defaulting to GB:', err.message);
  }
  const envRegion = (process.env.WATCH_REGION || 'GB').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(envRegion) ? envRegion : 'GB';
}

/**
 * Fetch and memoize TMDB's official movie watch provider catalog so we always have
 * up-to-date logo_path URLs when matching upcoming release notes (e.g. "Netflix").
 */
async function getProviderCatalog(apiKey) {
  if (memoizedProviderCatalog && Date.now() < memoizedCatalogExpiresAt) {
    return memoizedProviderCatalog;
  }
  if (!apiKey) return new Map();

  try {
    const data = await fetchTMDB('/3/watch/providers/movie', apiKey, {}, PROVIDER_CATALOG_TTL_MS);
    const map = new Map();
    for (const p of (data?.results || [])) {
      if (p && p.provider_id) {
        map.set(p.provider_id, {
          providerId: p.provider_id,
          providerName: ID_TO_CLEAN_NAME.get(p.provider_id) || p.provider_name,
          logoPath: p.logo_path || null,
          displayPriority: p.display_priority ?? 999
        });
      }
    }
    memoizedProviderCatalog = map;
    memoizedCatalogExpiresAt = Date.now() + MOVIE_CACHE_TTL_MS;
    return map;
  } catch (err) {
    console.warn('Failed to load TMDB movie provider catalog:', err.message);
    return memoizedProviderCatalog || new Map();
  }
}

function cleanProviderDisplayName(providerId, rawName = '') {
  if (ID_TO_CLEAN_NAME.has(providerId)) {
    return ID_TO_CLEAN_NAME.get(providerId);
  }
  return rawName
    .replace(/\s+(?:Standard|Basic)\s+with\s+Ads$/i, '')
    .replace(/\s+with\s+Ads$/i, '')
    .replace(/^Disney Plus$/i, 'Disney+')
    .replace(/^Apple TV Plus$/i, 'Apple TV+')
    .replace(/^Amazon Prime Video$/i, 'Prime Video')
    .replace(/^Paramount Plus$/i, 'Paramount+')
    .trim();
}

function isAddOnChannelProvider(rawName = '') {
  return /\b(?:Amazon|Apple TV|Roku|Plex)\s+Channel\b/i.test(rawName);
}

/**
 * Normalize, prioritize, and deduplicate a list of TMDB flatrate/free watch providers.
 * Direct subscription platforms are prioritized over add-on channel resellers and "with Ads" duplicates.
 */
function normalizeSubscriptionProviders(rawProviders = []) {
  if (!Array.isArray(rawProviders) || rawProviders.length === 0) return [];

  const enriched = rawProviders.map((p) => {
    const rawName = p.provider_name || '';
    const isChannel = isAddOnChannelProvider(rawName);
    const isWithAds = /\bwith\s+Ads\b/i.test(rawName);
    const cleanName = cleanProviderDisplayName(p.provider_id, rawName);
    // Dedup key groups "Netflix" + "Netflix Standard with Ads", and "Paramount+" + "Paramount+ Amazon Channel"
    const baseBrandKey = cleanName
      .replace(/\s+(?:Amazon|Apple TV|Roku|Plex)\s+Channel$/i, '')
      .replace(/^Paramount Plus$/i, 'Paramount+')
      .replace(/^Disney Plus$/i, 'Disney+')
      .replace(/^Apple TV Plus$/i, 'Apple TV+')
      .toLowerCase()
      .trim();

    return {
      providerId: p.provider_id,
      providerName: isChannel ? cleanName : cleanName,
      rawName,
      logoPath: p.logo_path || null,
      displayPriority: p.display_priority ?? 999,
      isChannel,
      isWithAds,
      baseBrandKey
    };
  });

  // Sort: direct platforms first -> non-ads tier first -> TMDB display_priority ascending
  enriched.sort((a, b) => {
    if (a.isChannel !== b.isChannel) return a.isChannel ? 1 : -1;
    if (a.isWithAds !== b.isWithAds) return a.isWithAds ? 1 : -1;
    return a.displayPriority - b.displayPriority;
  });

  const seenBrands = new Set();
  const deduped = [];
  for (const item of enriched) {
    if (seenBrands.has(item.baseBrandKey)) continue;
    seenBrands.add(item.baseBrandKey);
    deduped.push({
      providerId: item.providerId,
      providerName: item.providerName,
      logoPath: item.logoPath
    });
  }

  return deduped;
}

function matchStreamerInNote(noteText, providerCatalog) {
  if (!noteText || typeof noteText !== 'string') return null;
  const trimmed = noteText.trim();
  if (!trimmed) return null;

  for (const entry of KNOWN_STREAMER_PATTERNS) {
    if (entry.regex.test(trimmed)) {
      let resolvedLogo = null;
      let resolvedId = entry.ids[0];
      if (providerCatalog && providerCatalog.size > 0) {
        for (const candidateId of entry.ids) {
          const hit = providerCatalog.get(candidateId);
          if (hit?.logoPath) {
            resolvedId = candidateId;
            resolvedLogo = hit.logoPath;
            break;
          }
        }
      }
      return {
        providerId: resolvedId,
        providerName: entry.cleanName,
        logoPath: resolvedLogo
      };
    }
  }
  return null;
}

function matchExclusiveStreamingStudio(productionCompanies = [], providerCatalog) {
  if (!Array.isArray(productionCompanies)) return null;
  for (const company of productionCompanies) {
    const name = (company?.name || '').trim();
    if (!name) continue;
    for (const entry of KNOWN_STREAMER_PATTERNS) {
      if (entry.studioRegex && entry.studioRegex.test(name)) {
        let resolvedLogo = null;
        let resolvedId = entry.ids[0];
        if (providerCatalog && providerCatalog.size > 0) {
          for (const candidateId of entry.ids) {
            const hit = providerCatalog.get(candidateId);
            if (hit?.logoPath) {
              resolvedId = candidateId;
              resolvedLogo = hit.logoPath;
              break;
            }
          }
        }
        return {
          providerId: resolvedId,
          providerName: entry.cleanName,
          logoPath: resolvedLogo
        };
      }
    }
  }
  return null;
}

function daysBetween(dateStrA, dateStrB) {
  const msA = new Date(`${dateStrA}T00:00:00Z`).getTime();
  const msB = new Date(`${dateStrB}T00:00:00Z`).getTime();
  return Math.round((msB - msA) / (24 * 60 * 60 * 1000));
}

/**
 * Pure extractor: given a TMDB movie response (with `release_dates` and `watch/providers`),
 * determines where the movie can be watched (or how a new release is being distributed).
 */
function extractMovieWatchInfo(movieData, primaryRegion = 'GB', { providerCatalog = null, isCalendar = false, now = new Date() } = {}) {
  if (!movieData) return null;

  const region = (primaryRegion || 'GB').toUpperCase();
  const todayStr = now.toISOString().substring(0, 10);
  const primaryRelStr = (movieData.release_date || '').substring(0, 10);

  const releaseResults = movieData.release_dates?.results || [];
  const findCountryReleases = (code) => {
    const hit = releaseResults.find((r) => r.iso_3166_1 === code);
    return hit?.release_dates || [];
  };

  const regionReleases = findCountryReleases(region);
  const usReleases = region === 'US' ? regionReleases : findCountryReleases('US');

  // Choose active release entries: prefer primaryRegion if it has theatrical/digital/TV entries (types 2..6), else fallback to US
  const meaningfulTypes = new Set([2, 3, 4, 5, 6]);
  const meaningfulRegionReleases = regionReleases.filter((r) => meaningfulTypes.has(r.type));
  const meaningfulUsReleases = usReleases.filter((r) => meaningfulTypes.has(r.type));

  let activeReleases = meaningfulRegionReleases;
  let releaseSourceRegion = region;
  let usedFallbackForReleases = false;

  if (activeReleases.length === 0 && meaningfulUsReleases.length > 0 && region !== 'US') {
    activeReleases = meaningfulUsReleases;
    releaseSourceRegion = 'US';
    usedFallbackForReleases = true;
  } else if (activeReleases.length === 0) {
    // Fallback to origin country or first country with meaningful release types
    const originCode = movieData.origin_country?.[0];
    const originReleases = originCode ? findCountryReleases(originCode).filter((r) => meaningfulTypes.has(r.type)) : [];
    if (originReleases.length > 0) {
      activeReleases = originReleases;
      releaseSourceRegion = originCode;
      usedFallbackForReleases = originCode !== region;
    } else {
      const anyCountry = releaseResults.find((r) => (r.release_dates || []).some((d) => meaningfulTypes.has(d.type)));
      if (anyCountry) {
        activeReleases = anyCountry.release_dates.filter((d) => meaningfulTypes.has(d.type));
        releaseSourceRegion = anyCountry.iso_3166_1;
        usedFallbackForReleases = anyCountry.iso_3166_1 !== region;
      }
    }
  }

  // Determine whether this movie is upcoming or a recent release (within last 120 days)
  const isGloballyUpcoming = !primaryRelStr || primaryRelStr > todayStr;
  const globalAgeDays = primaryRelStr ? daysBetween(primaryRelStr, todayStr) : -1;
  const isGloballyRecent = primaryRelStr && globalAgeDays >= 0 && globalAgeDays <= 120;

  const hasRecentOrFutureRegionalDate = activeReleases.some((r) => {
    const dStr = (r.release_date || '').substring(0, 10);
    if (!dStr) return false;
    if (dStr > todayStr) return true;
    const age = daysBetween(dStr, todayStr);
    return age >= 0 && age <= 120;
  });

  const isNewOrUpcoming = isGloballyUpcoming || isGloballyRecent || hasRecentOrFutureRegionalDate;

  // 1. Check active subscription streaming providers (JustWatch via TMDB `watch/providers`)
  const wpAll = movieData['watch/providers']?.results || {};
  const wpRegion = wpAll[region];

  if (wpRegion) {
    // Prefer flatrate subscription streamers; fall back to free public broadcasters (e.g. BBC iPlayer / ITVX / Channel 4)
    const rawSubList = (wpRegion.flatrate && wpRegion.flatrate.length > 0)
      ? wpRegion.flatrate
      : (wpRegion.free || []);
    const subProviders = normalizeSubscriptionProviders(rawSubList);

    if (subProviders.length > 0) {
      const primary = subProviders[0];
      return {
        category: 'streamer',
        label: primary.providerName,
        providerId: primary.providerId,
        providerName: primary.providerName,
        logoPath: primary.logoPath,
        providers: subProviders.slice(0, 4),
        region,
        isFallbackRegion: false
      };
    }
  } else if (isNewOrUpcoming && region !== 'US' && wpAll.US) {
    // Only fall back to US watch/providers when primary region has NO JustWatch record yet AND movie is new/upcoming
    const usSubProviders = normalizeSubscriptionProviders(wpAll.US.flatrate || []);
    if (usSubProviders.length > 0) {
      const primary = usSubProviders[0];
      return {
        category: 'streamer',
        label: primary.providerName,
        providerId: primary.providerId,
        providerName: primary.providerName,
        logoPath: primary.logoPath,
        providers: usSubProviders.slice(0, 4),
        region: 'US',
        isFallbackRegion: true
      };
    }
  }

  // For older catalog movies outside Calendar view: if not on any subscription streamer, return null
  // (avoids cluttering every old movie with generic VOD rental badges).
  if (!isNewOrUpcoming && !isCalendar) {
    return null;
  }

  // 2. Analyze release types & notes for new/upcoming releases (and Calendar entries)
  const wideTheatrical = activeReleases.filter((r) => r.type === 3);
  const limitedTheatrical = activeReleases.filter((r) => r.type === 2);
  const digitalOrTv = activeReleases.filter((r) => r.type === 4 || r.type === 6);

  // Check if any digital/TV entry (in active region or US fallback notes) names a specific streaming platform
  let matchedNoteStreamer = null;
  for (const r of [...digitalOrTv, ...usReleases.filter((u) => u.type === 4 || u.type === 6)]) {
    const matched = matchStreamerInNote(r.note, providerCatalog);
    if (matched) {
      matchedNoteStreamer = matched;
      break;
    }
  }

  const earliestDate = (arr) => {
    const dates = arr.map((r) => (r.release_date || '').substring(0, 10)).filter(Boolean).sort();
    return dates[0] || null;
  };

  const wideDate = earliestDate(wideTheatrical);
  const limitedDate = earliestDate(limitedTheatrical);
  const digitalDate = earliestDate(digitalOrTv);

  const hasDigitalAlreadyReleased = Boolean(digitalDate && digitalDate <= todayStr);
  const hasRentOrBuyNow = Boolean(wpRegion && ((wpRegion.rent && wpRegion.rent.length > 0) || (wpRegion.buy && wpRegion.buy.length > 0)));
  const wideAgeDays = wideDate ? daysBetween(wideDate, todayStr) : null;
  const limitedAgeDays = limitedDate ? daysBetween(limitedDate, todayStr) : null;

  // Case 2A: Wide theatrical release that is upcoming or actively in its theatrical window (<= 60 days, or <= 45 days if a streamer is already scheduled)
  const activeTheatricalWindowDays = matchedNoteStreamer ? 45 : 65;
  if (wideDate && !hasDigitalAlreadyReleased && !hasRentOrBuyNow && (wideDate > todayStr || (wideAgeDays !== null && wideAgeDays <= activeTheatricalWindowDays))) {
    const isFutureCinema = wideDate > todayStr;
    return {
      category: 'cinema',
      label: isFutureCinema ? 'Coming to Cinemas' : 'In Cinemas',
      providerId: null,
      providerName: null,
      logoPath: null,
      providers: [],
      region: releaseSourceRegion,
      isFallbackRegion: usedFallbackForReleases
    };
  }

  // Case 2B: Named streamer on Digital/TV release note (e.g. Netflix / Apple TV+ / Disney+ original)
  if (matchedNoteStreamer) {
    return {
      category: 'streamer',
      label: matchedNoteStreamer.providerName,
      providerId: matchedNoteStreamer.providerId,
      providerName: matchedNoteStreamer.providerName,
      logoPath: matchedNoteStreamer.logoPath,
      providers: [matchedNoteStreamer],
      region: releaseSourceRegion,
      isFallbackRegion: usedFallbackForReleases
    };
  }

  // Case 2C: Exclusive streaming studio (e.g. Netflix production) when there is NO wide theatrical release
  if (!wideDate) {
    const studioStreamer = matchExclusiveStreamingStudio(movieData.production_companies, providerCatalog);
    if (studioStreamer) {
      return {
        category: 'streamer',
        label: studioStreamer.providerName,
        providerId: studioStreamer.providerId,
        providerName: studioStreamer.providerName,
        logoPath: studioStreamer.logoPath,
        providers: [studioStreamer],
        region: releaseSourceRegion,
        isFallbackRegion: usedFallbackForReleases
      };
    }
  }

  // Case 2D: Limited theatrical release before digital release (upcoming or within 45 days)
  if (limitedDate && !hasDigitalAlreadyReleased && !hasRentOrBuyNow && (limitedDate > todayStr || (limitedAgeDays !== null && limitedAgeDays <= 45))) {
    const isFutureLimited = limitedDate > todayStr;
    return {
      category: 'cinema',
      label: isFutureLimited ? 'Coming to Cinemas' : 'In Cinemas',
      providerId: null,
      providerName: null,
      logoPath: null,
      providers: [],
      region: releaseSourceRegion,
      isFallbackRegion: usedFallbackForReleases
    };
  }

  // Case 2E: Digital / VOD release (either scheduled type 4/6 or recently landed on VOD rent/buy)
  if (digitalDate || hasRentOrBuyNow) {
    const isFutureDigital = Boolean(digitalDate && digitalDate > todayStr && !hasRentOrBuyNow);
    return {
      category: 'digital',
      label: isFutureDigital ? 'Digital Release' : 'Digital / VOD',
      providerId: null,
      providerName: null,
      logoPath: null,
      providers: [],
      region: releaseSourceRegion,
      isFallbackRegion: usedFallbackForReleases
    };
  }

  // Case 2F: Calendar historical theatrical fallback
  if (isCalendar && (wideDate || limitedDate)) {
    return {
      category: 'cinema',
      label: 'Theatrical Release',
      providerId: null,
      providerName: null,
      logoPath: null,
      providers: [],
      region: releaseSourceRegion,
      isFallbackRegion: usedFallbackForReleases
    };
  }

  return null;
}

function buildMovieWatchCacheKey(tmdbId) {
  return `/3/movie/${tmdbId}?append_to_response=release_dates,watch/providers`;
}

/**
 * Fetch TMDB movie details (including release_dates and watch/providers) for a single movie
 * and compute its watch availability info.
 */
async function getMovieWatchInfo(tmdbId, apiKey, region = 'GB', { isCalendar = false } = {}) {
  if (!tmdbId || !apiKey) return null;
  try {
    const [movieData, providerCatalog] = await Promise.all([
      fetchTMDB(`/3/movie/${tmdbId}`, apiKey, MOVIE_WATCH_ENDPOINT_PARAMS, MOVIE_CACHE_TTL_MS),
      getProviderCatalog(apiKey)
    ]);
    return extractMovieWatchInfo(movieData, region, { providerCatalog, isCalendar });
  } catch (err) {
    console.warn(`Failed to resolve watchInfo for movie ${tmdbId}:`, err.message);
    return null;
  }
}

/**
 * Bulk-resolve watchInfo for a map/set of movie TMDB IDs using a single bulk Prisma cache read first,
 * only calling TMDB for uncached or expired movies.
 * @returns {Promise<Map<number, object|null>>}
 */
async function getBulkMovieWatchInfoMap(movieTmdbIds, apiKey, region = 'GB', { isCalendar = false } = {}) {
  const resultMap = new Map();
  if (!apiKey || !Array.isArray(movieTmdbIds) || movieTmdbIds.length === 0) {
    return resultMap;
  }

  const uniqueIds = Array.from(new Set(movieTmdbIds.map((id) => parseInt(id, 10)).filter((id) => !Number.isNaN(id))));
  if (uniqueIds.length === 0) return resultMap;

  const providerCatalog = await getProviderCatalog(apiKey);

  const keyToId = new Map();
  for (const id of uniqueIds) {
    keyToId.set(buildMovieWatchCacheKey(id), id);
  }

  const freshDataById = new Map();
  const staleDataById = new Map();

  try {
    const cachedRows = await prisma.tMDBCache.findMany({
      where: { key: { in: Array.from(keyToId.keys()) } }
    });
    const nowMs = Date.now();
    for (const row of cachedRows) {
      const id = keyToId.get(row.key);
      if (!id) continue;
      const age = nowMs - new Date(row.updatedAt).getTime();
      if (age < MOVIE_CACHE_TTL_MS) {
        freshDataById.set(id, row.data);
      } else {
        staleDataById.set(id, row.data);
      }
    }
  } catch (err) {
    console.warn('Bulk TMDBCache lookup failed, falling back to fetchTMDB:', err.message);
  }

  const missingIds = uniqueIds.filter((id) => !freshDataById.has(id));
  if (missingIds.length > 0) {
    await pMap(missingIds, async (id) => {
      try {
        const data = await fetchTMDB(`/3/movie/${id}`, apiKey, MOVIE_WATCH_ENDPOINT_PARAMS, MOVIE_CACHE_TTL_MS);
        if (data) {
          freshDataById.set(id, data);
        }
      } catch (err) {
        if (staleDataById.has(id)) {
          freshDataById.set(id, staleDataById.get(id));
        }
      }
    }, 6);
  }

  for (const id of uniqueIds) {
    const movieData = freshDataById.get(id);
    resultMap.set(
      id,
      movieData ? extractMovieWatchInfo(movieData, region, { providerCatalog, isCalendar }) : null
    );
  }

  return resultMap;
}

module.exports = {
  MOVIE_WATCH_ENDPOINT_PARAMS,
  resolveWatchRegion,
  getProviderCatalog,
  extractMovieWatchInfo,
  getMovieWatchInfo,
  getBulkMovieWatchInfoMap
};
