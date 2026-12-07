const express = require('express');
const prisma = require('../prismaClient');
const { authenticateToken } = require('../middleware/auth');
const { fetchTMDB } = require('../utils/tmdb');
const { healMediaRecordIfMissingDetails } = require('../services/mediaService');
const { getAiringDateTime } = require('../utils/airtime');

const router = express.Router();
router.use(authenticateToken);

function pad2(num) {
  return String(num).padStart(2, '0');
}

const VALID_THEMES = new Set(['dark', 'light', 'oled', 'colourful', 'retro']);

async function getUserThemeConfig(userId) {
  try {
    const rec = await prisma.tMDBCache.findUnique({
      where: { key: `user_theme:${userId}` }
    });
    if (rec?.data && typeof rec.data === 'object' && VALID_THEMES.has(rec.data.theme)) {
      return {
        theme: rec.data.theme,
        baseId: typeof rec.data.baseId === 'string' ? rec.data.baseId : null,
        accentId: typeof rec.data.accentId === 'string' ? rec.data.accentId : null,
        updatedAt: rec.data.updatedAt || null
      };
    }
  } catch (err) {
    // Ignore lookup error
  }
  return null;
}

async function saveUserThemeConfig(userId, rawConfig) {
  const theme = VALID_THEMES.has(rawConfig?.theme) ? rawConfig.theme : 'dark';
  const baseId = typeof rawConfig?.baseId === 'string' ? rawConfig.baseId.trim() : null;
  const accentId = typeof rawConfig?.accentId === 'string' ? rawConfig.accentId.trim() : null;
  const data = {
    theme,
    baseId,
    accentId,
    updatedAt: new Date().toISOString()
  };

  await prisma.tMDBCache.upsert({
    where: { key: `user_theme:${userId}` },
    update: { data },
    create: { key: `user_theme:${userId}`, data }
  });

  return data;
}

async function pMap(array, mapper, concurrency) {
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

let isBackfillingImdb = false;

/**
 * Background helper to warm TMDBCache with external_ids / movie details
 * so tracked library items have their IMDb IDs available for instant matching.
 */
async function backfillMissingImdbIds(missingItems, apiKey) {
  if (isBackfillingImdb || !apiKey || !missingItems || missingItems.length === 0) {
    return;
  }
  isBackfillingImdb = true;
  try {
    const batch = missingItems.slice(0, 25);
    for (const item of batch) {
      try {
        if (item.type === 'movie') {
          await fetchTMDB(`/3/movie/${item.tmdbId}`, apiKey);
        } else {
          await fetchTMDB(`/3/tv/${item.tmdbId}/external_ids`, apiKey);
        }
      } catch (err) {
        // Ignore individual TMDB lookup errors during background warm-up
      }
    }
  } finally {
    isBackfillingImdb = false;
  }
}

/**
 * Helper to format a Media Prisma record + cached TMDB data into a lightweight extension item.
 */
function buildExtensionItem(media, cacheMap) {
  const isMovie = media.type === 'movie';
  const detailsKey = isMovie ? `/3/movie/${media.tmdbId}` : `/3/tv/${media.tmdbId}`;
  const extIdsKey = `/3/tv/${media.tmdbId}/external_ids`;

  const detailsCache = cacheMap.get(detailsKey) || null;
  const extIdsCache = !isMovie ? (cacheMap.get(extIdsKey) || null) : null;

  const imdbId =
    detailsCache?.imdb_id ||
    detailsCache?.external_ids?.imdb_id ||
    extIdsCache?.imdb_id ||
    null;

  const originalTitle =
    detailsCache?.original_title ||
    detailsCache?.original_name ||
    null;

  let year = null;
  if (media.releaseDate) {
    const d = new Date(media.releaseDate);
    if (!Number.isNaN(d.getTime())) {
      year = d.getUTCFullYear();
    }
  }
  if (!year && detailsCache) {
    const rawDate = detailsCache.release_date || detailsCache.first_air_date;
    if (rawDate && /^\d{4}/.test(rawDate)) {
      year = parseInt(rawDate.slice(0, 4), 10);
    }
  }

  const collectedEpisodesCount = Array.isArray(media.episodeCollections)
    ? media.episodeCollections.length
    : 0;
  const watchedEpisodesCount = Array.isArray(media.episodeWatchHistory)
    ? media.episodeWatchHistory.length
    : 0;
  const activeRequests = Array.isArray(media.requests) ? media.requests : [];

  const isCollected =
    (Array.isArray(media.collections) && media.collections.length > 0) ||
    collectedEpisodesCount > 0 ||
    (Array.isArray(media.localFiles) && media.localFiles.length > 0);

  const isWatched =
    (Array.isArray(media.watchHistory) && media.watchHistory.length > 0) ||
    watchedEpisodesCount > 0;

  const isRequested = activeRequests.length > 0;
  const requestStatus = isRequested
    ? (activeRequests.some(r => r.status === 'confirmed') ? 'confirmed' : 'pending')
    : null;

  return {
    id: media.id,
    tmdbId: media.tmdbId,
    type: media.type,
    title: media.title,
    originalTitle: originalTitle && originalTitle !== media.title ? originalTitle : null,
    year,
    imdbId: imdbId ? String(imdbId).toLowerCase() : null,
    posterPath: media.posterPath || detailsCache?.poster_path || null,
    backdropPath: media.backdropPath || detailsCache?.backdrop_path || null,
    isCollected,
    isWatched,
    isRequested,
    requestStatus,
    collectedEpisodesCount,
    watchedEpisodesCount
  };
}

/**
 * GET /api/extension/status
 * Returns the authenticated user's full lightweight media status index for the Chrome extension.
 */
router.get('/status', async (req, res) => {
  try {
    const userId = req.user.id;
    const systemSettings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
    const tmdbApiKey = systemSettings?.tmdbApiKey || process.env.TMDB_API_KEY || null;

    const mediaList = await prisma.media.findMany({
      where: {
        OR: [
          { collections: { some: { userId } } },
          { watchHistory: { some: { userId } } },
          { episodeCollections: { some: { userId } } },
          { episodeWatchHistory: { some: { userId } } },
          { requests: { some: { status: { in: ['pending', 'confirmed'] } } } },
          { localFiles: { some: { missingSince: null } } }
        ]
      },
      include: {
        collections: { where: { userId }, select: { id: true } },
        watchHistory: { where: { userId }, select: { id: true } },
        episodeCollections: { where: { userId }, select: { season: true, episode: true } },
        episodeWatchHistory: { where: { userId }, select: { season: true, episode: true } },
        localFiles: { where: { missingSince: null }, select: { id: true }, take: 1 },
        requests: {
          where: { status: { in: ['pending', 'confirmed'] } },
          select: { id: true, status: true, userId: true, season: true, episode: true }
        }
      }
    });

    // Gather cache keys to enrich with imdbId and originalTitle in a single DB query
    const cacheKeys = [];
    for (const m of mediaList) {
      if (m.type === 'movie') {
        cacheKeys.push(`/3/movie/${m.tmdbId}`);
      } else {
        cacheKeys.push(`/3/tv/${m.tmdbId}`);
        cacheKeys.push(`/3/tv/${m.tmdbId}/external_ids`);
      }
    }

    const cacheRecords = cacheKeys.length > 0
      ? await prisma.tMDBCache.findMany({
          where: { key: { in: cacheKeys } },
          select: { key: true, data: true }
        })
      : [];

    const cacheMap = new Map();
    for (const rec of cacheRecords) {
      cacheMap.set(rec.key, rec.data);
    }

    const items = [];
    const missingImdbItems = [];
    let collectedCount = 0;
    let watchedCount = 0;
    let requestedCount = 0;

    for (const m of mediaList) {
      const extItem = buildExtensionItem(m, cacheMap);
      if (!extItem.isCollected && !extItem.isWatched && !extItem.isRequested) {
        continue;
      }
      if (extItem.isCollected) collectedCount++;
      if (extItem.isWatched) watchedCount++;
      if (extItem.isRequested) requestedCount++;

      if (!extItem.imdbId) {
        missingImdbItems.push({ tmdbId: m.tmdbId, type: m.type });
      }
      items.push(extItem);
    }

    // Trigger non-blocking background backfill for items missing IMDb IDs
    if (missingImdbItems.length > 0 && tmdbApiKey) {
      backfillMissingImdbIds(missingImdbItems, tmdbApiKey).catch(() => {});
    }

    const themeConfig = await getUserThemeConfig(userId);

    res.json({
      user: {
        id: req.user.id,
        username: req.user.username,
        name: req.user.name,
        role: req.user.role
      },
      themeConfig,
      appDomain: process.env.APP_DOMAIN || null,
      syncedAt: new Date().toISOString(),
      counts: {
        total: items.length,
        collected: collectedCount,
        watched: watchedCount,
        requested: requestedCount
      },
      items
    });
  } catch (error) {
    console.error('[Extension API] Failed to fetch status index:', error);
    res.status(500).json({ error: 'Failed to fetch extension status index' });
  }
});

/**
 * GET /api/extension/theme
 * Returns the authenticated user's synced PopcornClub theme configuration.
 */
router.get('/theme', async (req, res) => {
  try {
    const themeConfig = await getUserThemeConfig(req.user.id);
    res.json({ themeConfig });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch user theme configuration' });
  }
});

/**
 * PUT /api/extension/theme
 * Persists the authenticated user's PopcornClub theme configuration ({ theme, baseId, accentId }).
 */
router.put('/theme', async (req, res) => {
  try {
    const themeConfig = await saveUserThemeConfig(req.user.id, req.body || {});
    res.json({ ok: true, themeConfig });
  } catch (error) {
    console.error('[Extension API] Failed to save user theme configuration:', error);
    res.status(500).json({ error: 'Failed to save user theme configuration' });
  }
});

/**
 * POST /api/extension/resolve-imdb
 * Resolves unknown IMDb IDs (tt...) via TMDB /3/find/{imdb_id} (cached in TMDBCache)
 * and checks if the resolved TMDB items exist in the user's PopcornClub library.
 */
router.post('/resolve-imdb', async (req, res) => {
  try {
    const rawIds = Array.isArray(req.body?.imdbIds) ? req.body.imdbIds : [];
    const imdbIds = [...new Set(
      rawIds
        .map(id => String(id || '').trim().toLowerCase())
        .filter(id => /^tt\d{5,12}$/.test(id))
    )].slice(0, 20);

    if (imdbIds.length === 0) {
      return res.json({ resolved: {} });
    }

    const systemSettings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
    const tmdbApiKey = systemSettings?.tmdbApiKey || process.env.TMDB_API_KEY || null;
    if (!tmdbApiKey) {
      return res.json({ resolved: {} });
    }

    const resolvedTmdbMap = new Map(); // imdbId -> { tmdbId, type }

    for (const imdbId of imdbIds) {
      try {
        const findData = await fetchTMDB(`/3/find/${imdbId}`, tmdbApiKey, {
          external_source: 'imdb_id'
        });
        if (findData) {
          if (Array.isArray(findData.movie_results) && findData.movie_results.length > 0) {
            resolvedTmdbMap.set(imdbId, {
              tmdbId: findData.movie_results[0].id,
              type: 'movie'
            });
          } else if (Array.isArray(findData.tv_results) && findData.tv_results.length > 0) {
            resolvedTmdbMap.set(imdbId, {
              tmdbId: findData.tv_results[0].id,
              type: 'tv'
            });
          }
        }
      } catch (err) {
        // Ignore individual lookup failures
      }
    }

    if (resolvedTmdbMap.size === 0) {
      return res.json({ resolved: {} });
    }

    const tmdbIds = [...new Set([...resolvedTmdbMap.values()].map(v => v.tmdbId))];
    const userId = req.user.id;

    const mediaList = await prisma.media.findMany({
      where: { tmdbId: { in: tmdbIds } },
      include: {
        collections: { where: { userId }, select: { id: true } },
        watchHistory: { where: { userId }, select: { id: true } },
        episodeCollections: { where: { userId }, select: { season: true, episode: true } },
        episodeWatchHistory: { where: { userId }, select: { season: true, episode: true } },
        localFiles: { where: { missingSince: null }, select: { id: true }, take: 1 },
        requests: {
          where: { status: { in: ['pending', 'confirmed'] } },
          select: { id: true, status: true, userId: true }
        }
      }
    });

    const mediaByTypeAndTmdb = new Map();
    for (const m of mediaList) {
      mediaByTypeAndTmdb.set(`${m.type}:${m.tmdbId}`, m);
    }

    const cacheMap = new Map();
    const resolved = {};
    for (const [imdbId, target] of resolvedTmdbMap.entries()) {
      const m = mediaByTypeAndTmdb.get(`${target.type}:${target.tmdbId}`);
      if (m) {
        const item = buildExtensionItem(m, cacheMap);
        item.imdbId = imdbId;
        if (item.isCollected || item.isWatched || item.isRequested) {
          resolved[imdbId] = item;
        }
      }
    }

    res.json({ resolved });
  } catch (error) {
    console.error('[Extension API] Failed to resolve IMDb IDs:', error);
    res.status(500).json({ error: 'Failed to resolve IMDb IDs' });
  }
});

/**
 * GET /api/extension/uncollected-recent
 * Returns uncollected movies and TV episodes released/aired in the past N days (default 7)
 * enriched with formatted search queries (e.g. "The Simpsons S38E04") and IMDb IDs.
 */
router.get('/uncollected-recent', async (req, res) => {
  try {
    const rawDays = parseInt(req.query.days, 10);
    const days = Number.isFinite(rawDays) ? Math.min(Math.max(rawDays, 1), 30) : 7;

    const now = new Date();
    const endDateObj = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const startDateObj = new Date(endDateObj.getTime() - days * 24 * 60 * 60 * 1000);

    const start = startDateObj.toISOString().split('T')[0];
    const end = endDateObj.toISOString().split('T')[0];

    const queryStartObj = new Date(startDateObj.getTime() - 24 * 60 * 60 * 1000);
    const queryEndObj = new Date(endDateObj.getTime() + 24 * 60 * 60 * 1000);
    const queryStart = queryStartObj.toISOString().split('T')[0];
    const queryEnd = queryEndObj.toISOString().split('T')[0];

    const systemSettings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
    const tmdbApiKey = systemSettings?.tmdbApiKey || process.env.TMDB_API_KEY;
    if (!tmdbApiKey) {
      return res.status(400).json({ error: 'TMDB API Key is not configured' });
    }

    const userId = req.user.id;

    const mediaList = await prisma.media.findMany({
      where: {
        OR: [
          { collections: { some: { userId } } },
          { listItems: { some: { list: { userId } } } },
          { requests: { some: { status: { in: ['pending', 'confirmed'] } } } }
        ],
        hiddenItems: { none: { userId, hideInCalendar: true } }
      },
      include: {
        collections: { where: { userId } },
        watchHistory: { where: { userId } },
        episodeCollections: { where: { userId } },
        episodeWatchHistory: { where: { userId } },
        localFiles: { where: { missingSince: null }, select: { id: true, season: true, episode: true } }
      }
    });

    const uncollectedEvents = [];

    await pMap(mediaList, async (rawMedia) => {
      const media = await healMediaRecordIfMissingDetails(rawMedia, tmdbApiKey, userId);

      if (media.type === 'movie') {
        if (!media.releaseDate) return;
        const relStr = media.releaseDate.toISOString().split('T')[0];
        if (relStr < start || relStr > end) return;

        const isCollected =
          (Array.isArray(media.collections) && media.collections.length > 0) ||
          (Array.isArray(media.localFiles) && media.localFiles.length > 0);
        if (isCollected) return;

        const isWatched = Array.isArray(media.watchHistory) && media.watchHistory.length > 0;

        uncollectedEvents.push({
          id: `movie-${media.id}`,
          type: 'movie',
          mediaId: media.id,
          tmdbId: media.tmdbId,
          title: media.title,
          episodeTitle: null,
          seasonNumber: null,
          episodeNumber: null,
          episodeCode: null,
          searchQueryTitle: media.title,
          posterPath: media.posterPath || null,
          airDate: relStr,
          airDateTime: `${relStr}T00:00:00Z`,
          isCollected: false,
          isWatched
        });
      } else if (media.type === 'tv') {
        try {
          const tmdbShowData = await fetchTMDB(`/3/tv/${media.tmdbId}`, tmdbApiKey);
          const seasons = tmdbShowData?.seasons || [];
          const originCountries = tmdbShowData?.origin_country || [];

          const relevantSeasons = seasons.filter(s => {
            if (s.season_number === 0) return false;
            if (!s.air_date) return true;
            const airYear = new Date(s.air_date).getFullYear();
            const startYear = new Date(start).getFullYear();
            return airYear >= startYear - 3;
          });

          for (const s of relevantSeasons) {
            try {
              const tmdbSeasonData = await fetchTMDB(
                `/3/tv/${media.tmdbId}/season/${s.season_number}`,
                tmdbApiKey
              );
              const episodes = tmdbSeasonData?.episodes || [];

              for (const ep of episodes) {
                if (!ep.air_date || ep.air_date < queryStart || ep.air_date > queryEnd) continue;

                const isCollected =
                  media.episodeCollections.some(
                    col => col.season === s.season_number && col.episode === ep.episode_number
                  ) ||
                  media.localFiles.some(
                    lf => lf.season === s.season_number && lf.episode === ep.episode_number
                  );
                if (isCollected) continue;

                const airDateTime = getAiringDateTime(ep.air_date, originCountries, media.tmdbId);
                const effectiveDateStr = airDateTime
                  ? new Date(airDateTime).toISOString().split('T')[0]
                  : ep.air_date;

                if (effectiveDateStr < start || effectiveDateStr > end) continue;
                if (airDateTime && new Date(airDateTime).getTime() > now.getTime() + 6 * 60 * 60 * 1000) {
                  continue;
                }

                const isWatched = media.episodeWatchHistory.some(
                  h => h.season === s.season_number && h.episode === ep.episode_number
                );

                const episodeCode = `S${pad2(s.season_number)}E${pad2(ep.episode_number)}`;
                const searchQueryTitle = `${media.title} ${episodeCode}`;

                uncollectedEvents.push({
                  id: `tv-${media.id}-s${s.season_number}e${ep.episode_number}`,
                  type: 'tv',
                  mediaId: media.id,
                  tmdbId: media.tmdbId,
                  title: media.title,
                  episodeTitle: ep.name || `Episode ${ep.episode_number}`,
                  seasonNumber: s.season_number,
                  episodeNumber: ep.episode_number,
                  episodeCode,
                  searchQueryTitle,
                  posterPath: media.posterPath || tmdbShowData?.poster_path || null,
                  airDate: ep.air_date,
                  airDateTime,
                  isCollected: false,
                  isWatched
                });
              }
            } catch (seasonErr) {
              // Ignore individual season fetch errors
            }
          }
        } catch (tvErr) {
          // Ignore individual show fetch errors
        }
      }
    }, 3);

    // Resolve IMDb IDs for all distinct media items in the uncollected list
    const uniqueMediaMap = new Map();
    for (const ev of uncollectedEvents) {
      const key = `${ev.type}:${ev.tmdbId}`;
      if (!uniqueMediaMap.has(key)) {
        uniqueMediaMap.set(key, { type: ev.type, tmdbId: ev.tmdbId });
      }
    }

    const imdbByMediaKey = new Map();
    await pMap([...uniqueMediaMap.entries()], async ([key, info]) => {
      try {
        if (info.type === 'movie') {
          const movieDetails = await fetchTMDB(`/3/movie/${info.tmdbId}`, tmdbApiKey);
          const imdbId = movieDetails?.imdb_id || movieDetails?.external_ids?.imdb_id || null;
          if (imdbId) {
            imdbByMediaKey.set(key, String(imdbId).toLowerCase());
          }
        } else {
          const extIds = await fetchTMDB(`/3/tv/${info.tmdbId}/external_ids`, tmdbApiKey);
          const imdbId = extIds?.imdb_id || null;
          if (imdbId) {
            imdbByMediaKey.set(key, String(imdbId).toLowerCase());
          }
        }
      } catch (err) {
        // Ignore individual IMDb lookup errors
      }
    }, 4);

    for (const ev of uncollectedEvents) {
      ev.imdbId = imdbByMediaKey.get(`${ev.type}:${ev.tmdbId}`) || null;
    }

    // Sort newest first so today's / yesterday's uncollected releases are at the top
    uncollectedEvents.sort((a, b) => {
      const timeA = a.airDateTime ? new Date(a.airDateTime).getTime() : new Date(a.airDate).getTime();
      const timeB = b.airDateTime ? new Date(b.airDateTime).getTime() : new Date(b.airDate).getTime();
      return timeB - timeA;
    });

    res.json({
      days,
      start,
      end,
      items: uncollectedEvents
    });
  } catch (error) {
    console.error('[Extension API] Failed to fetch uncollected recent items:', error);
    res.status(500).json({ error: 'Failed to fetch uncollected recent items' });
  }
});

/**
 * GET /api/extension/requested-uncollected
 * Returns active (pending/confirmed) requested items that have not been collected yet,
 * ordered by release date with released items first and future unreleased items grouped after.
 */
router.get('/requested-uncollected', async (req, res) => {
  try {
    const userId = req.user.id;
    const todayStr = new Date().toISOString().split('T')[0];

    const systemSettings = await prisma.systemSettings.findUnique({ where: { id: 1 } });
    const tmdbApiKey = systemSettings?.tmdbApiKey || process.env.TMDB_API_KEY || null;

    const rawRequests = await prisma.request.findMany({
      where: {
        status: { in: ['pending', 'confirmed'] }
      },
      include: {
        user: { select: { id: true, username: true } },
        media: {
          include: {
            collections: { where: { userId }, select: { id: true } },
            episodeCollections: { where: { userId }, select: { season: true, episode: true } },
            localFiles: { where: { missingSince: null }, select: { id: true, season: true, episode: true } }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    // Group requests by mediaId + season + episode (matching RequestsPage.jsx)
    const groupedMap = new Map();
    for (const r of rawRequests) {
      if (!r.media) continue;
      const key = `${r.mediaId}-${r.season ?? 'X'}-${r.episode ?? 'X'}`;
      let group = groupedMap.get(key);
      if (!group) {
        group = {
          key,
          media: r.media,
          season: r.season,
          episode: r.episode,
          status: r.status,
          createdAt: r.createdAt,
          requestIds: [r.id],
          requestedBy: r.user?.username ? [r.user.username] : []
        };
        groupedMap.set(key, group);
      } else {
        group.requestIds.push(r.id);
        if (r.user?.username && !group.requestedBy.includes(r.user.username)) {
          group.requestedBy.push(r.user.username);
        }
        if (r.status === 'confirmed') {
          group.status = 'confirmed';
        }
      }
    }

    const items = [];

    await pMap([...groupedMap.values()], async (group) => {
      const m = group.media;
      const isMovie = m.type === 'movie';

      // Check if already collected
      if (isMovie) {
        const movieCollected =
          (Array.isArray(m.collections) && m.collections.length > 0) ||
          (Array.isArray(m.localFiles) && m.localFiles.length > 0);
        if (movieCollected) return;
      } else if (group.season != null && group.episode != null) {
        const epCollected =
          m.episodeCollections.some(ec => ec.season === group.season && ec.episode === group.episode) ||
          m.localFiles.some(lf => lf.season === group.season && lf.episode === group.episode);
        if (epCollected) return;
      }

      let releaseDateStr = m.releaseDate ? m.releaseDate.toISOString().split('T')[0] : null;
      let imdbId = null;
      let episodeTitle = null;
      let totalEpisodes = null;
      let collectedCount = 0;

      if (tmdbApiKey) {
        try {
          if (isMovie) {
            const movieData = await fetchTMDB(`/3/movie/${m.tmdbId}`, tmdbApiKey);
            imdbId = movieData?.imdb_id || movieData?.external_ids?.imdb_id || null;
            if (!releaseDateStr && movieData?.release_date) {
              releaseDateStr = movieData.release_date;
            }
          } else {
            const [tvData, extIds] = await Promise.all([
              fetchTMDB(`/3/tv/${m.tmdbId}`, tmdbApiKey).catch(() => null),
              fetchTMDB(`/3/tv/${m.tmdbId}/external_ids`, tmdbApiKey).catch(() => null)
            ]);
            imdbId = extIds?.imdb_id || null;
            if (!releaseDateStr && tvData?.first_air_date) {
              releaseDateStr = tvData.first_air_date;
            }

            if (group.season != null && group.episode != null) {
              const seasonData = await fetchTMDB(
                `/3/tv/${m.tmdbId}/season/${group.season}`,
                tmdbApiKey
              ).catch(() => null);
              const epObj = seasonData?.episodes?.find(e => e.episode_number === group.episode);
              if (epObj) {
                episodeTitle = epObj.name || null;
                if (epObj.air_date) {
                  releaseDateStr = epObj.air_date;
                }
              }
            } else if (group.season != null) {
              const seasonSummary = tvData?.seasons?.find(s => s.season_number === group.season);
              if (seasonSummary) {
                if (seasonSummary.air_date) {
                  releaseDateStr = seasonSummary.air_date;
                }
                totalEpisodes = seasonSummary.episode_count || null;
                episodeTitle = seasonSummary.name || `Season ${group.season}`;
              }
              const collectedSet = new Set([
                ...m.episodeCollections.filter(ec => ec.season === group.season).map(ec => ec.episode),
                ...m.localFiles.filter(lf => lf.season === group.season && lf.episode != null).map(lf => lf.episode)
              ]);
              collectedCount = collectedSet.size;
              if (totalEpisodes && totalEpisodes > 0 && collectedCount >= totalEpisodes) {
                return;
              }
            } else {
              const collectedSet = new Set([
                ...m.episodeCollections.map(ec => `${ec.season}:${ec.episode}`),
                ...m.localFiles.filter(lf => lf.season != null && lf.episode != null).map(lf => `${lf.season}:${lf.episode}`)
              ]);
              collectedCount = collectedSet.size;
              if (Array.isArray(m.collections) && m.collections.length > 0 && collectedCount > 0) {
                return;
              }
            }
          }
        } catch (err) {
          // Ignore individual TMDB enrichment errors
        }
      }

      let episodeCode = null;
      let searchQueryTitle = m.title;
      if (!isMovie) {
        if (group.season != null && group.episode != null) {
          episodeCode = `S${pad2(group.season)}E${pad2(group.episode)}`;
          searchQueryTitle = `${m.title} ${episodeCode}`;
        } else if (group.season != null) {
          episodeCode = `S${pad2(group.season)}`;
          searchQueryTitle = `${m.title} ${episodeCode}`;
        } else {
          episodeCode = 'SERIES';
          searchQueryTitle = m.title;
        }
      }

      const isFutureRelease = !releaseDateStr || releaseDateStr > todayStr;

      items.push({
        id: `req-${group.key}`,
        type: m.type,
        mediaId: m.id,
        tmdbId: m.tmdbId,
        title: m.title,
        episodeTitle,
        seasonNumber: group.season,
        episodeNumber: group.episode,
        episodeCode,
        searchQueryTitle,
        imdbId: imdbId ? String(imdbId).toLowerCase() : null,
        posterPath: m.posterPath || null,
        airDate: releaseDateStr,
        releaseDate: releaseDateStr,
        isFutureRelease,
        requestStatus: group.status,
        requestedBy: group.requestedBy,
        requestIds: group.requestIds,
        collectedCount,
        totalEpisodes,
        isCollected: false
      });
    }, 4);

    // Order by releaseDate:
    // 1. Available / already-released items first (isFutureRelease === false), ordered by releaseDate descending (newest released first)
    // 2. Future / unreleased items after (isFutureRelease === true), ordered by releaseDate ascending (soonest upcoming release first, TBA last)
    items.sort((a, b) => {
      if (a.isFutureRelease !== b.isFutureRelease) {
        return a.isFutureRelease ? 1 : -1;
      }
      if (!a.releaseDate && !b.releaseDate) return 0;
      if (!a.releaseDate) return 1;
      if (!b.releaseDate) return -1;
      const timeA = new Date(`${a.releaseDate}T00:00:00Z`).getTime();
      const timeB = new Date(`${b.releaseDate}T00:00:00Z`).getTime();
      return a.isFutureRelease ? timeA - timeB : timeB - timeA;
    });

    res.json({
      today: todayStr,
      items
    });
  } catch (error) {
    console.error('[Extension API] Failed to fetch uncollected requests:', error);
    res.status(500).json({ error: 'Failed to fetch uncollected requests' });
  }
});

module.exports = router;
