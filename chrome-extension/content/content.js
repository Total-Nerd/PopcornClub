(() => {
  'use strict';

  const BATCH_SIZE = 20;

  let currentState = {
    connected: false,
    serverUrl: '',
    webUrl: '',
    items: [],
    settings: {
      enabled: true,
      showCollected: true,
      showWatched: true,
      showRequested: true
    }
  };

  let lookupIndex = createEmptyIndex();
  const attemptedImdbIds = new Set();
  const pendingImdbIds = new Set();
  let imdbResolveTimer = null;
  let scanScheduled = false;
  let isScanning = false;
  let rescanRequested = false;

  const IGNORED_TITLES_AND_GENRES = new Set([
    // Genres & Categories
    'action', 'adventure', 'animation', 'anime', 'biography', 'comedy', 'crime',
    'documentary', 'drama', 'dramas', 'family', 'fantasy', 'film noir', 'game show',
    'history', 'horror', 'music', 'musical', 'mystery', 'news', 'reality tv',
    'romance', 'sci fi', 'sci fi movies', 'science fiction', 'short', 'sport',
    'sports', 'talk show', 'thriller', 'war', 'western', 'erotic', 'adult',
    // Site & Forum UI Labels
    'home', 'index', 'movies', 'movie', 'tv', 'tv series', 'shows', 'series',
    'watch', 'trending', 'popular', 'top rated', 'top 250', 'imdb top 250',
    'oscar winners', 'upcoming', 'genres', 'genre', 'category', 'categories',
    'search', 'login', 'register', 'signup', 'account', 'profile', 'settings',
    'about', 'contact', 'privacy', 'terms', 'dmca', 'faq', 'help', 'browse',
    'discover', 'featured', 'latest', 'new', 'releases', 'hd', '4k', 'imdb',
    'tmdb', 'actors', 'directors', 'stars', 'rating', 'votes', 'year', 'years',
    'country', 'language', 'viewforum', 'viewtopic', 'memberlist', 'ucp', 'mcp',
    'posting', 'index php', 'viewforum php', 'viewtopic php', 'search php',
    'unread', 'last post', 'jump to post', 'all movies', 'board index',
    'newtopic', 'new topic', 'topics', 'quality', 'release', 'vip status'
  ]);

  const IGNORED_LINK_TEXT_RE = /^(?:last\s+post|view\s+the\s+latest\s+post|go\s+to\s+last\s+post|jump\s+to\s+post|jump\s+to\s+page|go\s+to\s+page|unread\s+posts|no\s+unread\s+posts|top|next|prev|previous|first|last|view\s+topic|board\s+index|index|search|faq|login|register|imdb|tmdb|mark\s+all.*|return\s+to.*|\d+|[\d\s.,«»<>›‹…-]+)$/i;

  function createEmptyIndex() {
    return {
      byTmdbKey: new Map(),
      byTmdbId: new Map(),
      byImdbId: new Map(),
      byImageFile: new Map(),
      byTitleYear: new Map(),
      byTitle: new Map()
    };
  }

  /**
   * Normalizes a title for fuzzy-resistant matching across sites.
   */
  function normalizeTitle(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/['’`]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Only strips leading "the/a/an" when the remaining title still has at least 2 words
   * and >= 8 characters (prevents "The Drama" -> "drama" or "The Bear" -> "bear").
   */
  function stripLeadingArticleSafe(normalizedTitle) {
    const stripped = normalizedTitle.replace(/^(the|a|an)\s+/, '').trim();
    if (stripped === normalizedTitle) return '';
    const wordCount = stripped.split(/\s+/).filter(Boolean).length;
    if (wordCount < 2 || stripped.length < 8 || IGNORED_TITLES_AND_GENRES.has(stripped)) {
      return '';
    }
    return stripped;
  }

  /**
   * Generates alternative normalized title variants (e.g. Roman <-> Arabic numerals,
   * "part two" <-> "part 2", safe leading article stripping).
   */
  function expandTitleVariants(norm) {
    if (!norm || norm.length < 2 || IGNORED_TITLES_AND_GENRES.has(norm)) return [];
    const set = new Set([norm]);

    const noArticle = stripLeadingArticleSafe(norm);
    if (noArticle) {
      set.add(noArticle);
    }

    const numeralPairs = [
      [/\bpart\s+one\b/g, 'part 1'],
      [/\bpart\s+1\b/g, 'part one'],
      [/\bpart\s+two\b/g, 'part 2'],
      [/\bpart\s+2\b/g, 'part two'],
      [/\bpart\s+three\b/g, 'part 3'],
      [/\bpart\s+3\b/g, 'part three'],
      [/\bpart\s+four\b/g, 'part 4'],
      [/\bpart\s+4\b/g, 'part four'],
      [/\bpart\s+ii\b/g, 'part 2'],
      [/\bpart\s+iii\b/g, 'part 3'],
      [/\bvol\s+1\b/g, 'volume 1'],
      [/\bvolume\s+1\b/g, 'vol 1'],
      [/\bvol\s+2\b/g, 'volume 2'],
      [/\bvolume\s+2\b/g, 'vol 2'],
      [/\s+ii$/g, ' 2'],
      [/\s+2$/g, ' ii'],
      [/\s+iii$/g, ' 3'],
      [/\s+3$/g, ' iii'],
      [/\s+iv$/g, ' 4'],
      [/\s+4$/g, ' iv']
    ];

    for (const base of [...set]) {
      for (const [pattern, replacement] of numeralPairs) {
        if (pattern.test(base)) {
          const converted = base.replace(pattern, replacement).replace(/\s+/g, ' ').trim();
          if (converted.length >= 2 && !IGNORED_TITLES_AND_GENRES.has(converted)) {
            set.add(converted);
            const convertedNoArt = stripLeadingArticleSafe(converted);
            if (convertedNoArt) set.add(convertedNoArt);
          }
        }
      }
    }

    return [...set];
  }

  /**
   * Parses raw text from cards, forum topic titles (viewforum.php / search.php / viewtopic.php),
   * scene release strings, and collection titles into candidate { title, year, mediaType } objects.
   */
  function parseMediaTitleCandidates(rawText) {
    if (!rawText || typeof rawText !== 'string') {
      return [];
    }

    let text = rawText.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 260 || IGNORED_LINK_TEXT_RE.test(text)) {
      return [];
    }

    // 1. Strip phpBB reply prefix "Re: " and leading rank/bullet prefixes ("1. ", "#1 ", "• ")
    text = text
      .replace(/^(?:re|fw|fwd)\s*:\s*/i, '')
      .replace(/^(?:#?\d{1,4}[.)]\s+|[-•*»›]+\s+)/, '')
      .trim();

    // 2. Strip leading bracketed/parenthesized forum tags e.g. "[1080p] [Movie] [REQ] Title (2024)"
    const strippedTags = text.replace(/^(?:\s*[\[\(][^\]\)]{1,24}[\]\)]\s*)+/, '').trim();
    if (strippedTags.length >= 2) {
      text = strippedTags;
    }

    // 3. Convert dot-separated or underscore-separated release names e.g. "Dune.Part.Two.2024.1080p.WEB-DL"
    const dotCount = (text.match(/\./g) || []).length;
    const spaceCount = (text.match(/\s/g) || []).length;
    if (dotCount >= 2 && dotCount >= spaceCount) {
      text = text.replace(/\./g, ' ');
    }
    if ((text.match(/_/g) || []).length >= 2) {
      text = text.replace(/_/g, ' ');
    }
    text = text.replace(/\s+/g, ' ').trim();

    const isTvHint = /\b(?:s\d{1,2}e\d{1,2}|s\d{1,2}\s*[-–]\s*s?\d{1,2}|s\d{1,2}\b|season\s*\d+|seasons?\s*\d+\s*[-–]\s*\d+|complete\s+series|miniseries)\b/i.test(text);
    const inferredMediaType = isTvHint ? 'tv' : null;

    let year = null;
    const rawCandidates = [];

    // Strategy A: Parenthesized or bracketed year or year range e.g. "(2024)" or "(2008-2013)" or "[2024]"
    const parenYearRegex = /[\(\[]\s*(19\d{2}|20\d{2})(?:\s*[-–—/]\s*(?:19\d{2}|20\d{2}|present|now|\s*)?)?\s*[\)\]]/i;
    const parenMatch = text.match(parenYearRegex);
    if (parenMatch) {
      year = parseInt(parenMatch[1], 10);
      const beforeParen = text.slice(0, parenMatch.index).trim();
      if (beforeParen.length >= 2) {
        rawCandidates.push(beforeParen);
      }
      const withoutParen = (text.slice(0, parenMatch.index) + ' ' + text.slice(parenMatch.index + parenMatch[0].length)).trim();
      if (withoutParen.length >= 2 && withoutParen !== beforeParen) {
        rawCandidates.push(withoutParen);
      }
    } else {
      rawCandidates.push(text);
    }

    const results = [];
    const seen = new Set();

    const pushCandidate = (candidateStr, candidateYear) => {
      if (!candidateStr) return;

      // Truncate at TV Season/Episode markers (e.g. "The Penguin S01E05..." -> "The Penguin")
      let cleaned = candidateStr.replace(
        /\s*[-–—:|]*\s*\b(?:s\d{1,2}\s*(?:e\d{1,2}|[-–]s?\d{1,2})?|season\s*\d+(?:\s*[-–]\s*\d+)?|seasons?\s*\d+\s*[-–]\s*\d+|complete\s+series|\d{1,2}x\d{2})\b.*$/i,
        ''
      );

      // Check for bare year followed by release/quality metadata or end of string
      let effectiveYear = candidateYear;
      const bareYearMatch = cleaned.match(/^(.+?)\s*[-–—:(]*\b(19\d{2}|20\d{2})\b(?:\s+.*|$)/);
      if (bareYearMatch && bareYearMatch[1].trim().length >= 2) {
        if (!effectiveYear) {
          effectiveYear = parseInt(bareYearMatch[2], 10);
        }
        cleaned = bareYearMatch[1].trim();
      }

      // Truncate at first quality/release/codec tag if any remain
      cleaned = cleaned.replace(
        /\s*[-–—:|(\[]*\s*\b(?:1080p|720p|2160p|480p|4k|uhd|bluray|blu-ray|bdrip|brrip|web-dl|webrip|web|hdrip|dvdrip|hdtv|remux|proper|repack|rerip|x264|x265|h264|h265|hevc|av1|xvid|divx|10bit|hdr|hdr10|dv|dolby|atmos|truehd|dts|ddp5|dd5|aac|ac3|multi|dual\s+audio|subbed|dubbed|yts|yify|rarbg)\b.*$/i,
        ''
      );

      cleaned = cleaned
        .replace(/^(?:watch|stream|download)\s+/i, '')
        .replace(/\s+(?:poster|cover|backdrop|thumbnail|image|still|official\s+trailer|trailer|full\s+movie|watch\s+online|free\s+download)$/i, '')
        .replace(/^(?:poster|cover)\s+(?:for|of)\s+/i, '')
        .trim();

      const addNorm = (str) => {
        const norm = normalizeTitle(str);
        if (!norm || norm.length < 2 || IGNORED_TITLES_AND_GENRES.has(norm)) return;
        const key = `${norm}|${effectiveYear || ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({
            title: norm,
            year: effectiveYear || null,
            mediaType: inferredMediaType
          });
        }
      };

      addNorm(cleaned);

      // Also generate fallback with edition/cut suffixes stripped
      const strippedEdition = cleaned
        .replace(
          /\s*[-–—:|(\[]*\s*\b(?:extended\s+cut|extended\s+edition|extended|director'?s?\s+cut|unrated\s+cut|unrated\s+edition|unrated|theatrical\s+cut|final\s+cut|ultimate\s+cut|ultimate\s+edition|special\s+edition|collector'?s?\s+edition|anniversary\s+edition|criterion\s+collection|remastered|imax\s+edition|imax|open\s+matte|3d)\b.*$/i,
          ''
        )
        .trim();
      if (strippedEdition && strippedEdition !== cleaned) {
        addNorm(strippedEdition);
      }

      // Also generate fallback with Collection / Trilogy / Anthology suffix stripped
      const strippedCollection = strippedEdition
        .replace(
          /\s*[-–—:|(\[]*\s*\b(?:collection|trilogy|quadrilogy|quadrology|tetralogy|anthology|duology|saga|complete\s+collection|movie\s+collection|film\s+collection|box\s*set|pack|1\s*[-–]\s*[2-9])\b.*$/i,
          ''
        )
        .trim();
      if (strippedCollection && strippedCollection !== strippedEdition) {
        addNorm(strippedCollection);
      }
    };

    for (const rawCand of rawCandidates) {
      pushCandidate(rawCand, year);
    }

    return results;
  }

  function extractImageFilename(pathOrUrl) {
    if (!pathOrUrl || typeof pathOrUrl !== 'string') return null;
    const match = pathOrUrl.match(/\/([a-zA-Z0-9]{16,40}\.(?:jpg|jpeg|png|webp))(?:$|\?|\s|["')])/i);
    return match ? match[1].toLowerCase() : null;
  }

  /**
   * Builds fast in-memory lookup maps from the user's PopcornClub library items.
   */
  function buildLookupIndex(items) {
    const index = createEmptyIndex();
    if (!Array.isArray(items)) return index;

    const addTitleVariant = (rawTitle, year, item) => {
      const norm = normalizeTitle(rawTitle);
      if (!norm || norm.length < 2 || IGNORED_TITLES_AND_GENRES.has(norm)) return;

      const variants = expandTitleVariants(norm);

      for (const v of variants) {
        if (year) {
          index.byTitleYear.set(`${v}|${year}`, item);
        }
        const list = index.byTitle.get(v) || [];
        if (!list.includes(item)) {
          list.push(item);
          index.byTitle.set(v, list);
        }
      }
    };

    for (const item of items) {
      if (!item || (!item.isCollected && !item.isWatched && !item.isRequested)) {
        continue;
      }

      if (item.tmdbId && item.type) {
        index.byTmdbKey.set(`${item.type}:${item.tmdbId}`, item);
      }
      if (item.tmdbId) {
        const existing = index.byTmdbId.get(Number(item.tmdbId)) || [];
        existing.push(item);
        index.byTmdbId.set(Number(item.tmdbId), existing);
      }
      if (item.imdbId) {
        index.byImdbId.set(String(item.imdbId).toLowerCase(), item);
      }

      const posterFile = extractImageFilename(item.posterPath);
      if (posterFile) {
        index.byImageFile.set(posterFile, item);
      }
      const backdropFile = extractImageFilename(item.backdropPath);
      if (backdropFile) {
        index.byImageFile.set(backdropFile, item);
      }

      addTitleVariant(item.title, item.year, item);
      if (item.originalTitle) {
        addTitleVariant(item.originalTitle, item.year, item);
      }
    }

    return index;
  }

  /**
   * Matches extracted candidate metadata against the PopcornClub library index.
   */
  function matchCandidate(candidate) {
    if (!candidate) return null;

    // 1. Exact TMDB (type + id) or TMDB ID
    if (candidate.tmdbId) {
      const idNum = Number(candidate.tmdbId);
      if (candidate.mediaType && lookupIndex.byTmdbKey.has(`${candidate.mediaType}:${idNum}`)) {
        return lookupIndex.byTmdbKey.get(`${candidate.mediaType}:${idNum}`);
      }
      const byId = lookupIndex.byTmdbId.get(idNum);
      if (byId && byId.length > 0) {
        return byId[0];
      }
    }

    // 2. Exact IMDb ID
    if (candidate.imdbId) {
      const imdbKey = String(candidate.imdbId).toLowerCase();
      if (lookupIndex.byImdbId.has(imdbKey)) {
        return lookupIndex.byImdbId.get(imdbKey);
      }
      if (!attemptedImdbIds.has(imdbKey)) {
        queueImdbResolution(imdbKey);
      }
    }

    // 3. Exact TMDB Poster/Backdrop image filename
    if (Array.isArray(candidate.imageFiles)) {
      for (const file of candidate.imageFiles) {
        if (lookupIndex.byImageFile.has(file)) {
          return lookupIndex.byImageFile.get(file);
        }
      }
    }

    // 4. Title + Year or Title match
    const titleCandidates = Array.isArray(candidate.titles) ? candidate.titles : [];
    for (const tc of titleCandidates) {
      const title = tc?.title;
      if (!title || title.length < 2 || IGNORED_TITLES_AND_GENRES.has(title)) continue;
      const effectiveYear = tc.year || candidate.year || null;
      const effectiveType = tc.mediaType || candidate.mediaType || null;

      // If strict year is required (e.g. plain text/forum links without an IMDb/TMDB ID),
      // do not match single-word or short titles without a year.
      if (candidate.requireYearForShortTitles && !effectiveYear && !candidate.imdbId && !candidate.tmdbId) {
        const wordCount = title.split(/\s+/).length;
        if (wordCount <= 2 || title.length <= 12) {
          continue;
        }
      }

      const variants = expandTitleVariants(title);

      for (const variant of variants) {
        if (effectiveYear) {
          for (const y of [effectiveYear, effectiveYear - 1, effectiveYear + 1]) {
            const match = lookupIndex.byTitleYear.get(`${variant}|${y}`);
            if (match) {
              if (!effectiveType || match.type === effectiveType) {
                return match;
              }
            }
          }
        }

        const list = lookupIndex.byTitle.get(variant);
        if (list && list.length > 0) {
          if (effectiveType) {
            const typed = list.find(
              i => i.type === effectiveType && (!effectiveYear || !i.year || Math.abs(i.year - effectiveYear) <= 1 || i.type === 'tv')
            );
            if (typed) {
              return typed;
            }
          }
          const compatible = list.find(
            i => !effectiveYear || !i.year || Math.abs(i.year - effectiveYear) <= 1 || (i.type === 'tv' && effectiveYear >= i.year)
          );
          if (compatible) {
            return compatible;
          }
        }
      }
    }

    return null;
  }

  function queueImdbResolution(imdbId) {
    pendingImdbIds.add(imdbId);
    if (imdbResolveTimer) return;
    imdbResolveTimer = setTimeout(async () => {
      imdbResolveTimer = null;
      const batch = [...pendingImdbIds].slice(0, 20);
      batch.forEach(id => {
        pendingImdbIds.delete(id);
        attemptedImdbIds.add(id);
      });
      if (batch.length === 0) return;

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'RESOLVE_IMDB_BATCH',
          payload: { imdbIds: batch }
        });
        if (res?.ok && res.resolved && Object.keys(res.resolved).length > 0) {
          for (const item of Object.values(res.resolved)) {
            currentState.items.push(item);
          }
          lookupIndex = buildLookupIndex(currentState.items);
          scheduleScan();
        }
      } catch (err) {
        // Ignore transient messaging error
      }
    }, 350);
  }

  function getPopcornClubItemUrl(item) {
    const base = (currentState.webUrl || currentState.serverUrl || '').replace(/\/+$/, '');
    if (!base || !item?.tmdbId) return '#';
    const route = item.type === 'tv' ? 'shows' : 'movies';
    return `${base}/${route}/${item.tmdbId}`;
  }

  function getActiveStatuses(item) {
    const { settings } = currentState;
    const statuses = [];
    if (item.isCollected && settings.showCollected !== false) {
      let label = 'Collected';
      let tooltip = `Collected in PopcornClub (${item.title})`;
      if (item.type === 'tv' && item.collectedEpisodesCount > 0) {
        tooltip = `Collected in PopcornClub (${item.collectedEpisodesCount} ep${item.collectedEpisodesCount === 1 ? '' : 's'})`;
      }
      statuses.push({ key: 'collected', label, tooltip });
    }
    if (item.isWatched && settings.showWatched !== false) {
      let label = 'Watched';
      let tooltip = `Watched in PopcornClub (${item.title})`;
      if (item.type === 'tv' && item.watchedEpisodesCount > 0) {
        tooltip = `Watched in PopcornClub (${item.watchedEpisodesCount} ep${item.watchedEpisodesCount === 1 ? '' : 's'})`;
      }
      statuses.push({ key: 'watched', label, tooltip });
    }
    if (item.isRequested && !item.isCollected && settings.showRequested !== false) {
      const statusSuffix = item.requestStatus === 'confirmed' ? ' (Confirmed)' : '';
      statuses.push({
        key: 'requested',
        label: 'Requested',
        tooltip: `Requested in PopcornClub${statusSuffix}`
      });
    }
    return statuses;
  }

  function createBadgeSvgIcon(statusKey) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('class', 'pc-ext-badge-icon');
    svg.setAttribute('aria-hidden', 'true');

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');

    if (statusKey === 'collected') {
      path.setAttribute('d', 'M13.5 4.5L6.5 11.5L2.5 7.5');
    } else if (statusKey === 'watched') {
      path.setAttribute('d', 'M1.5 8C2.8 4.8 5.2 3 8 3C10.8 3 13.2 4.8 14.5 8C13.2 11.2 10.8 13 8 13C5.2 13 2.8 11.2 1.5 8Z');
      const circle = document.createElementNS(svgNS, 'circle');
      circle.setAttribute('cx', '8');
      circle.setAttribute('cy', '8');
      circle.setAttribute('r', '2');
      circle.setAttribute('fill', 'currentColor');
      svg.appendChild(circle);
    } else {
      path.setAttribute('d', 'M8 3.5V8L11 9.5M14 8A6 6 0 1 1 2 8A6 6 0 0 1 14 8Z');
    }

    svg.appendChild(path);
    return svg;
  }

  /**
   * Renders or updates the badge stack on or beside a target DOM element.
   */
  function applyBadgesToTarget(targetEl, item, options = {}) {
    if (!targetEl || !item) return;

    const statuses = getActiveStatuses(item);
    const insertAfter = Boolean(options.afterElement || (options.inline && targetEl.tagName === 'A'));

    let existingContainer = null;
    if (insertAfter) {
      const nextEl = targetEl.nextElementSibling;
      if (nextEl && nextEl.classList?.contains('pc-ext-badge-container')) {
        existingContainer = nextEl;
      }
    } else {
      existingContainer = targetEl.querySelector(':scope > .pc-ext-badge-container');
    }

    if (statuses.length === 0) {
      if (existingContainer) existingContainer.remove();
      return;
    }

    const signature = `${item.type}:${item.tmdbId}:${statuses.map(s => s.key).join(',')}:${currentState.themeConfig?.theme || 'dark'}:${currentState.themeConfig?.accentId || 'blue'}`;
    if (existingContainer && existingContainer.dataset.pcSignature === signature) {
      return;
    }

    if (existingContainer) {
      existingContainer.remove();
    }

    if (!options.inline && !insertAfter) {
      const computedStyle = window.getComputedStyle(targetEl);
      if (computedStyle.position === 'static') {
        targetEl.classList.add('pc-ext-anchor-relative');
      }
      if (computedStyle.display === 'inline') {
        targetEl.classList.add('pc-ext-anchor-inline-block');
      }
    }

    const container = document.createElement(options.inline || insertAfter ? 'span' : 'div');
    container.className = 'pc-ext-badge-container';
    if (options.inline || insertAfter) {
      container.classList.add('pc-ext-inline');
    }
    if (options.position === 'top-right') {
      container.classList.add('pc-ext-pos-top-right');
    }
    container.dataset.pcSignature = signature;

    if (window.PopcornTheme) {
      const { themeName, baseObj, accentObj } = window.PopcornTheme.resolveThemeDetails(
        currentState.themeConfig
      );
      container.dataset.pcTheme = themeName;
      if (accentObj) {
        container.style.setProperty('--pc-accent', accentObj.hex);
        container.style.setProperty('--pc-accent-hover', accentObj.hover);
        container.style.setProperty('--pc-accent-rgb', accentObj.rgb);
        const brightHexes = new Set(['#00ffff', '#fffc00', '#00ff66', '#33ff00', '#ffb000', '#00f0ff', '#e0e0e0']);
        container.style.setProperty(
          '--pc-text-on-accent',
          accentObj.textOnAccent || (brightHexes.has(accentObj.hex) ? '#000000' : '#ffffff')
        );
      }
      if (baseObj?.bg) {
        container.style.setProperty('--pc-bg-dark', baseObj.bg);
      }
    }

    const itemUrl = getPopcornClubItemUrl(item);

    for (const st of statuses) {
      const badge = document.createElement('a');
      badge.className = `pc-ext-badge pc-ext-badge--${st.key}`;
      badge.href = itemUrl;
      badge.target = '_blank';
      badge.rel = 'noopener noreferrer';
      badge.title = `${st.tooltip} — Click to open in PopcornClub`;

      badge.addEventListener('click', (e) => {
        e.stopPropagation();
      });

      badge.appendChild(createBadgeSvgIcon(st.key));
      const textSpan = document.createElement('span');
      textSpan.textContent = st.label;
      badge.appendChild(textSpan);

      container.appendChild(badge);
    }

    if (insertAfter) {
      targetEl.insertAdjacentElement('afterend', container);
    } else {
      targetEl.appendChild(container);
    }
  }

  function clearAllBadges() {
    const containers = document.querySelectorAll('.pc-ext-badge-container');
    containers.forEach(el => el.remove());
  }

  // =========================================================================
  // Site-Specific & Universal Card / Carousel / Forum Collectors
  // =========================================================================

  function isPosterSizedImage(img) {
    if (!img || img.closest('.pc-ext-badge-container')) return false;
    const rect = img.getBoundingClientRect();
    const w = rect.width || img.naturalWidth || parseInt(img.getAttribute('width') || '0', 10);
    const h = rect.height || img.naturalHeight || parseInt(img.getAttribute('height') || '0', 10);
    if ((w > 0 && w < 55) || (h > 0 && h < 55)) return false;
    if (w > 0 && h > 0 && w / h > 3.2) return false;
    return true;
  }

  function countPosterImages(containerEl) {
    if (!containerEl) return 0;
    const imgs = containerEl.querySelectorAll('img');
    let count = 0;
    for (const img of imgs) {
      if (isPosterSizedImage(img)) count++;
    }
    return count;
  }

  function findOuterCardForImage(img) {
    let current = img;
    let bestCard = img.parentElement || img;

    for (let depth = 0; depth < 6; depth++) {
      const parent = current.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) {
        break;
      }
      const tag = parent.tagName;
      if (tag === 'MAIN' || tag === 'SECTION' || tag === 'HEADER' || tag === 'FOOTER') {
        break;
      }

      const posterCount = countPosterImages(parent);
      if (posterCount > 1) {
        break;
      }

      const rect = parent.getBoundingClientRect();
      if (rect.width > 550 && depth > 1) {
        break;
      }

      bestCard = parent;
      current = parent;
    }

    return bestCard;
  }

  /**
   * Finds the enclosing forum row container for a topic title link on phpBB / best-movies.info.
   * Walks up from the title link until it reaches the row element that holds that single topic
   * (e.g. li.row, tr, dl, or a custom topic row div).
   */
  function findForumRowContainer(titleLink) {
    const standardRow = titleLink.closest('li.row, tr, dl.row-item, .search.post, .topic-row');
    if (standardRow) return standardRow;

    let current = titleLink;
    for (let depth = 0; depth < 6; depth++) {
      const parent = current.parentElement;
      if (!parent || parent === document.body) break;
      const topicLinksInParent = parent.querySelectorAll('a.topictitle').length;
      if (topicLinksInParent > 1) {
        return current;
      }
      current = parent;
    }
    return titleLink.parentElement || titleLink;
  }

  function collectImageFilesFromElement(root) {
    const files = [];
    const imgs = root.tagName === 'IMG' ? [root] : root.querySelectorAll('img');
    for (const img of imgs) {
      const sources = [
        img.currentSrc,
        img.src,
        img.getAttribute('data-src'),
        img.getAttribute('data-lazy'),
        img.getAttribute('data-original'),
        img.getAttribute('srcset')
      ];
      for (const s of sources) {
        const f = extractImageFilename(s);
        if (f && !files.includes(f)) files.push(f);
      }
    }

    const bgEls = [root, ...root.querySelectorAll('[style*="background"]')];
    for (const el of bgEls) {
      const bg = el.style?.backgroundImage || window.getComputedStyle(el).backgroundImage || '';
      const f = extractImageFilename(bg);
      if (f && !files.includes(f)) files.push(f);
    }
    return files;
  }

  /**
   * 1. TMDB (themoviedb.org) Collector
   */
  function collectTmdbTargets() {
    const operations = [];
    const processedTargets = new Set();

    const pathMatch = location.pathname.match(/^\/(movie|tv)\/(\d+)/);
    if (pathMatch) {
      const mediaType = pathMatch[1];
      const tmdbId = parseInt(pathMatch[2], 10);
      const item = matchCandidate({ mediaType, tmdbId });
      if (item) {
        const headerTitle =
          document.querySelector('section.inner_content .header .title h2') ||
          document.querySelector('.header_poster_wrapper .title h2');
        if (headerTitle && !processedTargets.has(headerTitle)) {
          processedTargets.add(headerTitle);
          operations.push({ targetEl: headerTitle, item, options: { inline: true } });
        }

        const mainPoster =
          document.querySelector('.poster_wrapper .poster') ||
          document.querySelector('div.image_content.backdrop');
        if (mainPoster && !processedTargets.has(mainPoster)) {
          processedTargets.add(mainPoster);
          operations.push({ targetEl: mainPoster, item, options: {} });
        }
      }
    }

    const links = document.querySelectorAll('a[href^="/movie/"], a[href^="/tv/"]');
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      const m = href.match(/^\/(movie|tv)\/(\d+)(?:[-/?#]|$)/);
      if (!m) continue;

      const mediaType = m[1];
      const tmdbId = parseInt(m[2], 10);

      const card =
        link.closest('.card, .item, div.poster, .search_result, .media_items > div') ||
        link.parentElement;
      if (!card) continue;

      const posterTarget =
        card.querySelector('.image, .poster, .wrapper') ||
        (link.querySelector('img') ? link : null);
      if (!posterTarget || processedTargets.has(posterTarget)) continue;

      processedTargets.add(posterTarget);
      const item = matchCandidate({ mediaType, tmdbId });
      if (item) {
        operations.push({ targetEl: posterTarget, item, options: {} });
      }
    }

    return operations;
  }

  /**
   * 2. IMDb (imdb.com) Collector
   */
  function collectImdbTargets() {
    const operations = [];
    const processedTargets = new Set();

    const pathMatch = location.pathname.match(/^\/title\/(tt\d{5,12})/i);
    if (pathMatch) {
      const imdbId = pathMatch[1].toLowerCase();
      const heroTitleEl =
        document.querySelector('[data-testid="hero__pageTitle"]') ||
        document.querySelector('h1[data-testid="hero-title-block__title"]') ||
        document.querySelector('h1');

      const titles = [];
      if (heroTitleEl) {
        titles.push(...parseMediaTitleCandidates(heroTitleEl.textContent));
      }
      if (document.title) {
        const docCleaned = document.title.replace(/\s*-\s*IMDb.*$/i, '');
        titles.push(...parseMediaTitleCandidates(docCleaned));
      }

      const item = matchCandidate({ imdbId, titles });
      if (item) {
        if (heroTitleEl && !processedTargets.has(heroTitleEl)) {
          processedTargets.add(heroTitleEl);
          operations.push({ targetEl: heroTitleEl, item, options: { inline: true } });
        }
        const heroPoster = document.querySelector('[data-testid="hero-media__poster"]');
        if (heroPoster && !processedTargets.has(heroPoster)) {
          processedTargets.add(heroPoster);
          operations.push({
            targetEl: heroPoster,
            item,
            options: { position: 'top-right' }
          });
        }
      }
    }

    const cardSelectors = [
      '.ipc-poster-card',
      '.ipc-slate-card',
      '.ipc-media-card',
      '.ipc-metadata-list-summary-item',
      '.lister-item',
      '[data-testid="poster-card"]',
      '[data-testid^="shoveler-items-container"] > *'
    ].join(', ');

    const cards = document.querySelectorAll(cardSelectors);
    for (const card of cards) {
      const titleLink = card.querySelector('a[href*="/title/tt"]');
      if (!titleLink) continue;

      const href = titleLink.getAttribute('href') || '';
      const ttMatch = href.match(/\/title\/(tt\d{5,12})/i);
      if (!ttMatch) continue;

      const imdbId = ttMatch[1].toLowerCase();
      const posterTarget =
        card.querySelector('.ipc-poster, .ipc-slate, .ipc-media, .lister-item-image') ||
        card;
      if (processedTargets.has(posterTarget)) continue;
      processedTargets.add(posterTarget);

      const titles = [];
      const titleEls = card.querySelectorAll(
        '[data-testid="title"], .ipc-poster-card__title, .ipc-title__text, h3 a, img[alt]'
      );
      for (const el of titleEls) {
        const raw = el.tagName === 'IMG' ? el.getAttribute('alt') : el.textContent;
        titles.push(...parseMediaTitleCandidates(raw));
      }

      let year = null;
      const metaSpans = card.querySelectorAll(
        '.ipc-title-metadata-item, .lister-item-year, [class*="metadata"] span'
      );
      for (const span of metaSpans) {
        const ym = span.textContent.match(/\b(19\d{2}|20\d{2})\b/);
        if (ym) {
          year = parseInt(ym[1], 10);
          break;
        }
      }

      const item = matchCandidate({ imdbId, titles, year });
      if (item) {
        operations.push({
          targetEl: posterTarget,
          item,
          options: { position: 'top-right' }
        });
      }
    }

    return operations;
  }

  /**
   * Extracts candidate metadata from a compact carousel/grid card on best-movies.info.
   */
  function extractCandidateFromCardElement(cardEl) {
    let tmdbId =
      cardEl.getAttribute('data-tmdb-id') ||
      cardEl.getAttribute('data-tmdb') ||
      cardEl.getAttribute('data-movie-id') ||
      cardEl.getAttribute('data-id') ||
      null;
    let mediaType =
      cardEl.getAttribute('data-media-type') ||
      cardEl.getAttribute('data-type') ||
      null;
    let imdbId =
      cardEl.getAttribute('data-imdb-id') ||
      cardEl.getAttribute('data-imdb') ||
      null;

    for (const child of cardEl.querySelectorAll('[data-tmdb-id], [data-tmdb], [data-imdb-id], [data-imdb], [data-title], [data-name], [data-id]')) {
      if (!tmdbId) {
        tmdbId = child.getAttribute('data-tmdb-id') || child.getAttribute('data-tmdb') || null;
      }
      if (!imdbId) {
        imdbId = child.getAttribute('data-imdb-id') || child.getAttribute('data-imdb') || null;
      }
      if (!mediaType) {
        mediaType = child.getAttribute('data-media-type') || child.getAttribute('data-type') || null;
      }
    }

    if (mediaType) {
      mediaType = mediaType.toLowerCase().includes('tv') || mediaType.toLowerCase().includes('show') || mediaType.toLowerCase().includes('serie')
        ? 'tv'
        : 'movie';
    }

    const titles = [];
    const seenTitleKeys = new Set();
    const addRawTitle = (raw, explicitYear = null) => {
      if (!raw || typeof raw !== 'string') return;
      const parsedList = parseMediaTitleCandidates(raw);
      for (const parsed of parsedList) {
        if (parsed.title && parsed.title.length >= 2 && !IGNORED_TITLES_AND_GENRES.has(parsed.title)) {
          const effYear = explicitYear || parsed.year || null;
          const key = `${parsed.title}|${effYear || ''}`;
          if (!seenTitleKeys.has(key)) {
            seenTitleKeys.add(key);
            titles.push({
              title: parsed.title,
              year: effYear,
              mediaType: parsed.mediaType || null
            });
          }
        }
      }
    };

    addRawTitle(
      cardEl.getAttribute('data-title') ||
      cardEl.getAttribute('data-name') ||
      cardEl.getAttribute('title') ||
      cardEl.getAttribute('aria-label')
    );

    const imgs = cardEl.tagName === 'IMG' ? [cardEl] : cardEl.querySelectorAll('img');
    for (const img of imgs) {
      addRawTitle(img.getAttribute('alt'));
      addRawTitle(img.getAttribute('title'));
    }

    const titleSelectors = [
      'a.topictitle',
      '[class*="title"]',
      '[class*="name"]',
      '[class*="caption"]',
      '[class*="heading"]',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'figcaption',
      'strong',
      'b'
    ].join(', ');

    for (const el of cardEl.querySelectorAll(titleSelectors)) {
      if (el.closest('.pc-ext-badge-container')) continue;
      if (el.children.length > 2) continue;
      const txt = el.textContent?.trim();
      if (txt && txt.length >= 2 && txt.length <= 160 && !/^\d+(\.\d+)?$/.test(txt)) {
        addRawTitle(txt);
      }
    }

    const parentLink = cardEl.closest('a[href]');
    const links = [
      ...(cardEl.tagName === 'A' ? [cardEl] : []),
      ...(parentLink ? [parentLink] : []),
      ...cardEl.querySelectorAll('a[href]')
    ];

    for (const a of links) {
      if (a.closest('.pc-ext-badge-container')) continue;
      const href = a.getAttribute('href') || '';
      if (!imdbId) {
        const ttMatch = href.match(/\b(tt\d{5,12})\b/i);
        if (ttMatch) imdbId = ttMatch[1].toLowerCase();
      }
      if (!tmdbId) {
        const tmdbUrlMatch = href.match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
        if (tmdbUrlMatch) {
          mediaType = tmdbUrlMatch[1].toLowerCase();
          tmdbId = parseInt(tmdbUrlMatch[2], 10);
        }
      }

      addRawTitle(a.getAttribute('title'));
      addRawTitle(a.getAttribute('aria-label'));
      if (a.children.length <= 1 && a.textContent && a.textContent.trim().length <= 140) {
        addRawTitle(a.textContent);
      }
    }

    let cardYear = null;
    const yearEl = cardEl.querySelector('[class*="year"], [class*="date"], [class*="release"], time');
    if (yearEl) {
      const ym = yearEl.textContent.match(/\b(19\d{2}|20\d{2})\b/);
      if (ym) cardYear = parseInt(ym[1], 10);
    }

    const imageFiles = collectImageFilesFromElement(cardEl);

    return {
      tmdbId,
      mediaType,
      imdbId,
      imageFiles,
      titles,
      year: cardYear
    };
  }

  /**
   * 3. best-movies.info / bestmovies.info Collector:
   *  - Part 1: Forum Topic Rows & Search Result Rows (`a.topictitle`, `.search h3 a`) ->
   *            places ONE clean inline badge set on the title line (after the IMDb icon if adjacent,
   *            or after `a.topictitle`) and marks the entire row as handled so thumbnails,
   *            IMDb icons, and GENRE/STARS links inside that row never get duplicate/false badges.
   *  - Part 2: Homepage Carousels & Compact Poster Cards (outside of already-handled forum rows) ->
   *            places ONE overlay badge stack on the poster image container.
   *  - Part 3: Topic Detail Page Heading (`viewtopic.php`) & Collection post links.
   */
  function collectBestMoviesTargets() {
    const operations = [];
    const processedElements = new Set();
    const handledRowContainers = [];

    const isInsideHandledContainer = (el) => {
      for (const container of handledRowContainers) {
        if (container === el || container.contains(el)) return true;
      }
      return false;
    };

    // =====================================================================
    // Part 1: Forum Topic Rows & Search Result Rows (viewforum.php, search.php)
    // =====================================================================
    const primaryTopicLinks = document.querySelectorAll(
      'a.topictitle, .search.post h3 a, .postbody h3 a'
    );

    for (const titleLink of primaryTopicLinks) {
      if (processedElements.has(titleLink) || titleLink.closest('.pc-ext-badge-container')) continue;
      if (titleLink.closest('.pagination, .lastpost, .postprofile, .back2top, .searchresults')) continue;

      const rawText = (titleLink.textContent || '').replace(/\s+/g, ' ').trim();
      if (!rawText || rawText.length < 2 || IGNORED_LINK_TEXT_RE.test(rawText)) continue;

      const rowContainer = findForumRowContainer(titleLink);
      handledRowContainers.push(rowContainer);
      processedElements.add(titleLink);

      const titles = [
        ...parseMediaTitleCandidates(rawText),
        ...parseMediaTitleCandidates(titleLink.getAttribute('title') || '')
      ];

      let imdbId = null;
      let tmdbId = null;
      let mediaType = null;
      let adjacentImdbLink = null;

      if (rowContainer) {
        const imdbLink = rowContainer.querySelector('a[href*="imdb.com/title/tt"]');
        if (imdbLink) {
          const m = (imdbLink.getAttribute('href') || '').match(/\b(tt\d{5,12})\b/i);
          if (m) imdbId = m[1].toLowerCase();

          // Check if the [IMDb] icon link is right next to the topic title on the same line
          const titleRect = titleLink.getBoundingClientRect();
          const imdbRect = imdbLink.getBoundingClientRect();
          if (
            imdbLink.parentElement === titleLink.parentElement ||
            (titleRect.height > 0 && imdbRect.height > 0 && Math.abs(imdbRect.top - titleRect.top) < 24)
          ) {
            adjacentImdbLink = imdbLink;
          }
        }

        const tmdbLink = rowContainer.querySelector('a[href*="themoviedb.org/"]');
        if (tmdbLink) {
          const m = (tmdbLink.getAttribute('href') || '').match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
          if (m) {
            mediaType = m[1].toLowerCase();
            tmdbId = parseInt(m[2], 10);
          }
        }
      }

      const item = matchCandidate({
        tmdbId,
        mediaType,
        imdbId,
        titles,
        requireYearForShortTitles: true
      });

      if (!item) continue;

      // Place the single inline badge set right after the adjacent [IMDb] button (if present on the title line),
      // or right after the topic title link so the title + [IMDb] stay neatly together.
      const badgeAnchor = adjacentImdbLink || titleLink;
      processedElements.add(badgeAnchor);

      operations.push({
        targetEl: badgeAnchor,
        item,
        options: { inline: true, afterElement: true }
      });
    }

    // =====================================================================
    // Part 2: Homepage Carousels & Poster Cards (outside of handled forum rows)
    // =====================================================================
    const candidateCards = [];
    const seenCardSet = new Set();

    const addCandidateCard = (el) => {
      if (!el || seenCardSet.has(el) || el.closest('.pc-ext-badge-container')) return;
      if (isInsideHandledContainer(el)) return;
      if (
        el.classList?.contains('postbody') ||
        el.classList?.contains('content') ||
        el.classList?.contains('post') ||
        el.classList?.contains('row') ||
        el.querySelector('a.topictitle')
      ) {
        return;
      }
      seenCardSet.add(el);
      candidateCards.push(el);
    };

    const allImages = document.querySelectorAll('img');
    for (const img of allImages) {
      if (!isPosterSizedImage(img)) continue;
      if (isInsideHandledContainer(img)) continue;
      if (img.closest('.postprofile, .signature, .avatar-container, header, #page-header')) continue;
      const outerCard = findOuterCardForImage(img);
      addCandidateCard(outerCard);
    }

    const cardSelectors = [
      '.carousel-item',
      '.swiper-slide',
      '.slick-slide',
      '.owl-item',
      '.splide__slide',
      '.glide__slide',
      '.flickity-slider > *',
      '[class*="carousel"] [class*="item"]',
      '[class*="carousel"] [class*="slide"]',
      '[class*="carousel"] [class*="card"]',
      '[class*="slider"] [class*="item"]',
      '[class*="slider"] [class*="slide"]',
      '[class*="slider"] [class*="card"]',
      '[class*="movie-card"]',
      '[class*="movie-item"]',
      '[class*="movie-box"]',
      '[class*="browse-movie"]',
      '[class*="film-card"]',
      '[class*="show-card"]',
      '[class*="media-card"]',
      '[class*="poster-card"]'
    ].join(', ');

    for (const el of document.querySelectorAll(cardSelectors)) {
      if (countPosterImages(el) <= 2) {
        addCandidateCard(el);
      }
    }

    for (const card of candidateCards) {
      if (isInsideHandledContainer(card)) continue;
      const candidate = extractCandidateFromCardElement(card);
      candidate.requireYearForShortTitles = true;
      const item = matchCandidate(candidate);
      if (!item) continue;

      const posterImg = [...card.querySelectorAll('img')].find(isPosterSizedImage);
      let posterTarget = null;

      if (posterImg && posterImg.parentElement) {
        posterTarget = posterImg.parentElement;
        const parentRect = posterTarget.getBoundingClientRect();
        if (parentRect.height < 30 && posterTarget.parentElement && posterTarget.parentElement !== document.body) {
          posterTarget = posterTarget.parentElement;
        }
      } else {
        posterTarget =
          card.querySelector('[class*="poster"], [class*="thumb"], [class*="image"], [class*="cover"]') ||
          card;
      }

      if (!posterTarget || processedElements.has(posterTarget)) continue;
      processedElements.add(posterTarget);
      handledRowContainers.push(card);

      operations.push({
        targetEl: posterTarget,
        item,
        options: {}
      });
    }

    // =====================================================================
    // Part 3: Topic Detail Page Heading (viewtopic.php) & Collection Post Links
    // =====================================================================
    if (location.pathname.includes('viewtopic.php')) {
      const topicHeading = document.querySelector('h2.topic-title, h1.topic-title, .topic-title');
      if (topicHeading && !processedElements.has(topicHeading)) {
        const headingLink = topicHeading.querySelector('a') || topicHeading;
        const titles = parseMediaTitleCandidates(headingLink.textContent);

        let firstPostImdb = null;
        let firstPostTmdb = null;
        let firstPostType = null;
        const firstPost = document.querySelector('.postbody .content, .postbody');
        if (firstPost) {
          const imdbEl = firstPost.querySelector('a[href*="imdb.com/title/tt"]');
          const mImdb = imdbEl?.getAttribute('href')?.match(/\b(tt\d{5,12})\b/i);
          if (mImdb) firstPostImdb = mImdb[1].toLowerCase();

          const tmdbEl = firstPost.querySelector('a[href*="themoviedb.org/"]');
          const mTmdb = tmdbEl?.getAttribute('href')?.match(/themoviedb\.org\/(movie|tv)\/(\d+)/i);
          if (mTmdb) {
            firstPostType = mTmdb[1].toLowerCase();
            firstPostTmdb = parseInt(mTmdb[2], 10);
          }
        }

        const item = matchCandidate({
          tmdbId: firstPostTmdb,
          mediaType: firstPostType,
          imdbId: firstPostImdb,
          titles
        });

        if (item) {
          processedElements.add(topicHeading);
          processedElements.add(headingLink);
          operations.push({
            targetEl: headingLink,
            item,
            options: {
              inline: true,
              afterElement: headingLink.tagName === 'A'
            }
          });
        }
      }

      // Links to other movie/show topics inside a collection thread post body
      const postTopicLinks = document.querySelectorAll('.postbody .content a[href*="viewtopic.php"]');
      for (const link of postTopicLinks) {
        if (processedElements.has(link) || isInsideHandledContainer(link)) continue;
        const rawText = (link.textContent || '').replace(/\s+/g, ' ').trim();
        // Require a 4-digit year in post-body links so normal discussion links aren't matched
        if (!rawText || rawText.length < 4 || !/\b(19\d{2}|20\d{2})\b/.test(rawText)) continue;

        const titles = parseMediaTitleCandidates(rawText);
        const item = matchCandidate({ titles, requireYearForShortTitles: true });
        if (!item) continue;

        processedElements.add(link);
        operations.push({
          targetEl: link,
          item,
          options: { inline: true, afterElement: true }
        });
      }
    }

    return operations;
  }

  /**
   * Builds a diagnostic summary of detected elements on the current page for debugging.
   */
  function getPageDiagnostics() {
    const allImages = [...document.querySelectorAll('img')];
    const posterImages = allImages.filter(isPosterSizedImage);
    const topicLinks = [...document.querySelectorAll('a.topictitle')];

    const sampleTopicLinks = [];
    for (const a of topicLinks.slice(0, 12)) {
      const rawText = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const titles = parseMediaTitleCandidates(rawText);
      const matched = matchCandidate({ titles, requireYearForShortTitles: true });
      sampleTopicLinks.push({
        text: rawText,
        href: a.getAttribute('href'),
        parsedCandidates: titles,
        matchedItem: matched ? { title: matched.title, year: matched.year, tmdbId: matched.tmdbId, type: matched.type } : null
      });
    }

    return {
      url: location.href,
      hostname: location.hostname,
      libraryItemsLoaded: currentState.items?.length || 0,
      totalImagesOnPage: allImages.length,
      posterImagesDetected: posterImages.length,
      topicLinksDetected: topicLinks.length,
      sampleTopicLinks
    };
  }

  /**
   * Runs a full scan of the current page and applies badges in non-blocking batches
   * using requestAnimationFrame + scheduler.yield() (per Chrome Extensions MV3 rules).
   */
  async function runPageScan() {
    if (isScanning) {
      rescanRequested = true;
      return;
    }

    if (
      !currentState.connected ||
      !currentState.settings?.enabled ||
      !Array.isArray(currentState.items) ||
      currentState.items.length === 0
    ) {
      clearAllBadges();
      return;
    }

    isScanning = true;
    try {
      const host = location.hostname.toLowerCase();
      let operations = [];

      if (host.includes('themoviedb.org')) {
        operations = collectTmdbTargets();
      } else if (host.includes('imdb.com')) {
        operations = collectImdbTargets();
      } else {
        operations = collectBestMoviesTargets();
      }

      for (let i = 0; i < operations.length; i += BATCH_SIZE) {
        const batch = operations.slice(i, i + BATCH_SIZE);
        await new Promise((resolve) => {
          requestAnimationFrame(() => {
            for (const op of batch) {
              applyBadgesToTarget(op.targetEl, op.item, op.options);
            }
            resolve();
          });
        });

        if (globalThis.scheduler?.yield) {
          await globalThis.scheduler.yield();
        }
      }
    } finally {
      isScanning = false;
      if (rescanRequested) {
        rescanRequested = false;
        scheduleScan();
      }
    }
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      runPageScan();
    }, 180);
  }

  async function init() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_LIBRARY_DATA' });
      if (response?.ok && response.state) {
        currentState = response.state;
        lookupIndex = buildLookupIndex(currentState.items);
        await runPageScan();
      }
    } catch (err) {
      // Background worker may still be waking up
    }

    const observer = new MutationObserver((mutations) => {
      let hasRelevantChange = false;
      for (const m of mutations) {
        if (m.target?.closest?.('.pc-ext-badge-container')) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && !node.classList?.contains('pc-ext-badge-container')) {
            hasRelevantChange = true;
            break;
          }
        }
        if (hasRelevantChange) break;
      }
      if (hasRelevantChange) {
        scheduleScan();
      }
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true
      });
    }

    document.addEventListener(
      'load',
      (e) => {
        if (e.target && e.target.tagName === 'IMG') {
          scheduleScan();
        }
      },
      true
    );
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'LIBRARY_UPDATED' && message.payload) {
      currentState = message.payload;
      lookupIndex = buildLookupIndex(currentState.items);
      clearAllBadges();
      scheduleScan();
      sendResponse({ ok: true });
    } else if (message?.type === 'RESCAN_PAGE') {
      scheduleScan();
      sendResponse({ ok: true });
    } else if (message?.type === 'GET_PAGE_DIAGNOSTICS') {
      sendResponse({ ok: true, diagnostics: getPageDiagnostics() });
    }
    return true;
  });

  init();
})();
