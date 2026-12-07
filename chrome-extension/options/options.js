'use strict';

document.addEventListener('DOMContentLoaded', async () => {
  const ruleForm = document.getElementById('ruleForm');
  const ruleIdInput = document.getElementById('ruleId');
  const targetSiteInput = document.getElementById('targetSite');
  const linkDomainInput = document.getElementById('linkDomain');
  const includeAnyInput = document.getElementById('includeAny');
  const includeAllInput = document.getElementById('includeAll');
  const formTitle = document.getElementById('formTitle');
  const saveBtn = document.getElementById('saveBtn');
  const cancelEditBtn = document.getElementById('cancelEditBtn');
  const rulesList = document.getElementById('rulesList');
  const ruleCount = document.getElementById('ruleCount');
  const presetRulesBtn = document.getElementById('presetRulesBtn');
  const smartFallbackToggle = document.getElementById('smartFallbackToggle');

  let rules = [];

  // Apply PopcornClub theme
  try {
    const { themeConfig } = await chrome.storage.local.get(['themeConfig']);
    if (themeConfig) {
      window.PopcornTheme?.applyExtensionTheme(themeConfig);
    } else {
      window.PopcornTheme?.applyExtensionTheme({ theme: 'dark', baseId: 'slate', accentId: 'blue' });
    }
  } catch (err) {
    // Fallback default
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.themeConfig?.newValue) {
      window.PopcornTheme?.applyExtensionTheme(changes.themeConfig.newValue);
    }
    if (areaName === 'sync' && changes.linkRules) {
      rules = changes.linkRules.newValue || [];
      renderRules();
    }
    if (areaName === 'sync' && changes.smartFallbackEnabled !== undefined) {
      smartFallbackToggle.checked = changes.smartFallbackEnabled.newValue !== false;
    }
  });

  await loadRules();

  smartFallbackToggle.addEventListener('change', () => {
    chrome.storage.sync.set({ smartFallbackEnabled: smartFallbackToggle.checked });
  });

  presetRulesBtn.addEventListener('click', () => {
    const presets = [
      {
        id: `preset_media_${Date.now()}`,
        targetSite: '',
        linkDomain: 'http',
        includeAny: ['.mkv', '.mp4', '.avi', '.m4v', '.rar', '.zip', '.7z'],
        includeAll: []
      },
      {
        id: `preset_rg_${Date.now() + 1}`,
        targetSite: '',
        linkDomain: 'rapidgator.net',
        includeAny: [],
        includeAll: []
      },
      {
        id: `preset_1f_${Date.now() + 2}`,
        targetSite: '',
        linkDomain: '1fichier.com',
        includeAny: [],
        includeAll: []
      },
      {
        id: `preset_nf_${Date.now() + 3}`,
        targetSite: '',
        linkDomain: 'nitroflare.com',
        includeAny: [],
        includeAll: []
      }
    ];

    for (const preset of presets) {
      const exists = rules.some(
        (r) =>
          (r.targetSite || '') === preset.targetSite &&
          r.linkDomain.toLowerCase() === preset.linkDomain.toLowerCase() &&
          JSON.stringify(r.includeAny) === JSON.stringify(preset.includeAny)
      );
      if (!exists) {
        rules.push(preset);
      }
    }

    saveRulesToStorage();
  });

  ruleForm.addEventListener('submit', (e) => {
    e.preventDefault();

    const id = ruleIdInput.value || Date.now().toString();
    const targetSite = targetSiteInput.value.trim().toLowerCase();
    const linkDomain = linkDomainInput.value.trim().toLowerCase();

    const includeAny = includeAnyInput.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const includeAll = includeAllInput.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const newRule = {
      id,
      targetSite,
      linkDomain,
      includeAny,
      includeAll
    };

    const existingIndex = rules.findIndex((r) => r.id === id);
    if (existingIndex >= 0) {
      rules[existingIndex] = newRule;
    } else {
      rules.push(newRule);
    }

    saveRulesToStorage();
    resetForm();
  });

  cancelEditBtn.addEventListener('click', () => {
    resetForm();
  });

  async function loadRules() {
    try {
      const result = await chrome.storage.sync.get(['linkRules', 'smartFallbackEnabled']);
      rules = result.linkRules || [];
      smartFallbackToggle.checked = result.smartFallbackEnabled !== false;
      renderRules();
    } catch (err) {
      rules = [];
      renderRules();
    }
  }

  function saveRulesToStorage() {
    chrome.storage.sync.set({ linkRules: rules }, () => {
      renderRules();
    });
  }

  function renderRules() {
    ruleCount.textContent = `${rules.length} ${rules.length === 1 ? 'rule' : 'rules'}`;

    if (rules.length === 0) {
      rulesList.innerHTML =
        '<div class="empty-state">No custom rules configured yet. Add one above or click "+ Load Media Presets"!</div>';
      return;
    }

    rulesList.innerHTML = '';

    rules.forEach((rule) => {
      const item = document.createElement('div');
      item.className = 'rule-item';

      const siteLabel = rule.targetSite ? escapeHtml(rule.targetSite) : 'Any Website (*)';

      let filtersHtml = '';
      if (rule.includeAny && rule.includeAny.length > 0) {
        filtersHtml += `<span class="filter-tag"><strong>ANY:</strong> ${escapeHtml(rule.includeAny.join(', '))}</span>`;
      }
      if (rule.includeAll && rule.includeAll.length > 0) {
        filtersHtml += `<span class="filter-tag"><strong>ALL:</strong> ${escapeHtml(rule.includeAll.join(', '))}</span>`;
      }
      if (!filtersHtml) {
        filtersHtml = '<span class="filter-tag">No keyword filters (All matching domain links)</span>';
      }

      item.innerHTML = `
        <div class="rule-details">
          <div class="rule-main">
            <span class="rule-site">${siteLabel}</span>
            <span class="rule-arrow">➔</span>
            <span class="rule-domain">${escapeHtml(rule.linkDomain)}</span>
          </div>
          <div class="rule-filters">
            ${filtersHtml}
          </div>
        </div>
        <div class="rule-actions">
          <button type="button" class="btn edit-btn" data-id="${escapeHtml(rule.id)}">Edit</button>
          <button type="button" class="btn danger-btn" data-id="${escapeHtml(rule.id)}">Delete</button>
        </div>
      `;

      const editBtn = item.querySelector('.edit-btn');
      const deleteBtn = item.querySelector('.danger-btn');

      editBtn.addEventListener('click', () => startEditRule(rule.id));
      deleteBtn.addEventListener('click', () => deleteRule(rule.id));

      rulesList.appendChild(item);
    });
  }

  function startEditRule(id) {
    const rule = rules.find((r) => r.id === id);
    if (!rule) return;

    ruleIdInput.value = rule.id;
    targetSiteInput.value = rule.targetSite || '';
    linkDomainInput.value = rule.linkDomain || '';
    includeAnyInput.value = (rule.includeAny || []).join(', ');
    includeAllInput.value = (rule.includeAll || []).join(', ');

    formTitle.textContent = 'Edit Link Rule';
    saveBtn.textContent = 'Update Rule';
    cancelEditBtn.classList.remove('hidden');

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function deleteRule(id) {
    rules = rules.filter((r) => r.id !== id);
    saveRulesToStorage();
    if (ruleIdInput.value === id) {
      resetForm();
    }
  }

  function resetForm() {
    ruleForm.reset();
    ruleIdInput.value = '';
    formTitle.textContent = 'Add New Link Rule';
    saveBtn.textContent = 'Save Rule';
    cancelEditBtn.classList.add('hidden');
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
});
