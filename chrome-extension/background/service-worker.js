const SYNC_ALARM_NAME = 'popcornclub-periodic-sync';
const SYNC_INTERVAL_MINUTES = 5;
const STALE_THRESHOLD_MS = 5 * 60 * 1000;

const DEFAULT_SETTINGS = {
  enabled: true,
  showCollected: true,
  showWatched: true,
  showRequested: true
};

const DEFAULT_THEME_CONFIG = {
  theme: 'dark',
  baseId: 'slate',
  accentId: 'blue'
};

function extractHostname(rawUrl) {
  try {
    return new URL(normalizeServerUrl(rawUrl)).hostname.toLowerCase();
  } catch (err) {
    return '';
  }
}

/**
 * Reads the user's configured theme directly from localStorage of any open PopcornClub tab
 * so the extension immediately reflects changes made in PopcornClub Settings -> Theme & Options.
 */
async function readThemeFromOpenPopcornTab(serverUrl, webUrl) {
  try {
    const targetHosts = new Set(
      [extractHostname(serverUrl), extractHostname(webUrl)].filter(Boolean)
    );
    if (targetHosts.size === 0) return null;

    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || !/^https?:/i.test(tab.url)) continue;
      let tabHost = '';
      try {
        tabHost = new URL(tab.url).hostname.toLowerCase();
      } catch (err) {
        continue;
      }
      if (!targetHosts.has(tabHost)) continue;

      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            try {
              const theme = localStorage.getItem('theme');
              if (!theme) return null;
              const baseId = localStorage.getItem(`theme_base_${theme}`) || null;
              const accentId = localStorage.getItem(`theme_accent_${theme}`) || null;
              return { theme, baseId, accentId };
            } catch (e) {
              return null;
            }
          }
        });
        const detected = results?.[0]?.result;
        if (detected && detected.theme) {
          return detected;
        }
      } catch (scriptErr) {
        // Tab might be loading or inaccessible
      }
    }
  } catch (err) {
    // Ignore tab query errors
  }
  return null;
}

async function writeThemeToOpenPopcornTabs(serverUrl, webUrl, themeConfig) {
  if (!themeConfig || !themeConfig.theme) return;
  try {
    const targetHosts = new Set(
      [extractHostname(serverUrl), extractHostname(webUrl)].filter(Boolean)
    );
    if (targetHosts.size === 0) return;

    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || !/^https?:/i.test(tab.url)) continue;
      let tabHost = '';
      try {
        tabHost = new URL(tab.url).hostname.toLowerCase();
      } catch (err) {
        continue;
      }
      if (!targetHosts.has(tabHost)) continue;

      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: (cfg) => {
            try {
              localStorage.setItem('theme', cfg.theme);
              if (cfg.baseId) localStorage.setItem(`theme_base_${cfg.theme}`, cfg.baseId);
              if (cfg.accentId) localStorage.setItem(`theme_accent_${cfg.theme}`, cfg.accentId);
              window.dispatchEvent(new Event('storage'));
            } catch (e) {
              // Ignore storage errors
            }
          },
          args: [themeConfig]
        });
      } catch (scriptErr) {
        // Ignore individual tab script errors
      }
    }
  } catch (err) {
    // Ignore tab query errors
  }
}

async function pushThemeToServer(serverUrl, token, themeConfig) {
  if (!serverUrl || !token || !themeConfig?.theme) return;
  try {
    const cleanServerUrl = normalizeServerUrl(serverUrl);
    await fetchJsonWithTimeout(
      `${cleanServerUrl}/api/extension/theme`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(themeConfig)
      },
      5000
    );
  } catch (err) {
    // Ignore if server hasn't been restarted with /api/extension/theme yet
  }
}

function normalizeServerUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  // Strip trailing /api if user pasted the API URL
  trimmed = trimmed.replace(/\/api$/i, '');
  return trimmed;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    return response;
  } finally {
    clearTimeout(timerId);
  }
}

/**
 * Fallback sync for PopcornClub servers running an older backend without /api/extension/status
 */
async function fetchLegacyLibraryStatus(serverUrl, headers) {
  const [meRes, moviesRes, showsRes, requestsRes] = await Promise.all([
    fetchJsonWithTimeout(`${serverUrl}/api/auth/me`, { headers }),
    fetchJsonWithTimeout(`${serverUrl}/api/media/movies`, { headers }),
    fetchJsonWithTimeout(`${serverUrl}/api/media/shows`, { headers }),
    fetchJsonWithTimeout(`${serverUrl}/api/requests`, { headers })
  ]);

  if (meRes.status === 401 || meRes.status === 403) {
    throw new Error('Authentication expired. Please sign in again.');
  }
  if (!meRes.ok) {
    throw new Error(`Server returned HTTP ${meRes.status}`);
  }

  const user = await meRes.json();
  const movies = moviesRes.ok ? await moviesRes.json() : [];
  const shows = showsRes.ok ? await showsRes.json() : [];
  const requests = requestsRes.ok ? await requestsRes.json() : [];

  const itemMap = new Map();

  const upsertEntry = (raw, type) => {
    const tmdbId = Number(raw.tmdbId);
    if (!tmdbId) return null;
    const key = `${type}:${tmdbId}`;
    let entry = itemMap.get(key);
    if (!entry) {
      let year = null;
      if (raw.releaseDate) {
        const d = new Date(raw.releaseDate);
        if (!Number.isNaN(d.getTime())) {
          year = d.getUTCFullYear();
        }
      }
      entry = {
        id: raw.id || null,
        tmdbId,
        type,
        title: raw.title || '',
        originalTitle: null,
        year,
        imdbId: raw.imdbId ? String(raw.imdbId).toLowerCase() : null,
        posterPath: raw.posterPath || null,
        backdropPath: raw.backdropPath || null,
        isCollected: false,
        isWatched: false,
        isRequested: false,
        requestStatus: null,
        collectedEpisodesCount: 0,
        watchedEpisodesCount: 0
      };
      itemMap.set(key, entry);
    }
    return entry;
  };

  for (const m of Array.isArray(movies) ? movies : []) {
    const entry = upsertEntry(m, 'movie');
    if (!entry) continue;
    if (m.isCollected) entry.isCollected = true;
    if (m.isWatched) entry.isWatched = true;
  }

  for (const s of Array.isArray(shows) ? shows : []) {
    const entry = upsertEntry(s, 'tv');
    if (!entry) continue;
    if (s.isCollected || (s.collectedCount && s.collectedCount > 0)) {
      entry.isCollected = true;
    }
    if ((s.watchedCount && s.watchedCount > 0) || s.isWatched) {
      entry.isWatched = true;
    }
    entry.collectedEpisodesCount = s.collectedCount || 0;
    entry.watchedEpisodesCount = s.watchedCount || 0;
  }

  for (const r of Array.isArray(requests) ? requests : []) {
    if (!r.media || !['pending', 'confirmed'].includes(r.status)) continue;
    const entry = upsertEntry(
      {
        ...r.media,
        imdbId: r.imdbId || null
      },
      r.media.type || 'movie'
    );
    if (!entry) continue;
    entry.isRequested = true;
    entry.requestStatus = r.status === 'confirmed' ? 'confirmed' : (entry.requestStatus || 'pending');
  }

  const items = [];
  let collectedCount = 0;
  let watchedCount = 0;
  let requestedCount = 0;

  for (const item of itemMap.values()) {
    if (!item.isCollected && !item.isWatched && !item.isRequested) continue;
    if (item.isCollected) collectedCount++;
    if (item.isWatched) watchedCount++;
    if (item.isRequested) requestedCount++;
    items.push(item);
  }

  return {
    user: {
      id: user.id,
      username: user.username,
      name: user.name,
      role: user.role
    },
    appDomain: null,
    syncedAt: new Date().toISOString(),
    counts: {
      total: items.length,
      collected: collectedCount,
      watched: watchedCount,
      requested: requestedCount
    },
    items
  };
}

/**
 * Synchronizes the user's PopcornClub library status and persists it to chrome.storage.local.
 */
async function syncLibraryStatus({ force = false } = {}) {
  const { syncLock = 'idle' } = await chrome.storage.session.get('syncLock');
  if (syncLock === 'syncing' && !force) {
    const stored = await chrome.storage.local.get([
      'items',
      'counts',
      'syncedAt',
      'user',
      'lastSyncError'
    ]);
    return {
      ok: !stored.lastSyncError,
      items: stored.items || [],
      counts: stored.counts || { total: 0, collected: 0, watched: 0, requested: 0 },
      syncedAt: stored.syncedAt || null,
      user: stored.user || null,
      error: stored.lastSyncError || null
    };
  }

  const { serverUrl, token, webUrl } = await chrome.storage.local.get([
    'serverUrl',
    'token',
    'webUrl'
  ]);

  if (!serverUrl || !token) {
    return {
      ok: false,
      error: 'Not connected to a PopcornClub server.'
    };
  }

  await chrome.storage.session.set({ syncLock: 'syncing' });

  try {
    const cleanServerUrl = normalizeServerUrl(serverUrl);
    const headers = {
      'Accept': 'application/json',
      'Authorization': `Bearer ${token}`
    };

    let data = null;
    const response = await fetchJsonWithTimeout(`${cleanServerUrl}/api/extension/status`, {
      method: 'GET',
      headers
    });

    if (response.status === 404) {
      data = await fetchLegacyLibraryStatus(cleanServerUrl, headers);
    } else if (response.status === 401 || response.status === 403) {
      await chrome.storage.local.set({
        lastSyncError: 'Session expired. Please log in again.'
      });
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
      return {
        ok: false,
        error: 'Session expired. Please log in again.'
      };
    } else if (!response.ok) {
      throw new Error(`Server returned HTTP ${response.status}`);
    } else {
      data = await response.json();
    }

    const resolvedWebUrl = normalizeServerUrl(webUrl || data.appDomain || cleanServerUrl);

    // 1. Check if a PopcornClub tab is open and read its live localStorage theme
    const liveTabTheme = await readThemeFromOpenPopcornTab(cleanServerUrl, resolvedWebUrl);
    const { themeConfig: existingTheme } = await chrome.storage.local.get('themeConfig');
    const resolvedThemeConfig =
      liveTabTheme ||
      data.themeConfig ||
      existingTheme ||
      DEFAULT_THEME_CONFIG;

    if (liveTabTheme) {
      pushThemeToServer(cleanServerUrl, token, liveTabTheme).catch(() => {});
    }

    await chrome.storage.local.set({
      items: Array.isArray(data.items) ? data.items : [],
      counts: data.counts || { total: 0, collected: 0, watched: 0, requested: 0 },
      syncedAt: data.syncedAt || new Date().toISOString(),
      user: data.user || null,
      webUrl: resolvedWebUrl,
      themeConfig: resolvedThemeConfig,
      lastSyncError: null
    });

    await chrome.action.setBadgeText({ text: '' });

    // Broadcast updated library to active content scripts
    await broadcastLibraryUpdate();

    return {
      ok: true,
      items: data.items || [],
      counts: data.counts,
      syncedAt: data.syncedAt,
      user: data.user,
      webUrl: resolvedWebUrl,
      themeConfig: resolvedThemeConfig
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach PopcornClub server';
    await chrome.storage.local.set({ lastSyncError: message });
    return {
      ok: false,
      error: message
    };
  } finally {
    await chrome.storage.session.set({ syncLock: 'idle' });
  }
}

async function broadcastLibraryUpdate() {
  try {
    const payload = await getFullStateForContentScript();
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (
        tab.url.includes('best-movies.info') ||
        tab.url.includes('bestmovies.info') ||
        tab.url.includes('imdb.com') ||
        tab.url.includes('themoviedb.org')
      ) {
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'LIBRARY_UPDATED',
            payload
          });
        } catch (err) {
          // Content script may not be loaded in that tab yet
        }
      }
    }
  } catch (err) {
    console.warn('[PopcornClub Extension] Failed to broadcast update:', err);
  }
}

async function getFullStateForContentScript() {
  const stored = await chrome.storage.local.get([
    'serverUrl',
    'webUrl',
    'token',
    'user',
    'items',
    'counts',
    'syncedAt',
    'settings',
    'themeConfig',
    'lastSyncError'
  ]);

  const settings = {
    ...DEFAULT_SETTINGS,
    ...(stored.settings || {})
  };

  const themeConfig = {
    ...DEFAULT_THEME_CONFIG,
    ...(stored.themeConfig || {})
  };

  return {
    connected: Boolean(stored.serverUrl && stored.token),
    serverUrl: stored.serverUrl || '',
    webUrl: stored.webUrl || stored.serverUrl || '',
    user: stored.user || null,
    items: Array.isArray(stored.items) ? stored.items : [],
    counts: stored.counts || { total: 0, collected: 0, watched: 0, requested: 0 },
    syncedAt: stored.syncedAt || null,
    settings,
    themeConfig,
    lastSyncError: stored.lastSyncError || null
  };
}

async function handleLogin({ serverUrl, webUrl, username, password }) {
  const cleanServerUrl = normalizeServerUrl(serverUrl);
  if (!cleanServerUrl) {
    return { ok: false, error: 'Please enter a valid PopcornClub server URL.' };
  }
  if (!username || !password) {
    return { ok: false, error: 'Username and password are required.' };
  }

  try {
    const response = await fetchJsonWithTimeout(`${cleanServerUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ username: username.trim(), password })
    });

    let body = null;
    try {
      body = await response.json();
    } catch (parseErr) {
      body = null;
    }

    if (!response.ok) {
      const errMsg = body?.error || `Login failed (HTTP ${response.status})`;
      return { ok: false, error: errMsg };
    }

    if (!body?.token) {
      return { ok: false, error: 'Server did not return an authentication token.' };
    }

    const cleanWebUrl = normalizeServerUrl(webUrl || cleanServerUrl);

    const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');

    await chrome.storage.local.set({
      serverUrl: cleanServerUrl,
      webUrl: cleanWebUrl,
      token: body.token,
      user: body.user || { username },
      settings: { ...DEFAULT_SETTINGS, ...settings },
      lastSyncError: null
    });

    const syncResult = await syncLibraryStatus({ force: true });
    return {
      ok: true,
      user: syncResult.user || body.user,
      counts: syncResult.counts || { total: 0, collected: 0, watched: 0, requested: 0 },
      syncedAt: syncResult.syncedAt || new Date().toISOString(),
      syncError: syncResult.ok ? null : syncResult.error
    };
  } catch (err) {
    const message =
      err?.name === 'AbortError'
        ? 'Connection timed out. Verify your PopcornClub server URL.'
        : `Could not connect to ${cleanServerUrl}. Check the URL and ensure the server is running.`;
    return { ok: false, error: message };
  }
}

async function handleResolveImdbBatch(imdbIds) {
  if (!Array.isArray(imdbIds) || imdbIds.length === 0) {
    return { ok: true, resolved: {} };
  }

  const { serverUrl, token, items = [] } = await chrome.storage.local.get([
    'serverUrl',
    'token',
    'items'
  ]);

  if (!serverUrl || !token) {
    return { ok: false, resolved: {} };
  }

  try {
    const cleanServerUrl = normalizeServerUrl(serverUrl);
    const response = await fetchJsonWithTimeout(`${cleanServerUrl}/api/extension/resolve-imdb`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ imdbIds })
    });

    if (!response.ok) {
      return { ok: false, resolved: {} };
    }

    const data = await response.json();
    const resolved = data?.resolved || {};
    const resolvedEntries = Object.values(resolved);

    if (resolvedEntries.length > 0) {
      // Merge newly discovered imdbId mappings into stored items
      const updatedItems = [...items];
      const indexByKey = new Map();
      updatedItems.forEach((item, idx) => {
        indexByKey.set(`${item.type}:${item.tmdbId}`, idx);
      });

      for (const resolvedItem of resolvedEntries) {
        const key = `${resolvedItem.type}:${resolvedItem.tmdbId}`;
        if (indexByKey.has(key)) {
          const idx = indexByKey.get(key);
          updatedItems[idx] = {
            ...updatedItems[idx],
            imdbId: resolvedItem.imdbId || updatedItems[idx].imdbId
          };
        } else {
          updatedItems.push(resolvedItem);
        }
      }

      await chrome.storage.local.set({ items: updatedItems });
    }

    return { ok: true, resolved };
  } catch (err) {
    return { ok: false, resolved: {} };
  }
}

function pad2(num) {
  return String(num).padStart(2, '0');
}

/**
 * Fallback to /api/calendar if the backend has not been restarted with /api/extension/uncollected-recent
 */
async function fetchFallbackUncollectedRecent(cleanServerUrl, headers, days, cachedItems = []) {
  const now = new Date();
  const endDateObj = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const startDateObj = new Date(endDateObj.getTime() - days * 24 * 60 * 60 * 1000);
  const start = startDateObj.toISOString().split('T')[0];
  const end = endDateObj.toISOString().split('T')[0];

  const calRes = await fetchJsonWithTimeout(
    `${cleanServerUrl}/api/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
    { headers },
    20000
  );

  if (calRes.status === 401 || calRes.status === 403) {
    throw new Error('Session expired. Please log in again.');
  }
  if (!calRes.ok) {
    throw new Error(`Calendar endpoint returned HTTP ${calRes.status}`);
  }

  const rawEvents = await calRes.json();
  const imdbByMediaKey = new Map();
  for (const item of Array.isArray(cachedItems) ? cachedItems : []) {
    if (item.tmdbId && item.type && item.imdbId) {
      imdbByMediaKey.set(`${item.type}:${item.tmdbId}`, String(item.imdbId).toLowerCase());
    }
  }

  const uncollected = [];
  const missingImdbMedia = new Map();

  for (const ev of Array.isArray(rawEvents) ? rawEvents : []) {
    if (!ev || ev.isCollected) continue;
    const effectiveDate = ev.airDateTime
      ? new Date(ev.airDateTime).toISOString().split('T')[0]
      : ev.airDate;
    if (!effectiveDate || effectiveDate < start || effectiveDate > end) continue;
    if (ev.airDateTime && new Date(ev.airDateTime).getTime() > now.getTime() + 6 * 60 * 60 * 1000) {
      continue;
    }

    const isTV = ev.type === 'tv';
    const title = isTV ? (ev.showTitle || ev.title || '') : (ev.title || '');
    const episodeCode = isTV && ev.seasonNumber != null && ev.episodeNumber != null
      ? `S${pad2(ev.seasonNumber)}E${pad2(ev.episodeNumber)}`
      : null;
    const searchQueryTitle = isTV && episodeCode ? `${title} ${episodeCode}` : title;
    const mediaKey = `${ev.type}:${ev.tmdbId}`;
    const knownImdb = imdbByMediaKey.get(mediaKey) || null;

    if (!knownImdb && ev.tmdbId) {
      missingImdbMedia.set(mediaKey, { type: ev.type, tmdbId: ev.tmdbId });
    }

    uncollected.push({
      id: ev.id,
      type: ev.type,
      mediaId: ev.mediaId || null,
      tmdbId: ev.tmdbId,
      title,
      episodeTitle: isTV ? (ev.episodeTitle || null) : null,
      seasonNumber: isTV ? ev.seasonNumber : null,
      episodeNumber: isTV ? ev.episodeNumber : null,
      episodeCode,
      searchQueryTitle,
      imdbId: knownImdb,
      posterPath: isTV ? (ev.showPoster || ev.posterPath || null) : (ev.posterPath || null),
      airDate: ev.airDate || effectiveDate,
      airDateTime: ev.airDateTime || `${effectiveDate}T00:00:00Z`,
      isCollected: false,
      isWatched: Boolean(ev.isWatched)
    });
  }

  // Enrich missing IMDb IDs via existing /api/media/tv/:id or /api/media/movie/:id endpoints
  const missingList = [...missingImdbMedia.entries()].slice(0, 15);
  await Promise.all(
    missingList.map(async ([mediaKey, info]) => {
      try {
        const endpoint = info.type === 'tv'
          ? `${cleanServerUrl}/api/media/tv/${info.tmdbId}`
          : `${cleanServerUrl}/api/media/movie/${info.tmdbId}`;
        const detailRes = await fetchJsonWithTimeout(endpoint, { headers }, 8000);
        if (detailRes.ok) {
          const detailData = await detailRes.json();
          const imdbId =
            detailData?.external_ids?.imdb_id ||
            detailData?.imdb_id ||
            null;
          if (imdbId) {
            imdbByMediaKey.set(mediaKey, String(imdbId).toLowerCase());
          }
        }
      } catch (err) {
        // Ignore individual enrichment errors
      }
    })
  );

  for (const ev of uncollected) {
    if (!ev.imdbId) {
      ev.imdbId = imdbByMediaKey.get(`${ev.type}:${ev.tmdbId}`) || null;
    }
  }

  uncollected.sort((a, b) => {
    const timeA = a.airDateTime ? new Date(a.airDateTime).getTime() : new Date(a.airDate).getTime();
    const timeB = b.airDateTime ? new Date(b.airDateTime).getTime() : new Date(b.airDate).getTime();
    return timeB - timeA;
  });

  return {
    days,
    start,
    end,
    items: uncollected
  };
}

async function handleGetUncollectedRecent({ days = 7 } = {}) {
  const { serverUrl, webUrl, token, items = [], themeConfig } = await chrome.storage.local.get([
    'serverUrl',
    'webUrl',
    'token',
    'items',
    'themeConfig'
  ]);

  if (!serverUrl || !token) {
    return {
      ok: false,
      error: 'Not connected to a PopcornClub server.',
      themeConfig: themeConfig || DEFAULT_THEME_CONFIG
    };
  }

  const cleanServerUrl = normalizeServerUrl(serverUrl);
  const resolvedWebUrl = normalizeServerUrl(webUrl || cleanServerUrl);
  const headers = {
    'Accept': 'application/json',
    'Authorization': `Bearer ${token}`
  };

  // Refresh theme from open PopcornClub tab if present
  const liveTabTheme = await readThemeFromOpenPopcornTab(cleanServerUrl, resolvedWebUrl);
  let activeThemeConfig = liveTabTheme || themeConfig || DEFAULT_THEME_CONFIG;
  if (liveTabTheme) {
    await chrome.storage.local.set({ themeConfig: liveTabTheme });
    pushThemeToServer(cleanServerUrl, token, liveTabTheme).catch(() => {});
  }

  try {
    const response = await fetchJsonWithTimeout(
      `${cleanServerUrl}/api/extension/uncollected-recent?days=${encodeURIComponent(days)}`,
      { method: 'GET', headers },
      20000
    );

    let data = null;
    if (response.status === 404) {
      data = await fetchFallbackUncollectedRecent(cleanServerUrl, headers, days, items);
    } else if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        error: 'Session expired. Please log in again.',
        themeConfig: activeThemeConfig
      };
    } else if (!response.ok) {
      throw new Error(`Server returned HTTP ${response.status}`);
    } else {
      data = await response.json();
    }

    return {
      ok: true,
      days: data.days || days,
      start: data.start,
      end: data.end,
      webUrl: resolvedWebUrl,
      themeConfig: activeThemeConfig,
      items: Array.isArray(data.items) ? data.items : []
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to load recent uncollected items.',
      themeConfig: activeThemeConfig
    };
  }
}

/**
 * Fallback to /api/requests if the backend has not been restarted with /api/extension/requested-uncollected
 */
async function fetchFallbackRequestedUncollected(cleanServerUrl, headers, cachedItems = []) {
  const todayStr = new Date().toISOString().split('T')[0];

  const reqRes = await fetchJsonWithTimeout(`${cleanServerUrl}/api/requests`, { headers }, 20000);
  if (reqRes.status === 401 || reqRes.status === 403) {
    throw new Error('Session expired. Please log in again.');
  }
  if (!reqRes.ok) {
    throw new Error(`Requests endpoint returned HTTP ${reqRes.status}`);
  }

  const rawRequests = await reqRes.json();

  // Build quick map of already-collected items from cached library index
  const collectedMediaKeys = new Set();
  const imdbByMediaKey = new Map();
  for (const item of Array.isArray(cachedItems) ? cachedItems : []) {
    if (!item || !item.tmdbId || !item.type) continue;
    const key = `${item.type}:${item.tmdbId}`;
    if (item.imdbId) {
      imdbByMediaKey.set(key, String(item.imdbId).toLowerCase());
    }
    if (item.isCollected && item.type === 'movie') {
      collectedMediaKeys.add(key);
    }
  }

  // Group requests by mediaId + season + episode (matching RequestsPage.jsx)
  const groupedMap = new Map();
  for (const r of Array.isArray(rawRequests) ? rawRequests : []) {
    if (!r || !r.media || !['pending', 'confirmed'].includes(r.status)) continue;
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
        imdbId: r.imdbId || null,
        collectedCount: r.collectedCount || 0,
        totalEpisodes: r.totalEpisodes || null,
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
      if (!group.imdbId && r.imdbId) {
        group.imdbId = r.imdbId;
      }
    }
  }

  const items = [];
  for (const group of groupedMap.values()) {
    const m = group.media;
    const isMovie = m.type === 'movie';
    const mediaKey = `${m.type}:${m.tmdbId}`;

    // Skip if already collected
    if (isMovie && collectedMediaKeys.has(mediaKey)) {
      continue;
    }
    if (
      !isMovie &&
      group.totalEpisodes &&
      Number(group.totalEpisodes) > 0 &&
      Number(group.collectedCount) >= Number(group.totalEpisodes)
    ) {
      continue;
    }

    let releaseDateStr = null;
    if (m.releaseDate) {
      const d = new Date(m.releaseDate);
      if (!Number.isNaN(d.getTime())) {
        releaseDateStr = d.toISOString().split('T')[0];
      }
    }

    let episodeCode = null;
    let episodeTitle = null;
    let searchQueryTitle = m.title;

    if (!isMovie) {
      if (group.season != null && group.episode != null) {
        episodeCode = `S${pad2(group.season)}E${pad2(group.episode)}`;
        episodeTitle = `Season ${group.season} • Episode ${group.episode}`;
        searchQueryTitle = `${m.title} ${episodeCode}`;
      } else if (group.season != null) {
        episodeCode = `S${pad2(group.season)}`;
        episodeTitle = `Season ${group.season}`;
        searchQueryTitle = `${m.title} ${episodeCode}`;
      } else {
        episodeCode = 'SERIES';
        searchQueryTitle = m.title;
      }
    }

    const imdbId = group.imdbId
      ? String(group.imdbId).toLowerCase()
      : (imdbByMediaKey.get(mediaKey) || null);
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
      imdbId,
      posterPath: m.posterPath || null,
      airDate: releaseDateStr,
      releaseDate: releaseDateStr,
      isFutureRelease,
      requestStatus: group.status,
      requestedBy: group.requestedBy,
      requestIds: group.requestIds,
      collectedCount: group.collectedCount,
      totalEpisodes: group.totalEpisodes,
      isCollected: false
    });
  }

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

  return {
    today: todayStr,
    items
  };
}

async function handleGetRequestedUncollected() {
  const { serverUrl, webUrl, token, items = [], themeConfig } = await chrome.storage.local.get([
    'serverUrl',
    'webUrl',
    'token',
    'items',
    'themeConfig'
  ]);

  if (!serverUrl || !token) {
    return {
      ok: false,
      error: 'Not connected to a PopcornClub server.',
      themeConfig: themeConfig || DEFAULT_THEME_CONFIG
    };
  }

  const cleanServerUrl = normalizeServerUrl(serverUrl);
  const resolvedWebUrl = normalizeServerUrl(webUrl || cleanServerUrl);
  const headers = {
    'Accept': 'application/json',
    'Authorization': `Bearer ${token}`
  };

  const liveTabTheme = await readThemeFromOpenPopcornTab(cleanServerUrl, resolvedWebUrl);
  const activeThemeConfig = liveTabTheme || themeConfig || DEFAULT_THEME_CONFIG;
  if (liveTabTheme) {
    await chrome.storage.local.set({ themeConfig: liveTabTheme });
    pushThemeToServer(cleanServerUrl, token, liveTabTheme).catch(() => {});
  }

  try {
    const response = await fetchJsonWithTimeout(
      `${cleanServerUrl}/api/extension/requested-uncollected`,
      { method: 'GET', headers },
      20000
    );

    let data = null;
    if (response.status === 404) {
      data = await fetchFallbackRequestedUncollected(cleanServerUrl, headers, items);
    } else if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        error: 'Session expired. Please log in again.',
        themeConfig: activeThemeConfig
      };
    } else if (!response.ok) {
      throw new Error(`Server returned HTTP ${response.status}`);
    } else {
      data = await response.json();
    }

    return {
      ok: true,
      today: data.today || new Date().toISOString().split('T')[0],
      webUrl: resolvedWebUrl,
      themeConfig: activeThemeConfig,
      items: Array.isArray(data.items) ? data.items : []
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to load uncollected requests.',
      themeConfig: activeThemeConfig
    };
  }
}

async function handleMarkItemCollected(item) {
  if (!item || !item.tmdbId) {
    return { ok: false, error: 'Invalid media item.' };
  }

  const { serverUrl, token } = await chrome.storage.local.get(['serverUrl', 'token']);
  if (!serverUrl || !token) {
    return { ok: false, error: 'Not connected to a PopcornClub server.' };
  }

  const cleanServerUrl = normalizeServerUrl(serverUrl);
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Authorization': `Bearer ${token}`
  };

  try {
    let response;
    if (item.type === 'tv' && item.seasonNumber != null && item.episodeNumber != null) {
      response = await fetchJsonWithTimeout(`${cleanServerUrl}/api/media/episode/collect`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tmdbId: item.tmdbId,
          season: item.seasonNumber,
          episode: item.episodeNumber,
          collected: true,
          title: item.title,
          posterPath: item.posterPath
        })
      });
    } else {
      response = await fetchJsonWithTimeout(`${cleanServerUrl}/api/media/collect`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tmdbId: item.tmdbId,
          type: item.type || 'movie',
          title: item.title,
          posterPath: item.posterPath,
          remove: false
        })
      });
    }

    // If this item came from the Requested list, also mark its request IDs as 'collected'
    if (Array.isArray(item.requestIds) && item.requestIds.length > 0) {
      await Promise.all(
        item.requestIds.map(reqId =>
          fetchJsonWithTimeout(`${cleanServerUrl}/api/requests/${reqId}/status`, {
            method: 'PUT',
            headers,
            body: JSON.stringify({ status: 'collected' })
          }).catch(() => {})
        )
      );
    }

    if (!response.ok) {
      return { ok: false, error: `Server returned HTTP ${response.status}` };
    }

    // Trigger background library sync so content script badges update too
    syncLibraryStatus({ force: true }).catch(() => {});
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to mark item as collected.'
    };
  }
}

// Top-level synchronous listener registrations (Mandatory for MV3 service workers)
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    await chrome.storage.local.set({
      settings: DEFAULT_SETTINGS,
      items: [],
      counts: { total: 0, collected: 0, watched: 0, requested: 0 }
    });
  }
  await chrome.alarms.create(SYNC_ALARM_NAME, {
    periodInMinutes: SYNC_INTERVAL_MINUTES
  });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    const { token, serverUrl } = await chrome.storage.local.get(['token', 'serverUrl']);
    if (token && serverUrl) {
      await syncLibraryStatus();
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'LOGIN': {
          const result = await handleLogin(message.payload || {});
          sendResponse(result);
          break;
        }

        case 'LOGOUT': {
          await chrome.storage.local.remove([
            'token',
            'user',
            'items',
            'counts',
            'syncedAt',
            'lastSyncError'
          ]);
          await chrome.action.setBadgeText({ text: '' });
          await broadcastLibraryUpdate();
          sendResponse({ ok: true });
          break;
        }

        case 'SYNC_NOW': {
          const result = await syncLibraryStatus({ force: true });
          const state = await getFullStateForContentScript();
          sendResponse({ ...result, state });
          break;
        }

        case 'GET_LIBRARY_DATA': {
          let state = await getFullStateForContentScript();
          if (state.connected) {
            const liveTabTheme = await readThemeFromOpenPopcornTab(state.serverUrl, state.webUrl);
            if (
              liveTabTheme &&
              (liveTabTheme.theme !== state.themeConfig?.theme ||
                liveTabTheme.baseId !== state.themeConfig?.baseId ||
                liveTabTheme.accentId !== state.themeConfig?.accentId)
            ) {
              await chrome.storage.local.set({ themeConfig: liveTabTheme });
              state = { ...state, themeConfig: liveTabTheme };
            }
            const lastSyncMs = state.syncedAt ? new Date(state.syncedAt).getTime() : 0;
            if (!lastSyncMs || Date.now() - lastSyncMs > STALE_THRESHOLD_MS) {
              syncLibraryStatus().catch(() => {});
            }
          }
          sendResponse({ ok: true, state });
          break;
        }

        case 'UPDATE_THEME_CONFIG': {
          const nextTheme = {
            ...DEFAULT_THEME_CONFIG,
            ...(message.payload?.themeConfig || {})
          };
          await chrome.storage.local.set({ themeConfig: nextTheme });
          const { serverUrl, webUrl, token } = await chrome.storage.local.get([
            'serverUrl',
            'webUrl',
            'token'
          ]);
          if (serverUrl) {
            writeThemeToOpenPopcornTabs(serverUrl, webUrl, nextTheme).catch(() => {});
            if (token) {
              pushThemeToServer(serverUrl, token, nextTheme).catch(() => {});
            }
          }
          await broadcastLibraryUpdate();
          const state = await getFullStateForContentScript();
          sendResponse({ ok: true, state, themeConfig: nextTheme });
          break;
        }

        case 'UPDATE_SETTINGS': {
          const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
          const nextSettings = {
            ...DEFAULT_SETTINGS,
            ...settings,
            ...(message.payload?.settings || {})
          };
          const updates = { settings: nextSettings };
          if (typeof message.payload?.webUrl === 'string' && message.payload.webUrl.trim()) {
            updates.webUrl = normalizeServerUrl(message.payload.webUrl);
          }
          await chrome.storage.local.set(updates);
          await broadcastLibraryUpdate();
          const state = await getFullStateForContentScript();
          sendResponse({ ok: true, state });
          break;
        }

        case 'RESOLVE_IMDB_BATCH': {
          const result = await handleResolveImdbBatch(message.payload?.imdbIds || []);
          sendResponse(result);
          break;
        }

        case 'GET_UNCOLLECTED_RECENT': {
          const result = await handleGetUncollectedRecent(message.payload || {});
          sendResponse(result);
          break;
        }

        case 'GET_REQUESTED_UNCOLLECTED': {
          const result = await handleGetRequestedUncollected();
          sendResponse(result);
          break;
        }

        case 'MARK_ITEM_COLLECTED': {
          const result = await handleMarkItemCollected(message.payload?.item);
          sendResponse(result);
          break;
        }

        default:
          sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected extension error'
      });
    }
  })();
  return true;
});
