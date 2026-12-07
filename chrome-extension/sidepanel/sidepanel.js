'use strict';

const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/w154';

// Header & Top-level Tabs
const rulesBtn = document.getElementById('sp-rules-btn');
const refreshBtn = document.getElementById('sp-refresh-btn');

const tabRecentBtn = document.getElementById('tab-recent-btn');
const tabRequestedBtn = document.getElementById('tab-requested-btn');
const tabLinksBtn = document.getElementById('tab-links-btn');
const tabRecentCountEl = document.getElementById('tab-recent-count');
const tabRequestedCountEl = document.getElementById('tab-requested-count');
const tabLinksCountEl = document.getElementById('tab-links-count');

// Sub-controls
const collectControlsEl = document.getElementById('sp-collect-controls');
const linksControlsEl = document.getElementById('sp-links-controls');

const filterBtns = Array.from(document.querySelectorAll('.sp-filter-pill[data-filter]'));
const autoSubmitToggle = document.getElementById('sp-autosubmit-toggle');
const toastEl = document.getElementById('sp-toast');

// Past 7 Days / Requested View Elements
const collectViewEl = document.getElementById('sp-collect-view');
const loadingEl = document.getElementById('sp-loading');
const disconnectedEl = document.getElementById('sp-disconnected');
const emptyEl = document.getElementById('sp-empty');
const emptyDescEl = document.getElementById('sp-empty-desc');
const listEl = document.getElementById('sp-list');

// LinkFinder View Elements
const linksViewEl = document.getElementById('sp-links-view');
const lfStatusDotEl = document.getElementById('lf-status-dot');
const lfCurrentHostEl = document.getElementById('lf-current-host');
const lfToggleFiltersBtn = document.getElementById('lf-toggle-filters-btn');
const lfActiveFilterDot = document.getElementById('lf-active-filter-dot');
const lfFilterPanel = document.getElementById('lf-filter-panel');
const lfResetFiltersBtn = document.getElementById('lf-reset-filters-btn');
const lfFilter10BitBtn = document.getElementById('lf-filter-10bit');
const lfFilterHdrBtn = document.getElementById('lf-filter-hdr');
const lfFilterHideArchivesBtn = document.getElementById('lf-filter-hide-archives');

const lfResultsHeader = document.getElementById('lf-results-header');
const lfFoundCountEl = document.getElementById('lf-found-count');
const lfCopyAllBtn = document.getElementById('lf-copy-all-btn');

const lfEmptyState = document.getElementById('lf-empty-state');
const lfEmptyTitle = document.getElementById('lf-empty-title');
const lfEmptyDesc = document.getElementById('lf-empty-desc');
const lfEmptyRulesBtn = document.getElementById('lf-empty-rules-btn');
const lfLinksList = document.getElementById('lf-links-list');

// State
let recentItems = [];
let requestedItems = [];
let webUrl = '';
let viewSource = 'recent'; // 'recent' | 'requested' | 'links'
let lastListViewSource = 'recent'; // 'recent' | 'requested'
let autoSwitchedToLinks = false;
let mediaFilter = 'all'; // 'all' | 'tv' | 'movie'
let autoSubmit = false;
let activeThemeConfig = { theme: 'dark', baseId: 'slate', accentId: 'blue' };
let toastTimer = null;

// URL of the tab at the moment the user initiated a new search, so we don't rescan the old page
let ignoredSourceUrl = null;
let scanSeq = 0;
let currentWindowId = null;

// LinkFinder State
let currentGroupedLinks = [];
let currentVisibleUrls = [];

const defaultFilters = () => ({
  res: { '4k': true, '1080p': true, '720p': true, 'sd': true },
  codec: { x265: true, x264: true, other: true },
  only10Bit: false,
  onlyHdr: false,
  hideArchives: false
});

let qualityFilters = defaultFilters();

function showToast(message, variant = 'success') {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (!message) {
    toastEl.hidden = true;
    toastEl.textContent = '';
    return;
  }
  toastEl.textContent = message;
  toastEl.className = `sp-toast sp-toast--${variant}`;
  toastEl.hidden = false;
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 3000);
}

function formatDayHeader(dateStr) {
  if (!dateStr) return 'Recent';
  const todayStr = new Date().toISOString().split('T')[0];
  const yesterdayObj = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const yesterdayStr = yesterdayObj.toISOString().split('T')[0];

  const parsed = new Date(`${dateStr}T12:00:00Z`);
  const formatted = Number.isNaN(parsed.getTime())
    ? dateStr
    : parsed.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric'
      });

  if (dateStr === todayStr) return `Today — ${formatted}`;
  if (dateStr === yesterdayStr) return `Yesterday — ${formatted}`;
  return formatted;
}

function formatReleaseDateShort(dateStr) {
  if (!dateStr) return 'TBA';
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

/**
 * Self-contained function serialized and executed inside the active webpage tab
 * via chrome.scripting.executeScript to locate and populate the page's search bar.
 */
function fillSearchInputOnActivePage(queryText, shouldAutoSubmit, accentHex, accentRgb) {
  const EXCLUDED_INPUT_TYPES = new Set([
    'hidden',
    'submit',
    'button',
    'reset',
    'checkbox',
    'radio',
    'file',
    'image',
    'password',
    'email',
    'number',
    'date',
    'time',
    'color',
    'range'
  ]);

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 20 && rect.height > 10;
  }

  function collectCandidateInputs(root) {
    const results = [];
    const elements = root.querySelectorAll('input, textarea');
    for (const el of elements) {
      results.push(el);
    }
    const allNodes = root.querySelectorAll('*');
    for (const node of allNodes) {
      if (node.shadowRoot) {
        results.push(...collectCandidateInputs(node.shadowRoot));
      }
    }
    return results;
  }

  function scoreSearchInput(el) {
    if (!el || el.disabled || el.readOnly) return -1;

    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || 'text').toLowerCase().trim();
    if (tag === 'input' && EXCLUDED_INPUT_TYPES.has(type)) {
      return -1;
    }

    const name = (el.getAttribute('name') || '').toLowerCase();
    const id = (el.getAttribute('id') || '').toLowerCase();
    const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
    const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
    const title = (el.getAttribute('title') || '').toLowerCase();
    const className = (typeof el.className === 'string' ? el.className : '').toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();

    const combinedMeta = `${name} ${id} ${placeholder} ${ariaLabel} ${title} ${className}`;
    if (/\b(user|username|login|email|pass|password|comment|reply|subject|recipient|coupon)\b/.test(combinedMeta)) {
      if (!combinedMeta.includes('search') && name !== 'keywords' && name !== 'q') {
        return -1;
      }
    }

    let score = 0;

    if (type === 'search') score += 65;
    if (role === 'searchbox' || role === 'combobox') score += 35;

    const exactSearchNames = new Set([
      'q',
      'query',
      'keywords',
      'search',
      's',
      'search_query',
      'term',
      'search_keywords',
      'k',
      'find'
    ]);
    if (exactSearchNames.has(name)) {
      score += 60;
    } else if (name.includes('search') || name.includes('keyword') || name.includes('query')) {
      score += 40;
    }

    if (id === 'keywords' || id === 'search' || id === 'search-input' || id === 'inner_search_v4') {
      score += 55;
    } else if (id.includes('search') || id.includes('keyword') || id.includes('query')) {
      score += 35;
    }

    if (placeholder.includes('search') || placeholder.includes('find') || placeholder.includes('keyword')) {
      score += 45;
    }
    if (ariaLabel.includes('search') || title.includes('search')) {
      score += 40;
    }
    if (className.includes('search')) {
      score += 25;
    }

    const form = el.closest('form');
    if (form) {
      const action = (form.getAttribute('action') || '').toLowerCase();
      const formRole = (form.getAttribute('role') || '').toLowerCase();
      const formId = (form.getAttribute('id') || '').toLowerCase();
      const formClass = (typeof form.className === 'string' ? form.className : '').toLowerCase();

      if (formRole === 'search') score += 45;
      if (action.includes('search') || action.includes('find')) score += 45;
      if (formId.includes('search') || formClass.includes('search')) score += 30;
    }

    if (el.closest('[role="search"], #search-box, .search-box, .searchbar, .search-bar, header, nav')) {
      score += 20;
    }

    if (score <= 0) {
      return -1;
    }

    if (isElementVisible(el)) {
      score += 50;
      const rect = el.getBoundingClientRect();
      if (rect.top >= 0 && rect.top < 350) {
        score += 15;
      }
    } else {
      score -= 40;
    }

    return score;
  }

  const allInputs = collectCandidateInputs(document);
  let bestInput = null;
  let bestScore = -1;

  for (const candidate of allInputs) {
    const s = scoreSearchInput(candidate);
    if (s > bestScore) {
      bestScore = s;
      bestInput = candidate;
    }
  }

  if (!bestInput) {
    return {
      ok: false,
      error: 'No search bar was found on the current webpage.'
    };
  }

  try {
    bestInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    // Ignore
  }

  bestInput.focus();

  const proto = bestInput.tagName.toLowerCase() === 'textarea'
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype;
  const nativeValueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;

  if (nativeValueSetter) {
    nativeValueSetter.call(bestInput, queryText);
  } else {
    bestInput.value = queryText;
  }

  bestInput.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
  bestInput.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
  bestInput.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));

  const prevOutline = bestInput.style.outline;
  const prevOutlineOffset = bestInput.style.outlineOffset;
  const prevBoxShadow = bestInput.style.boxShadow;
  const prevTransition = bestInput.style.transition;

  bestInput.style.transition = 'box-shadow 0.2s ease, outline 0.2s ease';
  bestInput.style.outline = `2px solid ${accentHex || '#3b82f6'}`;
  bestInput.style.outlineOffset = '2px';
  bestInput.style.boxShadow = `0 0 0 5px rgba(${accentRgb || '59, 130, 246'}, 0.35)`;

  setTimeout(() => {
    bestInput.style.outline = prevOutline;
    bestInput.style.outlineOffset = prevOutlineOffset;
    bestInput.style.boxShadow = prevBoxShadow;
    bestInput.style.transition = prevTransition;
  }, 1800);

  try {
    const len = queryText.length;
    bestInput.setSelectionRange(len, len);
  } catch (err) {
    // Ignore
  }

  let submitted = false;
  if (shouldAutoSubmit) {
    const form = bestInput.closest('form');
    if (form) {
      try {
        if (typeof form.requestSubmit === 'function') {
          form.requestSubmit();
        } else {
          form.submit();
        }
        submitted = true;
      } catch (err) {
        // Fallback to Enter key dispatch below
      }
    }

    if (!submitted) {
      const enterOpts = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      };
      bestInput.dispatchEvent(new KeyboardEvent('keydown', enterOpts));
      bestInput.dispatchEvent(new KeyboardEvent('keypress', enterOpts));
      bestInput.dispatchEvent(new KeyboardEvent('keyup', enterOpts));
      submitted = true;
    }
  }

  return {
    ok: true,
    query: queryText,
    submitted
  };
}

function switchBackToListView() {
  if (viewSource !== 'links') return;
  viewSource = lastListViewSource === 'requested' ? 'requested' : 'recent';
  autoSwitchedToLinks = false;
  updateModeButtonsUI();
  saveSidepanelPrefs();
  renderList();
}

function clearDetectedLinksState(statusText = 'Waiting for release page…') {
  scanSeq += 1;
  currentGroupedLinks = [];
  currentVisibleUrls = [];
  lfLinksList.replaceChildren();
  lfStatusDotEl.classList.remove('lf-status-dot--active');
  if (statusText) {
    lfCurrentHostEl.textContent = statusText;
  }
  updateTabCountPills();
  if (viewSource === 'links') {
    switchBackToListView();
  } else {
    renderLinksView();
  }
}

async function fillSearchOnCurrentTab(queryText) {
  if (!queryText) {
    showToast('No search query available for this item.', 'error');
    return;
  }

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      showToast('No active webpage tab found.', 'error');
      return;
    }

    if (!tab.url || /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
      showToast('Switch to a regular website tab to fill its search bar.', 'error');
      return;
    }

    // Clear previously found links so old page links do not stay visible when starting a new search
    ignoredSourceUrl = tab.url;
    clearDetectedLinksState('Searching… open a result to detect links');

    const resolved = window.PopcornTheme?.resolveThemeDetails(activeThemeConfig);
    const accentHex = resolved?.accentObj?.hex || '#3b82f6';
    const accentRgb = resolved?.accentObj?.rgb || '59, 130, 246';

    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: fillSearchInputOnActivePage,
      args: [queryText, autoSubmit, accentHex, accentRgb]
    });

    const res = injectionResults?.[0]?.result;
    if (!res || !res.ok) {
      showToast(res?.error || 'Could not find a search bar on this page.', 'error');
      return;
    }

    showToast(
      res.submitted
        ? `Searched "${queryText}"`
        : `Filled search bar with "${queryText}"`,
      'success'
    );
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : 'Unable to access the current page search bar.',
      'error'
    );
  }
}

async function copyUrlsToClipboard(urls, buttonEl, defaultLabel = 'Copy link') {
  if (!Array.isArray(urls) || urls.length === 0) return false;
  try {
    await navigator.clipboard.writeText(urls.join('\n'));
    if (buttonEl) {
      buttonEl.textContent = urls.length > 1 ? `Copied (${urls.length})!` : 'Copied!';
      setTimeout(() => {
        buttonEl.textContent = defaultLabel;
      }, 1500);
    }
    return true;
  } catch (err) {
    showToast('Failed to copy link to clipboard.', 'error');
    return false;
  }
}

/* ============================================================================
 * LINKFINDER ENGINE: Extraction, Media URL Parsing, Grouping & Quality Filters
 * ============================================================================ */

function extractLinksFromPage(rules, useSmartFallback) {
  const foundUrls = new Set();

  // 1. Get all text on the page to find raw unlinked URLs
  const pageText = document.body?.innerText || '';
  const urlRegex = /(https?:\/\/[^\s"'<>\n\r]+)/gi;
  let match;
  while ((match = urlRegex.exec(pageText)) !== null) {
    foundUrls.add(match[1]);
  }

  // 2. Also inspect <pre>, <code>, <textarea>, and copyable <input> boxes
  const codeBoxes = document.querySelectorAll('pre, code, textarea, input[type="text"]');
  for (const el of codeBoxes) {
    const raw = (el.value || el.textContent || '').trim();
    if (!raw) continue;
    let m;
    while ((m = urlRegex.exec(raw)) !== null) {
      foundUrls.add(m[1]);
    }
  }

  // 3. Also get all actual <a> tags
  const anchors = Array.from(document.querySelectorAll('a'));
  anchors.forEach((a) => {
    if (a.href && a.href.startsWith('http')) {
      foundUrls.add(a.href);
    }
  });

  const results = [];
  const activeRules = Array.isArray(rules) ? rules : [];

  if (activeRules.length > 0) {
    for (const url of foundUrls) {
      for (const rule of activeRules) {
        if (!url.toLowerCase().includes((rule.linkDomain || '').toLowerCase())) continue;

        let matchesAny = true;
        if (rule.includeAny && rule.includeAny.length > 0) {
          matchesAny = rule.includeAny.some((term) =>
            url.toLowerCase().includes(term.toLowerCase())
          );
        }

        let matchesAll = true;
        if (rule.includeAll && rule.includeAll.length > 0) {
          matchesAll = rule.includeAll.every((term) =>
            url.toLowerCase().includes(term.toLowerCase())
          );
        }

        if (matchesAny && matchesAll) {
          results.push(url);
          break;
        }
      }
    }
  }

  if (results.length === 0 && useSmartFallback) {
    const mediaExtRegex = /\.(mkv|mp4|avi|m4v|ts|iso|rar|zip|7z)(\.html?|\.php)?(\?.*)?$/i;
    const knownHostDomains = [
      'rapidgator.net',
      'rg.to',
      '1fichier.com',
      'nitroflare.com',
      'mega.nz',
      'ddownload.com',
      'katfile.com',
      'turbobit.net',
      'pixeldrain.com',
      'gofile.io',
      'mediafire.com',
      'usersdrive.com',
      'drop.download',
      'alfafile.net',
      'clicknupload',
      'dailyuploads.net',
      'bowfile.com',
      'send.cm',
      'hexupload.net',
      'filerice.com',
      'upzur.com',
      'fastclick.to',
      'hitfile.net',
      'wayupload.com',
      'worldbytez.com',
      'uploadrar.com',
      'fikper.com'
    ];

    for (const url of foundUrls) {
      const lower = url.toLowerCase();
      if (
        mediaExtRegex.test(lower) ||
        knownHostDomains.some((d) => lower.includes(d))
      ) {
        results.push(url);
      }
    }
  }

  return results;
}

function groupParsedLinks(links) {
  const entries = links.map((rawUrl) => ({
    link: rawUrl,
    parsed: parseMediaUrl(rawUrl)
  }));

  const activeMultipartKeys = new Set();
  for (const entry of entries) {
    if (entry.parsed.partNumber !== null && entry.parsed.groupKey) {
      activeMultipartKeys.add(entry.parsed.groupKey);
    }
  }

  const groupsByKey = new Map();
  const result = [];

  for (const entry of entries) {
    const key = entry.parsed.groupKey;
    const isGroupedPart =
      key && (entry.parsed.partNumber !== null || activeMultipartKeys.has(key));

    if (isGroupedPart) {
      let group = groupsByKey.get(key);
      if (!group) {
        group = {
          entries: [],
          parsed: entry.parsed
        };
        groupsByKey.set(key, group);
        result.push(group);
      }
      group.entries.push(entry);
    } else {
      result.push({
        link: entry.link,
        links: [entry.link],
        parsed: entry.parsed
      });
    }
  }

  const finalized = result.map((item) => {
    if (!item.entries) return item;

    item.entries.sort((a, b) => {
      const partA = a.parsed.partNumber ?? 0;
      const partB = b.parsed.partNumber ?? 0;
      return partA - partB;
    });

    const uniqueLinks = [];
    const seen = new Set();
    for (const e of item.entries) {
      if (!seen.has(e.link)) {
        seen.add(e.link);
        uniqueLinks.push(e.link);
      }
    }

    return {
      link: uniqueLinks.join('\n'),
      links: uniqueLinks,
      parsed: item.parsed
    };
  });

  finalized.sort((a, b) => b.parsed.qualityScore - a.parsed.qualityScore);
  return finalized;
}

function parseMediaUrl(rawUrl) {
  let host = '';
  let rawFilename = rawUrl;

  try {
    const urlObj = new URL(rawUrl);
    host = urlObj.hostname.replace(/^www\./i, '');
    const segments = urlObj.pathname.split('/').filter(Boolean);
    if (segments.length > 0) {
      rawFilename = decodeURIComponent(segments[segments.length - 1]);
    }
  } catch {
    // Fallback if URL parsing fails
  }

  let filename = rawFilename.replace(/\.html?$/i, '');

  let extension = '';
  let partNumber = null;
  let groupKey = null;

  const partArchiveMatch = filename.match(/[._-]part(\d+)\.(rar|zip|7z)$/i);
  const splitNumMatch = !partArchiveMatch && filename.match(/\.(rar|zip|7z)\.(\d{2,4})$/i);
  const rVolMatch = !partArchiveMatch && !splitNumMatch && filename.match(/\.r(\d{2,3})$/i);

  if (partArchiveMatch) {
    partNumber = parseInt(partArchiveMatch[1], 10);
    extension = partArchiveMatch[2].toLowerCase();
    filename = filename.slice(0, -partArchiveMatch[0].length);
    groupKey = `${host.toLowerCase()}::${filename.toLowerCase()}.${extension}`;
  } else if (splitNumMatch) {
    extension = splitNumMatch[1].toLowerCase();
    partNumber = parseInt(splitNumMatch[2], 10);
    filename = filename.slice(0, -splitNumMatch[0].length);
    groupKey = `${host.toLowerCase()}::${filename.toLowerCase()}.${extension}`;
  } else if (rVolMatch) {
    extension = 'rar';
    partNumber = parseInt(rVolMatch[1], 10) + 1;
    filename = filename.slice(0, -rVolMatch[0].length);
    groupKey = `${host.toLowerCase()}::${filename.toLowerCase()}.rar`;
  } else {
    const extMatch = filename.match(/\.(mkv|mp4|avi|mov|m4v|wmv|ts|iso|rar|zip|7z)$/i);
    if (extMatch) {
      extension = extMatch[1].toLowerCase();
      filename = filename.slice(0, -extMatch[0].length);
      if (extension === 'rar') {
        groupKey = `${host.toLowerCase()}::${filename.toLowerCase()}.rar`;
      }
    }
  }

  let releaseGroup = '';
  const groupMatch = filename.match(/-([A-Za-z0-9]+)$/);
  if (groupMatch) {
    const candidate = groupMatch[1];
    if (!/^(dl|rip|x264|x265|h264|h265|hevc|1080p|720p|2160p|hdr|bit)$/i.test(candidate)) {
      releaseGroup = candidate;
      filename = filename.slice(0, -groupMatch[0].length);
    }
  }

  let resolution = '';
  const resMatch = filename.match(/(?:^|[._\s-])(2160p|4K|UHD|1080p|1080i|720p|576p|480p)(?=$|[._\s-])/i);
  if (resMatch) {
    resolution =
      resMatch[1].toUpperCase() === '4K' || resMatch[1].toUpperCase() === 'UHD'
        ? resMatch[1].toUpperCase()
        : resMatch[1].toLowerCase();
  }

  const codecs = [];
  const codecPatterns = [
    { regex: /(?:^|[._\s-])(HEVC)(?=$|[._\s-])/i, label: 'HEVC' },
    { regex: /(?:^|[._\s-])(x265|H\.?265)(?=$|[._\s-])/i, label: 'x265' },
    { regex: /(?:^|[._\s-])(x264|H\.?264|AVC)(?=$|[._\s-])/i, label: 'x264' },
    { regex: /(?:^|[._\s-])(AV1)(?=$|[._\s-])/i, label: 'AV1' },
    { regex: /(?:^|[._\s-])(XviD)(?=$|[._\s-])/i, label: 'XviD' },
    { regex: /(?:^|[._\s-])(10-?bit)(?=$|[._\s-])/i, label: '10-bit' },
    { regex: /(?:^|[._\s-])(HDR10\+?|HDR|DV|Dolby[._\s]?Vision)(?=$|[._\s-])/i, label: 'HDR' }
  ];
  for (const cp of codecPatterns) {
    if (cp.regex.test(filename) && !codecs.includes(cp.label)) {
      codecs.push(cp.label);
    }
  }

  let source = '';
  const sourcePatterns = [
    { regex: /(?:^|[._\s-])(WEB-?DL)(?=$|[._\s-])/i, label: 'WEB-DL' },
    { regex: /(?:^|[._\s-])(WEBRip)(?=$|[._\s-])/i, label: 'WEBRip' },
    { regex: /(?:^|[._\s-])(WEB)(?=$|[._\s-])/i, label: 'WEB' },
    { regex: /(?:^|[._\s-])(Blu-?Ray|BDRip|BRRip)(?=$|[._\s-])/i, label: 'BluRay' },
    { regex: /(?:^|[._\s-])(REMUX)(?=$|[._\s-])/i, label: 'REMUX' },
    { regex: /(?:^|[._\s-])(HDTV|PDTV)(?=$|[._\s-])/i, label: 'HDTV' },
    { regex: /(?:^|[._\s-])(DVDRip)(?=$|[._\s-])/i, label: 'DVDRip' }
  ];
  for (const sp of sourcePatterns) {
    if (sp.regex.test(filename)) {
      source = sp.label;
      break;
    }
  }

  const audio = [];
  const audioPatterns = [
    { regex: /(?:^|[._\s-])(DDP5\.?1|EAC3)(?=$|[._\s-])/i, label: 'DDP 5.1' },
    { regex: /(?:^|[._\s-])(DD5\.?1|AC3)(?=$|[._\s-])/i, label: 'AC3' },
    { regex: /(?:^|[._\s-])(AAC(?:2\.?0)?)(?=$|[._\s-])/i, label: 'AAC' },
    { regex: /(?:^|[._\s-])(Atmos)(?=$|[._\s-])/i, label: 'Atmos' },
    { regex: /(?:^|[._\s-])(TrueHD)(?=$|[._\s-])/i, label: 'TrueHD' },
    { regex: /(?:^|[._\s-])(DTS(?:-?HD)?)(?=$|[._\s-])/i, label: 'DTS' },
    { regex: /(?:^|[._\s-])(FLAC)(?=$|[._\s-])/i, label: 'FLAC' }
  ];
  for (const ap of audioPatterns) {
    if (ap.regex.test(filename) && !audio.includes(ap.label)) {
      audio.push(ap.label);
    }
  }

  let mediaType = 'file';
  let title = '';
  let episodeLabel = '';
  let episodeTitle = '';
  let year = '';

  const tvEpRegex = /^(.*?)[._\s-]+(?:S(\d{1,2})[._\s-]?E(\d{1,3})(?:[-E](\d{1,3}))?|(\d{1,2})x(\d{2}))(?:[._\s-]+(.*))?$/i;
  const tvSeasonRegex = /^(.*?)[._\s-]+(?:S(\d{1,2})|Season[._\s-]+(\d{1,2}))(?:[._\s-]+(.*))?$/i;
  const firstTechRegex = /(?:^|[._\s-])(2160p|4K|UHD|1080p|1080i|720p|576p|480p|WEB-?DL|WEBRip|WEB|Blu-?Ray|BDRip|BRRip|REMUX|HDTV|PDTV|DVDRip|HEVC|x265|H\.?265|x264|H\.?264|AVC|AV1|XviD|REPACK|PROPER|INTERNAL)\b/i;

  const tvMatch = filename.match(tvEpRegex);
  if (tvMatch) {
    mediaType = 'tv';
    title = cleanTitle(tvMatch[1]);
    const seasonNum = parseInt(tvMatch[2] || tvMatch[5], 10);
    const epNum = parseInt(tvMatch[3] || tvMatch[6], 10);
    const epEndNum = tvMatch[4] ? parseInt(tvMatch[4], 10) : null;

    const sPadded = String(seasonNum).padStart(2, '0');
    const ePadded = String(epNum).padStart(2, '0');

    if (epEndNum) {
      const eEndPadded = String(epEndNum).padStart(2, '0');
      episodeLabel = `Season ${seasonNum} • Ep ${ePadded}-${eEndPadded} (S${sPadded}E${ePadded}-E${eEndPadded})`;
    } else {
      episodeLabel = `Season ${seasonNum} • Episode ${ePadded} (S${sPadded}E${ePadded})`;
    }

    const remainder = tvMatch[7] || '';
    if (remainder) {
      const techIdx = remainder.search(firstTechRegex);
      const rawEpTitle = techIdx !== -1 ? remainder.slice(0, techIdx) : remainder;
      episodeTitle = cleanTitle(rawEpTitle);
    }
  } else {
    const seasonMatch = filename.match(tvSeasonRegex);
    if (seasonMatch) {
      mediaType = 'tv';
      title = cleanTitle(seasonMatch[1]);
      const seasonNum = parseInt(seasonMatch[2] || seasonMatch[3], 10);
      episodeLabel = `Season ${seasonNum} (Full Season)`;
    } else {
      const movieMatch = filename.match(/^(.*?)[._\s-(]+((?:19|20)\d{2})[._\s-)]+(.*)$/);
      if (movieMatch) {
        mediaType = 'movie';
        title = cleanTitle(movieMatch[1]);
        year = movieMatch[2];
      } else {
        const techIdx = filename.search(firstTechRegex);
        if (techIdx > 0) {
          title = cleanTitle(filename.slice(0, techIdx));
          mediaType = 'movie';
        } else {
          title = cleanTitle(filename);
        }
      }
    }
  }

  if (!title) {
    title = rawFilename;
  }

  const qualityScore = computeQualityScore({
    resolution,
    codecs,
    source,
    audio
  });

  return {
    mediaType,
    title,
    episodeLabel,
    episodeTitle,
    year,
    resolution,
    codecs,
    source,
    audio,
    extension,
    partNumber,
    groupKey,
    releaseGroup,
    host,
    qualityScore
  };
}

function computeQualityScore({ resolution, codecs, source, audio }) {
  let score = 0;

  const resRanks = {
    '2160p': 4000,
    '4K': 4000,
    'UHD': 4000,
    '1080p': 3000,
    '1080i': 2900,
    '720p': 2000,
    '576p': 1200,
    '480p': 1000
  };
  if (resolution && resRanks[resolution]) {
    score += resRanks[resolution];
  }

  if (codecs.includes('AV1')) {
    score += 450;
  } else if (codecs.includes('x265') || codecs.includes('HEVC')) {
    score += 400;
  } else if (codecs.includes('x264')) {
    score += 200;
  } else if (codecs.includes('XviD')) {
    score += 50;
  }

  if (codecs.includes('10-bit')) {
    score += 100;
  }
  if (codecs.includes('HDR')) {
    score += 80;
  }

  const sourceRanks = {
    'REMUX': 60,
    'BluRay': 50,
    'WEB-DL': 40,
    'WEB': 35,
    'WEBRip': 30,
    'HDTV': 20,
    'DVDRip': 10
  };
  if (source && sourceRanks[source]) {
    score += sourceRanks[source];
  }

  if (audio.includes('TrueHD') || audio.includes('Atmos') || audio.includes('DTS') || audio.includes('FLAC')) {
    score += 15;
  } else if (audio.includes('DDP 5.1')) {
    score += 10;
  } else if (audio.includes('AC3') || audio.includes('AAC')) {
    score += 5;
  }

  return score;
}

function cleanTitle(raw) {
  return raw
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasActiveFilters() {
  const resHidden = Object.values(qualityFilters.res).some((v) => !v);
  const codecHidden = Object.values(qualityFilters.codec).some((v) => !v);
  return (
    resHidden ||
    codecHidden ||
    qualityFilters.only10Bit ||
    qualityFilters.onlyHdr ||
    qualityFilters.hideArchives
  );
}

function matchesQualityFilters(parsed) {
  let resBucket = 'sd';
  if (['2160p', '4K', 'UHD'].includes(parsed.resolution)) {
    resBucket = '4k';
  } else if (['1080p', '1080i'].includes(parsed.resolution)) {
    resBucket = '1080p';
  } else if (parsed.resolution === '720p') {
    resBucket = '720p';
  }
  if (!qualityFilters.res[resBucket]) return false;

  let codecBucket = 'other';
  if (parsed.codecs.includes('x265') || parsed.codecs.includes('HEVC')) {
    codecBucket = 'x265';
  } else if (parsed.codecs.includes('x264')) {
    codecBucket = 'x264';
  }
  if (!qualityFilters.codec[codecBucket]) return false;

  if (qualityFilters.only10Bit && !parsed.codecs.includes('10-bit')) {
    return false;
  }
  if (qualityFilters.onlyHdr && !parsed.codecs.includes('HDR')) {
    return false;
  }
  if (
    qualityFilters.hideArchives &&
    ['rar', 'zip', '7z', 'iso'].includes(parsed.extension)
  ) {
    return false;
  }

  return true;
}

function saveFiltersToStorage() {
  chrome.storage.sync.set({ qualityFilters });
}

function syncFilterUI() {
  document.querySelectorAll('.lf-chip[data-filter-group]').forEach((chip) => {
    const group = chip.getAttribute('data-filter-group');
    const val = chip.getAttribute('data-filter-val');
    const enabled = Boolean(qualityFilters[group]?.[val]);
    chip.classList.toggle('active', enabled);
  });

  lfFilter10BitBtn.classList.toggle('active', Boolean(qualityFilters.only10Bit));
  lfFilterHdrBtn.classList.toggle('active', Boolean(qualityFilters.onlyHdr));
  lfFilterHideArchivesBtn.classList.toggle('active', Boolean(qualityFilters.hideArchives));

  const active = hasActiveFilters();
  lfActiveFilterDot.hidden = !active;
  lfToggleFiltersBtn.classList.toggle('sp-filter-pill--active', active || !lfFilterPanel.hidden);
}

function createMetaBadge(text, variant) {
  const span = document.createElement('span');
  span.className = variant ? `lf-meta-badge ${variant}` : 'lf-meta-badge';
  span.textContent = text;
  return span;
}

async function scanCurrentTab(forceRescan = false) {
  const myScanId = ++scanSeq;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (myScanId !== scanSeq) return;

    if (!tab || !tab.url || /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
      currentGroupedLinks = [];
      lfCurrentHostEl.textContent = 'Browser Page';
      lfStatusDotEl.classList.remove('lf-status-dot--active');
      updateTabCountPills();
      renderLinksView();
      return;
    }

    if (!forceRescan && ignoredSourceUrl && tab.url === ignoredSourceUrl) {
      currentGroupedLinks = [];
      lfStatusDotEl.classList.remove('lf-status-dot--active');
      lfCurrentHostEl.textContent = 'Searching… open a result to detect links';
      updateTabCountPills();
      renderLinksView();
      return;
    }

    if (ignoredSourceUrl && tab.url !== ignoredSourceUrl) {
      ignoredSourceUrl = null;
    }

    const urlObj = new URL(tab.url);
    const currentHost = urlObj.hostname.replace(/^www\./, '');
    const currentUrl = tab.url.toLowerCase();
    lfCurrentHostEl.textContent = currentHost;

    const { linkRules = [], smartFallbackEnabled = true } = await chrome.storage.sync.get([
      'linkRules',
      'smartFallbackEnabled'
    ]);
    if (myScanId !== scanSeq) return;

    const activeRules = linkRules.filter((rule) => {
      if (!rule.targetSite) return true;
      return currentUrl.includes(rule.targetSite.toLowerCase());
    });

    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractLinksFromPage,
      args: [activeRules, smartFallbackEnabled !== false]
    });
    if (myScanId !== scanSeq) return;

    const rawLinks = Array.isArray(injectionResults?.[0]?.result)
      ? injectionResults[0].result
      : [];

    const hadLinksPreviously = currentGroupedLinks.length > 0;
    currentGroupedLinks = groupParsedLinks(rawLinks);

    if (currentGroupedLinks.length > 0) {
      lfStatusDotEl.classList.add('lf-status-dot--active');
      if (viewSource !== 'links') {
        viewSource = 'links';
        autoSwitchedToLinks = true;
        updateModeButtonsUI();
        saveSidepanelPrefs();
      }
    } else {
      lfStatusDotEl.classList.remove('lf-status-dot--active');
      if (viewSource === 'links' && (autoSwitchedToLinks || hadLinksPreviously)) {
        switchBackToListView();
        return;
      }
    }

    updateTabCountPills();
    renderLinksView();
  } catch (err) {
    if (myScanId !== scanSeq) return;
    currentGroupedLinks = [];
    lfStatusDotEl.classList.remove('lf-status-dot--active');
    updateTabCountPills();
    renderLinksView();
  }
}

function renderLinksView() {
  const visibleGroups = currentGroupedLinks.filter((item) => matchesQualityFilters(item.parsed));
  currentVisibleUrls = visibleGroups.map((g) => g.link);

  if (currentGroupedLinks.length === 0) {
    lfResultsHeader.hidden = true;
    lfLinksList.hidden = true;
    lfLinksList.replaceChildren();
    lfEmptyState.hidden = false;
    lfEmptyTitle.textContent = ignoredSourceUrl
      ? 'Waiting for Release Page'
      : 'No Links Found';
    lfEmptyDesc.textContent = ignoredSourceUrl
      ? 'Open a search result on the page to extract its download links.'
      : 'Open a release page to automatically extract download links.';
    return;
  }

  if (visibleGroups.length === 0) {
    lfResultsHeader.hidden = true;
    lfLinksList.hidden = true;
    lfLinksList.replaceChildren();
    lfEmptyState.hidden = false;
    lfEmptyTitle.textContent = 'No Matching Links';
    lfEmptyDesc.textContent = `All ${currentGroupedLinks.length} found link${currentGroupedLinks.length === 1 ? ' is' : 's are'} hidden by your active quality filters.`;
    return;
  }

  lfEmptyState.hidden = true;
  lfResultsHeader.hidden = false;
  lfLinksList.hidden = false;
  lfCopyAllBtn.hidden = visibleGroups.length <= 1;

  const hiddenCount = currentGroupedLinks.length - visibleGroups.length;
  if (hiddenCount > 0) {
    lfFoundCountEl.textContent = `${visibleGroups.length} of ${currentGroupedLinks.length} link${currentGroupedLinks.length === 1 ? '' : 's'} shown (${hiddenCount} hidden)`;
  } else {
    lfFoundCountEl.textContent = `${visibleGroups.length} link${visibleGroups.length === 1 ? '' : 's'} found`;
  }

  lfLinksList.replaceChildren();

  visibleGroups.forEach(({ link, links: itemLinks, parsed }) => {
    const card = document.createElement('article');
    card.className = 'lf-card';

    const cardMain = document.createElement('div');
    cardMain.className = 'lf-card-main';

    const mediaInfo = document.createElement('div');
    mediaInfo.className = 'lf-media-info';

    // Header row: Type Badge + Title
    const mediaHeader = document.createElement('div');
    mediaHeader.className = 'lf-media-header';

    const typeBadge = document.createElement('span');
    typeBadge.className = `lf-type-badge lf-type-badge--${parsed.mediaType}`;
    typeBadge.textContent =
      parsed.mediaType === 'tv'
        ? 'TV Show'
        : parsed.mediaType === 'movie'
        ? 'Movie'
        : 'File';
    mediaHeader.appendChild(typeBadge);

    const titleEl = document.createElement('span');
    titleEl.className = 'lf-media-title';
    titleEl.textContent = parsed.title;
    mediaHeader.appendChild(titleEl);

    mediaInfo.appendChild(mediaHeader);

    // Subtitle row: Season/Episode or Year + Episode Name
    if (parsed.episodeLabel || parsed.year || parsed.episodeTitle) {
      const subtitle = document.createElement('div');
      subtitle.className = 'lf-media-subtitle';

      if (parsed.episodeLabel) {
        const epPill = document.createElement('span');
        epPill.className = 'lf-episode-pill';
        epPill.textContent = parsed.episodeLabel;
        subtitle.appendChild(epPill);
      } else if (parsed.year) {
        const yearPill = document.createElement('span');
        yearPill.className = 'lf-episode-pill';
        yearPill.textContent = parsed.year;
        subtitle.appendChild(yearPill);
      }

      if (parsed.episodeTitle) {
        const epTitle = document.createElement('span');
        epTitle.textContent = parsed.episodeTitle;
        subtitle.appendChild(epTitle);
      }

      mediaInfo.appendChild(subtitle);
    }

    // Technical badges row (Resolution, Codec, Source, Audio, Extension, Parts, Release Group, Host)
    const badgesRow = document.createElement('div');
    badgesRow.className = 'lf-badges-row';

    if (parsed.resolution) {
      badgesRow.appendChild(createMetaBadge(parsed.resolution, 'resolution'));
    }
    parsed.codecs.forEach((codec) => {
      badgesRow.appendChild(createMetaBadge(codec, 'codec'));
    });
    if (parsed.source) {
      badgesRow.appendChild(createMetaBadge(parsed.source, 'source'));
    }
    parsed.audio.forEach((aud) => {
      badgesRow.appendChild(createMetaBadge(aud, ''));
    });
    if (parsed.extension) {
      badgesRow.appendChild(createMetaBadge(parsed.extension.toUpperCase(), ''));
    }
    if (itemLinks && itemLinks.length > 1) {
      badgesRow.appendChild(createMetaBadge(`${itemLinks.length} Parts`, 'parts'));
    } else if (parsed.partNumber !== null) {
      badgesRow.appendChild(createMetaBadge(`Part ${parsed.partNumber}`, 'parts'));
    }
    if (parsed.releaseGroup) {
      badgesRow.appendChild(createMetaBadge(`Group: ${parsed.releaseGroup}`, ''));
    }
    if (parsed.host) {
      badgesRow.appendChild(createMetaBadge(parsed.host, 'host'));
    }

    if (badgesRow.childNodes.length > 0) {
      mediaInfo.appendChild(badgesRow);
    }

    // Single Copy Link Button
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'sp-btn sp-btn--primary sp-btn--sm';
    copyBtn.textContent = 'Copy link';
    copyBtn.addEventListener('click', () => {
      copyUrlsToClipboard(itemLinks || [link], copyBtn, 'Copy link');
    });

    cardMain.appendChild(mediaInfo);
    cardMain.appendChild(copyBtn);
    card.appendChild(cardMain);

    // Raw filename / URL preview
    const rawUrlEl = document.createElement('div');
    rawUrlEl.className = 'lf-raw-url';
    rawUrlEl.textContent = link;
    card.appendChild(rawUrlEl);

    lfLinksList.appendChild(card);
  });
}

/* ============================================================================
 * POPCORNCLUB PAST 7 DAYS & REQUESTED LISTS
 * ============================================================================ */

function updateTabCountPills() {
  const filterFn = (item) => (mediaFilter === 'all' ? true : item.type === mediaFilter);
  tabRecentCountEl.textContent = String(recentItems.filter(filterFn).length);
  tabRequestedCountEl.textContent = String(requestedItems.filter(filterFn).length);

  const visibleLinksCount = currentGroupedLinks.filter((item) =>
    matchesQualityFilters(item.parsed)
  ).length;
  tabLinksCountEl.textContent = String(visibleLinksCount);
  tabLinksCountEl.classList.toggle('sp-tab-pill--has-links', visibleLinksCount > 0);
}

function updateModeButtonsUI() {
  tabRecentBtn.classList.toggle('sp-view-tab--active', viewSource === 'recent');
  tabRecentBtn.setAttribute('aria-selected', String(viewSource === 'recent'));
  tabRequestedBtn.classList.toggle('sp-view-tab--active', viewSource === 'requested');
  tabRequestedBtn.setAttribute('aria-selected', String(viewSource === 'requested'));
  tabLinksBtn.classList.toggle('sp-view-tab--active', viewSource === 'links');
  tabLinksBtn.setAttribute('aria-selected', String(viewSource === 'links'));

  const isLinksView = viewSource === 'links';
  collectControlsEl.hidden = isLinksView;
  linksControlsEl.hidden = !isLinksView;
  collectViewEl.hidden = isLinksView;
  linksViewEl.hidden = !isLinksView;

  filterBtns.forEach((btn) => {
    btn.classList.toggle('sp-filter-pill--active', btn.dataset.filter === mediaFilter);
  });
}

function createItemCard(item) {
  const card = document.createElement('article');
  card.className = 'sp-card';
  if (viewSource === 'requested' && item.isFutureRelease) {
    card.classList.add('sp-card--future');
  }

  const poster = document.createElement('img');
  poster.className = 'sp-poster';
  poster.alt = item.title || 'Poster';
  poster.loading = 'lazy';
  if (item.posterPath) {
    poster.src = item.posterPath.startsWith('http')
      ? item.posterPath
      : `${TMDB_IMAGE_BASE}${item.posterPath}`;
  } else {
    poster.src = '../icons/icon-48.png';
  }
  card.appendChild(poster);

  const body = document.createElement('div');
  body.className = 'sp-card-body';

  // Row 1: Title
  const titleLink = document.createElement('a');
  titleLink.className = 'sp-card-title';
  titleLink.textContent = item.title;
  const routeSegment = item.type === 'tv' ? 'shows' : 'movies';
  if (webUrl && item.tmdbId) {
    titleLink.href = `${webUrl.replace(/\/+$/, '')}/${routeSegment}/${item.tmdbId}`;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    titleLink.title = 'Open in PopcornClub';
  } else {
    titleLink.href = '#';
  }
  body.appendChild(titleLink);

  // Row 2: Clean single-line metadata (1 badge + subtitle text)
  const subline = document.createElement('div');
  subline.className = 'sp-card-subline';

  const badge = document.createElement('span');
  if (item.type === 'tv' && item.episodeCode) {
    badge.className = 'sp-badge sp-badge--ep';
    badge.textContent = item.episodeCode;
  } else {
    badge.className = 'sp-badge sp-badge--movie';
    badge.textContent = 'MOVIE';
  }
  subline.appendChild(badge);

  const subText = document.createElement('span');
  subText.className = 'sp-subline-text';
  const details = [];

  if (viewSource === 'requested') {
    if (item.isFutureRelease) {
      details.push(
        item.releaseDate ? `Releases ${formatReleaseDateShort(item.releaseDate)}` : 'Release TBA'
      );
    } else if (item.releaseDate) {
      details.push(formatReleaseDateShort(item.releaseDate));
    }
    if (Array.isArray(item.requestedBy) && item.requestedBy.length > 0) {
      details.push(`by ${item.requestedBy.join(', ')}`);
    }
  } else {
    if (item.type === 'tv' && item.episodeTitle) {
      details.push(item.episodeTitle);
    } else if (item.airDate) {
      details.push(formatReleaseDateShort(item.airDate));
    }
  }

  subText.textContent = details.join(' • ');
  subText.title = details.join(' • ');
  subline.appendChild(subText);
  body.appendChild(subline);

  // Row 3: Search Buttons Only
  const actions = document.createElement('div');
  actions.className = 'sp-card-actions';

  const titleQuery = item.searchQueryTitle || item.title;
  const searchTitleBtn = document.createElement('button');
  searchTitleBtn.type = 'button';
  searchTitleBtn.className = 'sp-btn sp-btn--primary sp-btn--sm';
  searchTitleBtn.textContent =
    item.type === 'tv' && item.episodeCode && item.episodeCode !== 'SERIES'
      ? `Search ${item.episodeCode}`
      : 'Search Title';
  searchTitleBtn.title = `Search webpage for "${titleQuery}"`;
  searchTitleBtn.addEventListener('click', () => {
    fillSearchOnCurrentTab(titleQuery);
  });
  actions.appendChild(searchTitleBtn);

  if (item.imdbId) {
    const searchImdbBtn = document.createElement('button');
    searchImdbBtn.type = 'button';
    searchImdbBtn.className = 'sp-btn sp-btn--secondary sp-btn--sm';
    searchImdbBtn.textContent = item.imdbId;
    searchImdbBtn.title = `Search webpage for IMDb ID "${item.imdbId}"`;
    searchImdbBtn.addEventListener('click', () => {
      fillSearchOnCurrentTab(item.imdbId);
    });
    actions.appendChild(searchImdbBtn);
  }

  body.appendChild(actions);
  card.appendChild(body);
  return card;
}

function renderList() {
  loadingEl.hidden = true;
  disconnectedEl.hidden = true;

  updateTabCountPills();

  if (viewSource === 'links') {
    renderLinksView();
    return;
  }

  const sourceList = viewSource === 'requested' ? requestedItems : recentItems;
  const filtered = sourceList.filter((item) => {
    if (mediaFilter === 'all') return true;
    return item.type === mediaFilter;
  });

  if (filtered.length === 0) {
    listEl.hidden = true;
    emptyEl.hidden = false;
    emptyDescEl.textContent =
      viewSource === 'requested'
        ? 'No requested items match your current filter.'
        : 'No movies or TV episodes from the past 7 days match your current filter.';
    return;
  }

  emptyEl.hidden = true;
  listEl.hidden = false;
  listEl.replaceChildren();

  if (viewSource === 'requested') {
    const releasedItems = filtered.filter((i) => !i.isFutureRelease);
    const futureItems = filtered.filter((i) => i.isFutureRelease);

    if (releasedItems.length > 0) {
      const releasedSection = document.createElement('section');
      releasedSection.className = 'sp-day-group';

      const header = document.createElement('div');
      header.className = 'sp-day-header';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = 'Available Now';
      const countSpan = document.createElement('span');
      countSpan.textContent = `${releasedItems.length}`;
      header.appendChild(titleSpan);
      header.appendChild(countSpan);
      releasedSection.appendChild(header);

      for (const item of releasedItems) {
        releasedSection.appendChild(createItemCard(item));
      }
      listEl.appendChild(releasedSection);
    }

    if (futureItems.length > 0) {
      const futureSection = document.createElement('section');
      futureSection.className = 'sp-day-group';

      const header = document.createElement('div');
      header.className = 'sp-day-header';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = 'Upcoming (Unreleased)';
      const countSpan = document.createElement('span');
      countSpan.textContent = `${futureItems.length}`;
      header.appendChild(titleSpan);
      header.appendChild(countSpan);
      futureSection.appendChild(header);

      for (const item of futureItems) {
        futureSection.appendChild(createItemCard(item));
      }
      listEl.appendChild(futureSection);
    }
    return;
  }

  const groups = new Map();
  for (const item of filtered) {
    const dateKey = item.airDate || 'Recent';
    if (!groups.has(dateKey)) {
      groups.set(dateKey, []);
    }
    groups.get(dateKey).push(item);
  }

  for (const [dateKey, dayItems] of groups.entries()) {
    const groupSection = document.createElement('section');
    groupSection.className = 'sp-day-group';

    const header = document.createElement('div');
    header.className = 'sp-day-header';
    const dayLabel = document.createElement('span');
    dayLabel.textContent = formatDayHeader(dateKey);
    const dayCount = document.createElement('span');
    dayCount.textContent = `${dayItems.length}`;
    header.appendChild(dayLabel);
    header.appendChild(dayCount);
    groupSection.appendChild(header);

    for (const item of dayItems) {
      groupSection.appendChild(createItemCard(item));
    }

    listEl.appendChild(groupSection);
  }
}

async function loadAllSidepanelData(forceRescan = false) {
  if (viewSource !== 'links') {
    loadingEl.hidden = false;
    disconnectedEl.hidden = true;
    emptyEl.hidden = true;
    listEl.hidden = true;
  }
  refreshBtn.disabled = true;

  try {
    const [recentRes, requestedRes] = await Promise.all([
      chrome.runtime.sendMessage({
        type: 'GET_UNCOLLECTED_RECENT',
        payload: { days: 7 }
      }),
      chrome.runtime.sendMessage({
        type: 'GET_REQUESTED_UNCOLLECTED'
      })
    ]);

    const themeCfg = recentRes?.themeConfig || requestedRes?.themeConfig;
    if (themeCfg) {
      activeThemeConfig = themeCfg;
      window.PopcornTheme?.applyExtensionTheme(activeThemeConfig);
    }

    if (!recentRes?.ok && !requestedRes?.ok) {
      loadingEl.hidden = true;
      const errMsg = recentRes?.error || requestedRes?.error || 'Failed to load items.';
      if (errMsg.includes('Not connected')) {
        disconnectedEl.hidden = false;
      } else {
        emptyEl.hidden = false;
        showToast(errMsg, 'error');
      }
      await scanCurrentTab(forceRescan);
      return;
    }

    if (recentRes?.ok) {
      recentItems = Array.isArray(recentRes.items) ? recentRes.items : [];
      webUrl = recentRes.webUrl || webUrl;
    }

    if (requestedRes?.ok) {
      requestedItems = Array.isArray(requestedRes.items) ? requestedRes.items : [];
      webUrl = requestedRes.webUrl || webUrl;
    }

    updateModeButtonsUI();
    renderList();
    await scanCurrentTab(forceRescan);
  } catch (err) {
    loadingEl.hidden = true;
    emptyEl.hidden = false;
    showToast('Error communicating with extension background service.', 'error');
  } finally {
    refreshBtn.disabled = false;
  }
}

async function saveSidepanelPrefs() {
  try {
    await chrome.storage.local.set({
      sidepanelPrefs: {
        viewSource,
        lastListViewSource,
        mediaFilter,
        autoSubmit
      }
    });
  } catch (err) {
    // Ignore
  }
}

// Event Listeners — View Tabs
tabRecentBtn.addEventListener('click', () => {
  viewSource = 'recent';
  lastListViewSource = 'recent';
  autoSwitchedToLinks = false;
  updateModeButtonsUI();
  saveSidepanelPrefs();
  renderList();
});

tabRequestedBtn.addEventListener('click', () => {
  viewSource = 'requested';
  lastListViewSource = 'requested';
  autoSwitchedToLinks = false;
  updateModeButtonsUI();
  saveSidepanelPrefs();
  renderList();
});

tabLinksBtn.addEventListener('click', () => {
  viewSource = 'links';
  autoSwitchedToLinks = false;
  updateModeButtonsUI();
  saveSidepanelPrefs();
  renderLinksView();
});

// Event Listeners — Media Filters & Auto-submit
filterBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    mediaFilter = btn.dataset.filter || 'all';
    updateModeButtonsUI();
    saveSidepanelPrefs();
    renderList();
  });
});

autoSubmitToggle.addEventListener('change', () => {
  autoSubmit = autoSubmitToggle.checked;
  saveSidepanelPrefs();
});

// Event Listeners — Header & Rules
rulesBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

lfEmptyRulesBtn?.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

refreshBtn.addEventListener('click', () => {
  ignoredSourceUrl = null;
  loadAllSidepanelData(true);
});

// Event Listeners — LinkFinder Quality Filters
lfToggleFiltersBtn.addEventListener('click', () => {
  const isNowHidden = !lfFilterPanel.hidden;
  lfFilterPanel.hidden = isNowHidden;
  syncFilterUI();
  chrome.storage.sync.set({ filterPanelOpen: !isNowHidden });
});

document.querySelectorAll('.lf-chip[data-filter-group]').forEach((chip) => {
  chip.addEventListener('click', () => {
    const group = chip.getAttribute('data-filter-group');
    const val = chip.getAttribute('data-filter-val');
    qualityFilters[group][val] = !qualityFilters[group][val];
    syncFilterUI();
    saveFiltersToStorage();
    updateTabCountPills();
    renderLinksView();
  });
});

lfFilter10BitBtn.addEventListener('click', () => {
  qualityFilters.only10Bit = !qualityFilters.only10Bit;
  syncFilterUI();
  saveFiltersToStorage();
  updateTabCountPills();
  renderLinksView();
});

lfFilterHdrBtn.addEventListener('click', () => {
  qualityFilters.onlyHdr = !qualityFilters.onlyHdr;
  syncFilterUI();
  saveFiltersToStorage();
  updateTabCountPills();
  renderLinksView();
});

lfFilterHideArchivesBtn.addEventListener('click', () => {
  qualityFilters.hideArchives = !qualityFilters.hideArchives;
  syncFilterUI();
  saveFiltersToStorage();
  updateTabCountPills();
  renderLinksView();
});

lfResetFiltersBtn.addEventListener('click', () => {
  qualityFilters = defaultFilters();
  syncFilterUI();
  saveFiltersToStorage();
  updateTabCountPills();
  renderLinksView();
});

lfCopyAllBtn.addEventListener('click', () => {
  copyUrlsToClipboard(currentVisibleUrls, lfCopyAllBtn, 'Copy All Links');
});

// Automatic LinkFinder rescanning on tab navigation / switch / rule changes
let spaRescanTimer = null;

chrome.tabs.onActivated.addListener((activeInfo) => {
  if (currentWindowId !== null && activeInfo.windowId !== currentWindowId) return;
  ignoredSourceUrl = null;
  clearDetectedLinksState('Scanning page…');
  scanCurrentTab();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab.active) return;
  if (currentWindowId !== null && tab.windowId !== currentWindowId) return;

  if (changeInfo.status === 'loading' || changeInfo.url) {
    if (changeInfo.url && ignoredSourceUrl && changeInfo.url !== ignoredSourceUrl) {
      ignoredSourceUrl = null;
    }
    clearDetectedLinksState('Loading page…');
  }

  if (changeInfo.status === 'complete') {
    if (spaRescanTimer) {
      clearTimeout(spaRescanTimer);
      spaRescanTimer = null;
    }
    scanCurrentTab();
  } else if (changeInfo.url) {
    // Handle SPA / history.pushState navigations that change URL without firing status: 'complete'
    if (spaRescanTimer) clearTimeout(spaRescanTimer);
    spaRescanTimer = setTimeout(() => {
      spaRescanTimer = null;
      scanCurrentTab();
    }, 350);
  }
});

chrome.tabs.onReplaced?.addListener(() => {
  clearDetectedLinksState('Scanning page…');
  scanCurrentTab();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.themeConfig?.newValue) {
    activeThemeConfig = changes.themeConfig.newValue;
    window.PopcornTheme?.applyExtensionTheme(activeThemeConfig);
  }
  if (areaName === 'sync' && (changes.linkRules || changes.smartFallbackEnabled)) {
    scanCurrentTab(true);
  }
});

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const win = await chrome.windows.getCurrent();
    if (win && typeof win.id === 'number') {
      currentWindowId = win.id;
    }
  } catch (err) {
    // Ignore
  }

  try {
    const [{ sidepanelPrefs, themeConfig }, syncData] = await Promise.all([
      chrome.storage.local.get(['sidepanelPrefs', 'themeConfig']),
      chrome.storage.sync.get(['qualityFilters', 'filterPanelOpen'])
    ]);

    if (themeConfig) {
      activeThemeConfig = themeConfig;
    }
    window.PopcornTheme?.applyExtensionTheme(activeThemeConfig);

    if (sidepanelPrefs) {
      if (['recent', 'requested'].includes(sidepanelPrefs.lastListViewSource)) {
        lastListViewSource = sidepanelPrefs.lastListViewSource;
      }
      if (['recent', 'requested', 'links'].includes(sidepanelPrefs.viewSource)) {
        viewSource = sidepanelPrefs.viewSource;
        if (viewSource === 'recent' || viewSource === 'requested') {
          lastListViewSource = viewSource;
        }
      }
      if (['all', 'tv', 'movie'].includes(sidepanelPrefs.mediaFilter)) {
        mediaFilter = sidepanelPrefs.mediaFilter;
      }
      autoSubmit = Boolean(sidepanelPrefs.autoSubmit);
      autoSubmitToggle.checked = autoSubmit;
    }

    if (syncData?.qualityFilters) {
      const sq = syncData.qualityFilters;
      qualityFilters = {
        res:
          sq.res && !Array.isArray(sq.res)
            ? { ...defaultFilters().res, ...sq.res }
            : defaultFilters().res,
        codec:
          sq.codec && !Array.isArray(sq.codec)
            ? { ...defaultFilters().codec, ...sq.codec }
            : defaultFilters().codec,
        only10Bit: Boolean(sq.only10Bit),
        onlyHdr: Boolean(sq.onlyHdr),
        hideArchives: Boolean(sq.hideArchives)
      };
    }
    if (syncData?.filterPanelOpen) {
      lfFilterPanel.hidden = false;
    }
    syncFilterUI();
  } catch (err) {
    // Use defaults
  }

  updateModeButtonsUI();
  await loadAllSidepanelData();
});
