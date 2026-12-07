'use strict';

const loginView = document.getElementById('login-view');
const connectedView = document.getElementById('connected-view');
const connectionPill = document.getElementById('connection-pill');
const alertBox = document.getElementById('alert-box');

const loginForm = document.getElementById('login-form');
const serverUrlInput = document.getElementById('server-url');
const usernameInput = document.getElementById('username');
const passwordInput = document.getElementById('password');
const loginBtn = document.getElementById('login-btn');

const connectedUserEl = document.getElementById('connected-user');
const connectedServerLink = document.getElementById('connected-server-link');
const syncBtn = document.getElementById('sync-btn');
const openSidepanelBtn = document.getElementById('open-sidepanel-btn');
const optionsBtn = document.getElementById('options-btn');
const debugBtn = document.getElementById('debug-btn');
const logoutBtn = document.getElementById('logout-btn');
const lastSyncedText = document.getElementById('last-synced-text');

const statCollected = document.getElementById('stat-collected');
const statWatched = document.getElementById('stat-watched');
const statRequested = document.getElementById('stat-requested');

const toggleEnabled = document.getElementById('toggle-enabled');
const toggleCollected = document.getElementById('toggle-collected');
const toggleWatched = document.getElementById('toggle-watched');
const toggleRequested = document.getElementById('toggle-requested');

const themeSummaryBadge = document.getElementById('theme-summary-badge');
const themeModeSelect = document.getElementById('theme-mode-select');
const themeBaseSelect = document.getElementById('theme-base-select');
const themeAccentSelect = document.getElementById('theme-accent-select');

let currentThemeConfig = { theme: 'dark', baseId: 'slate', accentId: 'blue' };

function renderThemeSelectors(rawThemeConfig) {
  if (!window.PopcornTheme) return;
  const { themeName, config, baseObj, accentObj } =
    window.PopcornTheme.resolveThemeDetails(rawThemeConfig);

  currentThemeConfig = {
    theme: themeName,
    baseId: baseObj?.id || config.defaultBase,
    accentId: accentObj?.id || config.defaultAccent
  };

  window.PopcornTheme.applyExtensionTheme(currentThemeConfig);
  themeSummaryBadge.textContent = window.PopcornTheme.formatThemeSummary(currentThemeConfig);

  themeModeSelect.value = themeName;

  // Populate Base options
  themeBaseSelect.replaceChildren();
  for (const b of config.bases) {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = b.name;
    themeBaseSelect.appendChild(opt);
  }
  themeBaseSelect.value = currentThemeConfig.baseId;
  themeBaseSelect.disabled = !config.supportsBase;

  // Populate Accent options
  themeAccentSelect.replaceChildren();
  for (const a of config.accents) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = a.name;
    themeAccentSelect.appendChild(opt);
  }
  themeAccentSelect.value = currentThemeConfig.accentId;
}

function showError(message) {
  if (!message) {
    alertBox.hidden = true;
    alertBox.textContent = '';
    return;
  }
  alertBox.textContent = message;
  alertBox.hidden = false;
}

function formatSyncTime(isoString) {
  if (!isoString) return 'Not synced yet';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'Not synced yet';
  return `Synced ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function extractOriginPattern(rawUrl) {
  try {
    let normalized = rawUrl.trim();
    if (!/^https?:\/\//i.test(normalized)) {
      normalized = `http://${normalized}`;
    }
    const u = new URL(normalized);
    return `${u.protocol}//${u.hostname}/*`;
  } catch (err) {
    return null;
  }
}

function renderState(state) {
  if (state?.themeConfig) {
    renderThemeSelectors(state.themeConfig);
  } else {
    renderThemeSelectors(currentThemeConfig);
  }

  if (!state || !state.connected) {
    loginView.hidden = false;
    connectedView.hidden = true;
    connectionPill.textContent = 'Disconnected';
    connectionPill.className = 'status-pill status-pill--disconnected';
    if (state?.serverUrl && !serverUrlInput.value) {
      serverUrlInput.value = state.serverUrl;
    }
    showError(null);
    return;
  }

  loginView.hidden = true;
  connectedView.hidden = false;
  connectionPill.textContent = 'Connected';
  connectionPill.className = 'status-pill status-pill--connected';

  const displayName = state.user?.name || state.user?.username || 'PopcornClub User';
  connectedUserEl.textContent = displayName;

  const targetUrl = state.webUrl || state.serverUrl || '#';
  connectedServerLink.textContent = targetUrl;
  connectedServerLink.href = targetUrl;

  statCollected.textContent = String(state.counts?.collected ?? 0);
  statWatched.textContent = String(state.counts?.watched ?? 0);
  statRequested.textContent = String(state.counts?.requested ?? 0);

  toggleEnabled.checked = state.settings?.enabled !== false;
  toggleCollected.checked = state.settings?.showCollected !== false;
  toggleWatched.checked = state.settings?.showWatched !== false;
  toggleRequested.checked = state.settings?.showRequested !== false;

  lastSyncedText.textContent = formatSyncTime(state.syncedAt);
  showError(state.lastSyncError || null);
}

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showError(null);

  const serverUrl = serverUrlInput.value.trim();
  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (!serverUrl || !username || !password) {
    showError('Please fill in the PopcornClub server URL, username, and password.');
    return;
  }

  // Request optional host permission during the direct user gesture before any other await
  const originPattern = extractOriginPattern(serverUrl);
  if (originPattern && chrome.permissions?.request) {
    try {
      await chrome.permissions.request({ origins: [originPattern] });
    } catch (permErr) {
      // Proceed even if optional permission prompt is skipped; server supports CORS
    }
  }

  loginBtn.disabled = true;
  loginBtn.textContent = 'Connecting...';

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'LOGIN',
      payload: { serverUrl, username, password }
    });

    if (!response?.ok) {
      showError(response?.error || 'Failed to connect to PopcornClub server.');
      return;
    }

    passwordInput.value = '';
    const stateRes = await chrome.runtime.sendMessage({ type: 'GET_LIBRARY_DATA' });
    if (stateRes?.ok) {
      renderState(stateRes.state);
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Connection failed.');
  } finally {
    loginBtn.disabled = false;
    loginBtn.textContent = 'Connect & Sync Library';
  }
});

syncBtn.addEventListener('click', async () => {
  syncBtn.disabled = true;
  syncBtn.textContent = 'Syncing...';
  showError(null);

  try {
    const response = await chrome.runtime.sendMessage({ type: 'SYNC_NOW' });
    if (response?.state) {
      renderState(response.state);
    }
    if (!response?.ok && response?.error) {
      showError(response.error);
    }
  } catch (err) {
    showError('Sync failed. Check your connection.');
  } finally {
    syncBtn.disabled = false;
    syncBtn.textContent = 'Sync Now';
  }
});

openSidepanelBtn.addEventListener('click', async () => {
  showError(null);
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.windowId) {
      showError('Could not determine the active browser window.');
      return;
    }
    await chrome.sidePanel.open({ windowId: tab.windowId });
    window.close();
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Failed to open side panel.');
  }
});

optionsBtn?.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

logoutBtn.addEventListener('click', async () => {
  try {
    await chrome.runtime.sendMessage({ type: 'LOGOUT' });
    renderState({ connected: false, serverUrl: serverUrlInput.value });
  } catch (err) {
    showError('Failed to disconnect.');
  }
});

debugBtn.addEventListener('click', async () => {
  showError(null);
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      showError('No active tab found.');
      return;
    }
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_DIAGNOSTICS' });
    if (res?.ok && res.diagnostics) {
      await navigator.clipboard.writeText(JSON.stringify(res.diagnostics, null, 2));
      debugBtn.textContent = 'Copied!';
      setTimeout(() => {
        debugBtn.textContent = 'Copy Debug Info';
      }, 2000);
    } else {
      showError('Content script is not active on this tab. Reload the page after updating the extension.');
    }
  } catch (err) {
    showError('Could not inspect tab. Reload the extension and refresh the webpage.');
  }
});

async function handleSettingsChange() {
  const settings = {
    enabled: toggleEnabled.checked,
    showCollected: toggleCollected.checked,
    showWatched: toggleWatched.checked,
    showRequested: toggleRequested.checked
  };

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      payload: { settings }
    });
    if (response?.state) {
      renderState(response.state);
    }
  } catch (err) {
    showError('Failed to save settings.');
  }
}

toggleEnabled.addEventListener('change', handleSettingsChange);
toggleCollected.addEventListener('change', handleSettingsChange);
toggleWatched.addEventListener('change', handleSettingsChange);
toggleRequested.addEventListener('change', handleSettingsChange);

themeModeSelect.addEventListener('change', async () => {
  const newTheme = themeModeSelect.value;
  const cfg = window.PopcornTheme?.POPCORN_THEME_CONFIGS?.[newTheme];
  const nextConfig = {
    theme: newTheme,
    baseId: cfg?.defaultBase || 'slate',
    accentId: cfg?.defaultAccent || 'blue'
  };
  renderThemeSelectors(nextConfig);
  await chrome.runtime.sendMessage({
    type: 'UPDATE_THEME_CONFIG',
    payload: { themeConfig: currentThemeConfig }
  });
});

themeBaseSelect.addEventListener('change', async () => {
  const nextConfig = {
    ...currentThemeConfig,
    baseId: themeBaseSelect.value
  };
  renderThemeSelectors(nextConfig);
  await chrome.runtime.sendMessage({
    type: 'UPDATE_THEME_CONFIG',
    payload: { themeConfig: currentThemeConfig }
  });
});

themeAccentSelect.addEventListener('change', async () => {
  const nextConfig = {
    ...currentThemeConfig,
    accentId: themeAccentSelect.value
  };
  renderThemeSelectors(nextConfig);
  await chrome.runtime.sendMessage({
    type: 'UPDATE_THEME_CONFIG',
    payload: { themeConfig: currentThemeConfig }
  });
});

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_LIBRARY_DATA' });
    if (response?.ok && response.state) {
      renderState(response.state);
    }
  } catch (err) {
    showError('Failed to load extension state.');
  }
});
