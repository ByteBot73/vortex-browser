const { ipcRenderer } = require('electron');

const tabsEl = document.getElementById('tabs');
const viewportEl = document.getElementById('viewport');
const urlBar = document.getElementById('url-bar');
const omniboxContainer = document.getElementById('omnibox-container');
const autocompleteDropdown = document.getElementById('autocomplete-dropdown');
const securityIcon = document.getElementById('security-icon');
const progressEl = document.getElementById('progress');
const chromeMenu = document.getElementById('chrome-menu');
const dotsBtn = document.getElementById('dots-menu-btn');
const bookmarkBtn = document.getElementById('bookmark-btn');
const sideDrawer = document.getElementById('side-drawer');
const drawerTitle = document.getElementById('drawer-title');
const drawerContent = document.getElementById('drawer-content');
const settingsModal = document.getElementById('settings-modal');

// Docked DevTools elements
const workspaceEl = document.getElementById('workspace');
const devtoolsBody = document.getElementById('devtools-body');
const devtoolsResizer = document.getElementById('devtools-resizer');
const devtoolsTargetTitle = document.getElementById('devtools-target-title');

// Persistent Storage
let config = JSON.parse(localStorage.getItem('vortex_config')) || {
  homepage: document.body.dataset.home || 'https://www.google.com',
  searchEngine: 'https://www.google.com/search?q='
};
let bookmarks = JSON.parse(localStorage.getItem('vortex_bookmarks')) || [];
let historyList = JSON.parse(localStorage.getItem('vortex_history')) || [];
let downloadsList = [];

let tabs = [];
let activeTabId = null;
let tabCounter = 0;
let currentZoom = 1.0;

// Autocomplete state
let suggestions = [];
let selectedSuggestionIdx = -1;
let suggestDebounce = null;

// Docked DevTools state
let devtoolsOpen = false;

function winControl(action) {
  ipcRenderer.send('window-control', action);
}

/* =========================================================
   TAB MANAGEMENT
========================================================= */
function createTab(url = config.homepage) {
  const id = ++tabCounter;

  const tabBtn = document.createElement('div');
  tabBtn.className = 'tab';
  tabBtn.dataset.id = id;
  tabBtn.innerHTML = `
    <span class="tab-title">New Tab</span>
    <span class="tab-close">✕</span>
  `;

  tabBtn.addEventListener('click', (e) => {
    if (e.target.classList.contains('tab-close')) {
      closeTab(id);
    } else {
      switchTab(id);
    }
  });

  tabsEl.appendChild(tabBtn);

  const webview = document.createElement('webview');
  webview.src = url;
  webview.dataset.id = id;
  webview.setAttribute('allowpopups', '');

  webview.addEventListener('dom-ready', () => {
    webview.dataset.ready = 'true';
    if (activeTabId === id && devtoolsOpen) {
      attachDevToolsToActiveTab();
    }
  });

  webview.addEventListener('page-title-updated', (e) => {
    tabBtn.querySelector('.tab-title').textContent = e.title;
    if (activeTabId === id && devtoolsOpen) {
      devtoolsTargetTitle.textContent = e.title;
    }
  });

  webview.addEventListener('did-navigate', (e) => {
    if (activeTabId === id && document.activeElement !== urlBar) {
      updateAddressBar(e.url);
    }
    recordHistory(e.url, webview.getTitle() || e.url);
  });

  webview.addEventListener('did-navigate-in-page', (e) => {
    if (activeTabId === id && e.isMainFrame && document.activeElement !== urlBar) {
      updateAddressBar(e.url);
    }
  });

  webview.addEventListener('did-start-loading', () => {
    if (activeTabId === id) {
      progressEl.style.opacity = '1';
      progressEl.style.width = '65%';
    }
  });

  webview.addEventListener('did-stop-loading', () => {
    if (activeTabId === id) {
      progressEl.style.width = '100%';
      setTimeout(() => {
        progressEl.style.opacity = '0';
        progressEl.style.width = '0%';
      }, 220);
    }
  });

  webview.addEventListener('new-window', (e) => {
    createTab(e.url);
  });

  viewportEl.appendChild(webview);
  tabs.push({ id, tabBtn, webview });
  switchTab(id);
}

function switchTab(id) {
  activeTabId = id;
  hideAutocomplete();

  tabs.forEach(t => {
    const isTarget = t.id === id;
    t.tabBtn.classList.toggle('active', isTarget);
    t.webview.classList.toggle('active', isTarget);
    if (isTarget) {
      updateAddressBar(t.webview.getURL() || '');
      if (devtoolsOpen) attachDevToolsToActiveTab();
    }
  });
}

function closeTab(id) {
  if (tabs.length === 1) {
    winControl('close');
    return;
  }
  const idx = tabs.findIndex(t => t.id === id);
  const [removed] = tabs.splice(idx, 1);

  removed.tabBtn.classList.add('closing');
  setTimeout(() => {
    removed.tabBtn.remove();
    removed.webview.remove();
  }, 150);

  if (activeTabId === id) {
    const nextTab = tabs[Math.max(0, idx - 1)];
    switchTab(nextTab.id);
  }
}

function getActiveWebview() {
  const tab = tabs.find(t => t.id === activeTabId);
  return tab ? tab.webview : null;
}

/* =========================================================
   OMNIBOX & LIVE CHROME-STYLE AUTOCOMPLETE
========================================================= */
function updateAddressBar(url) {
  urlBar.value = url;
  securityIcon.textContent = url.startsWith('https://') ? '🔒' : '🔍';
  const isBookmarked = bookmarks.some(b => b.url === url);
  bookmarkBtn.textContent = isBookmarked ? '★' : '☆';
  bookmarkBtn.classList.toggle('saved', isBookmarked);
}

document.getElementById('omnibox-wrapper').addEventListener('mousedown', (e) => {
  if (e.target !== bookmarkBtn && e.target !== urlBar) {
    e.preventDefault();
    urlBar.focus();
    urlBar.select();
  }
});

urlBar.addEventListener('focus', () => {
  urlBar.select();
  if (urlBar.value.trim()) {
    triggerAutocomplete(urlBar.value.trim());
  }
});

urlBar.addEventListener('input', () => {
  const query = urlBar.value.trim();
  if (!query) {
    hideAutocomplete();
    return;
  }
  triggerAutocomplete(query);
});

urlBar.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    if (!suggestions.length) return;
    e.preventDefault();
    selectedSuggestionIdx = (selectedSuggestionIdx + 1) % suggestions.length;
    renderAutocomplete();
    urlBar.value = suggestions[selectedSuggestionIdx].value;
  } else if (e.key === 'ArrowUp') {
    if (!suggestions.length) return;
    e.preventDefault();
    selectedSuggestionIdx = (selectedSuggestionIdx - 1 + suggestions.length) % suggestions.length;
    renderAutocomplete();
    urlBar.value = suggestions[selectedSuggestionIdx].value;
  } else if (e.key === 'Escape') {
    hideAutocomplete();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const chosen = selectedSuggestionIdx >= 0 ? suggestions[selectedSuggestionIdx].value : urlBar.value;
    hideAutocomplete();
    navigate(chosen);
    urlBar.blur();
  }
});

function triggerAutocomplete(query) {
  clearTimeout(suggestDebounce);
  suggestDebounce = setTimeout(async () => {
    const lower = query.toLowerCase();
    const localMatches = [];

    bookmarks.forEach(b => {
      if (b.title.toLowerCase().includes(lower) || b.url.toLowerCase().includes(lower)) {
        localMatches.push({ type: 'bookmark', title: b.title, url: b.url, value: b.url });
      }
    });

    const seenUrls = new Set(localMatches.map(m => m.url));
    historyList.forEach(h => {
      if (!seenUrls.has(h.url) && (h.title.toLowerCase().includes(lower) || h.url.toLowerCase().includes(lower))) {
        seenUrls.add(h.url);
        localMatches.push({ type: 'history', title: h.title, url: h.url, value: h.url });
      }
    });

    const remoteQueries = await ipcRenderer.invoke('fetch-suggestions', query);
    const searchMatches = remoteQueries.map(q => ({
      type: 'search',
      title: q,
      url: '',
      value: q
    }));

    suggestions = [...localMatches.slice(0, 3), ...searchMatches].slice(0, 7);
    selectedSuggestionIdx = -1;
    renderAutocomplete();
  }, 110);
}

function renderAutocomplete() {
  if (!suggestions.length) {
    hideAutocomplete();
    return;
  }

  autocompleteDropdown.innerHTML = suggestions.map((item, idx) => {
    const icon = item.type === 'bookmark' ? '★' : item.type === 'history' ? '🕒' : '🔍';
    return `
      <div class="suggestion-item ${idx === selectedSuggestionIdx ? 'selected' : ''}" data-idx="${idx}">
        <div class="suggestion-left">
          <span class="suggestion-icon">${icon}</span>
          <span class="suggestion-text">${escapeHtml(item.title)}</span>
        </div>
        ${item.url ? `<span class="suggestion-sub">${escapeHtml(item.url)}</span>` : ''}
      </div>
    `;
  }).join('');

  autocompleteDropdown.querySelectorAll('.suggestion-item').forEach(el => {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const item = suggestions[Number(el.dataset.idx)];
      hideAutocomplete();
      navigate(item.value);
    });
  });

  autocompleteDropdown.classList.add('open');
  omniboxContainer.classList.add('has-dropdown');
}

function hideAutocomplete() {
  suggestions = [];
  selectedSuggestionIdx = -1;
  autocompleteDropdown.classList.remove('open');
  omniboxContainer.classList.remove('has-dropdown');
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function navigate(input) {
  const wv = getActiveWebview();
  if (!wv || !input.trim()) return;

  let target = input.trim();
  if (target.includes('.') && !target.includes(' ')) {
    if (!/^https?:\/\//i.test(target)) target = 'https://' + target;
  } else {
    target = config.searchEngine + encodeURIComponent(target);
  }
  urlBar.value = target;
  wv.loadURL(target);
}

function recordHistory(url, title) {
  if (!url || url.startsWith('data:')) return;
  historyList.unshift({ url, title, time: new Date().toLocaleTimeString() });
  historyList = historyList.slice(0, 100);
  localStorage.setItem('vortex_history', JSON.stringify(historyList));
}

/* =========================================================
   DOCKED CHROME-STYLE DEVTOOLS (F12)
========================================================= */
function getDevToolsBounds() {
  const rect = devtoolsBody.getBoundingClientRect();
  return {
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height
  };
}

function syncDevToolsBounds() {
  if (!devtoolsOpen) return;
  const overlayVisible =
    chromeMenu.classList.contains('open') ||
    sideDrawer.classList.contains('open') ||
    settingsModal.classList.contains('open');

  if (overlayVisible) {
    ipcRenderer.send('resize-docked-devtools', { x: 0, y: 0, width: 0, height: 0 });
  } else {
    ipcRenderer.send('resize-docked-devtools', getDevToolsBounds());
  }
}

function toggleDevTools() {
  if (devtoolsOpen) {
    closeDevTools();
  } else {
    openDevTools();
  }
}

function openDevTools() {
  devtoolsOpen = true;
  workspaceEl.classList.add('devtools-open');
  // Wait two frames so CSS flex layout finishes calculating .devtools-body size
  requestAnimationFrame(() => {
    requestAnimationFrame(() => attachDevToolsToActiveTab());
  });
}

function closeDevTools() {
  devtoolsOpen = false;
  workspaceEl.classList.remove('devtools-open');
  const wv = getActiveWebview();
  ipcRenderer.send('close-docked-devtools', wv?.dataset.ready === 'true' ? wv.getWebContentsId() : null);
}

function attachDevToolsToActiveTab() {
  const targetWv = getActiveWebview();
  if (!targetWv) return;

  if (targetWv.dataset.ready !== 'true') {
    devtoolsTargetTitle.textContent = 'Loading Page...';
    targetWv.addEventListener('dom-ready', () => attachDevToolsToActiveTab(), { once: true });
    return;
  }

  devtoolsTargetTitle.textContent = targetWv.getTitle() || 'Inspecting Page';
  ipcRenderer.send('open-docked-devtools', {
    targetId: targetWv.getWebContentsId(),
    bounds: getDevToolsBounds()
  });
}

// Shortcut forwarded from main process (works even when focus is inside a webpage)
ipcRenderer.on('toggle-devtools-shortcut', () => {
  toggleDevTools();
});

document.getElementById('devtools-btn').onclick = toggleDevTools;
document.getElementById('devtools-close-btn').onclick = closeDevTools;
document.getElementById('devtools-dock-btn').onclick = () => {
  workspaceEl.classList.toggle('dock-bottom');
  requestAnimationFrame(() => requestAnimationFrame(syncDevToolsBounds));
};

window.addEventListener('resize', syncDevToolsBounds);

// Draggable Resizer for Docked DevTools
let isResizing = false;
devtoolsResizer.addEventListener('mousedown', () => {
  isResizing = true;
  devtoolsResizer.classList.add('dragging');
  document.body.style.cursor = workspaceEl.classList.contains('dock-bottom') ? 'row-resize' : 'col-resize';
});

window.addEventListener('mousemove', (e) => {
  if (!isResizing) return;
  const panel = document.getElementById('devtools-panel');
  const rect = workspaceEl.getBoundingClientRect();

  if (workspaceEl.classList.contains('dock-bottom')) {
    const newHeight = Math.max(160, Math.min(rect.height - 180, rect.bottom - e.clientY));
    panel.style.height = `${newHeight}px`;
  } else {
    const newWidth = Math.max(280, Math.min(rect.width - 280, rect.right - e.clientX));
    panel.style.width = `${newWidth}px`;
  }
  syncDevToolsBounds();
});

window.addEventListener('mouseup', () => {
  if (isResizing) {
    isResizing = false;
    devtoolsResizer.classList.remove('dragging');
    document.body.style.cursor = '';
    syncDevToolsBounds();
  }
});

/* =========================================================
   TOOLBAR, BOOKMARKS, 3-DOTS MENU & DRAWERS
========================================================= */
document.getElementById('new-tab').onclick = () => createTab();
document.getElementById('back').onclick = () => getActiveWebview()?.goBack();
document.getElementById('forward').onclick = () => getActiveWebview()?.goForward();
document.getElementById('reload').onclick = () => getActiveWebview()?.reload();
document.getElementById('home').onclick = () => getActiveWebview()?.loadURL(config.homepage);

bookmarkBtn.onclick = () => {
  const wv = getActiveWebview();
  if (!wv) return;
  const url = wv.getURL();
  const title = wv.getTitle() || url;
  const existingIdx = bookmarks.findIndex(b => b.url === url);

  if (existingIdx >= 0) {
    bookmarks.splice(existingIdx, 1);
  } else {
    bookmarks.unshift({ url, title });
  }
  localStorage.setItem('vortex_bookmarks', JSON.stringify(bookmarks));
  updateAddressBar(url);
};

dotsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  hideAutocomplete();
  chromeMenu.classList.toggle('open');
  syncDevToolsBounds();
});

document.addEventListener('mousedown', (e) => {
  if (!chromeMenu.contains(e.target) && e.target !== dotsBtn) {
    chromeMenu.classList.remove('open');
    syncDevToolsBounds();
  }
  if (!omniboxContainer.contains(e.target)) {
    hideAutocomplete();
  }
});

function applyZoom() {
  const wv = getActiveWebview();
  if (wv) wv.setZoomFactor(currentZoom);
  document.getElementById('zoom-level').textContent = `${Math.round(currentZoom * 100)}%`;
}

document.getElementById('zoom-in').onclick = (e) => {
  e.stopPropagation();
  currentZoom = Math.min(2.5, +(currentZoom + 0.1).toFixed(1));
  applyZoom();
};
document.getElementById('zoom-out').onclick = (e) => {
  e.stopPropagation();
  currentZoom = Math.max(0.5, +(currentZoom - 0.1).toFixed(1));
  applyZoom();
};
document.getElementById('zoom-reset').onclick = (e) => {
  e.stopPropagation();
  currentZoom = 1.0;
  applyZoom();
};

document.getElementById('menu-new-tab').onclick = () => {
  chromeMenu.classList.remove('open');
  syncDevToolsBounds();
  createTab();
};
document.getElementById('menu-new-win').onclick = () => {
  chromeMenu.classList.remove('open');
  syncDevToolsBounds();
  ipcRenderer.send('new-window');
};
document.getElementById('menu-bookmarks').onclick = () => {
  chromeMenu.classList.remove('open');
  openDrawer('Bookmarks', bookmarks);
};
document.getElementById('menu-history').onclick = () => {
  chromeMenu.classList.remove('open');
  openDrawer('History', historyList);
};
document.getElementById('menu-downloads').onclick = () => {
  chromeMenu.classList.remove('open');
  openDrawer('Downloads', downloadsList.map(d => ({ title: d.filename, url: d.url })));
};
document.getElementById('menu-devtools').onclick = () => {
  chromeMenu.classList.remove('open');
  syncDevToolsBounds();
  toggleDevTools();
};
document.getElementById('menu-settings').onclick = () => {
  chromeMenu.classList.remove('open');
  document.getElementById('setting-homepage').value = config.homepage;
  document.getElementById('setting-search').value = config.searchEngine;
  settingsModal.classList.add('open');
  syncDevToolsBounds();
};
document.getElementById('menu-exit').onclick = () => {
  ipcRenderer.send('quit-app');
};

function openDrawer(title, items) {
  drawerTitle.textContent = title;
  drawerContent.innerHTML = items.length
    ? items.map(item => `
        <div class="drawer-item" data-url="${item.url}">
          <div class="drawer-item-title">${escapeHtml(item.title)}</div>
          <div class="drawer-item-url">${escapeHtml(item.url)}</div>
        </div>
      `).join('')
    : `<p style="color:#71717a; font-size:13px; padding:10px;">Nothing here yet.</p>`;

  drawerContent.querySelectorAll('.drawer-item').forEach(el => {
    el.onclick = () => {
      createTab(el.dataset.url);
      sideDrawer.classList.remove('open');
      syncDevToolsBounds();
    };
  });

  sideDrawer.classList.add('open');
  syncDevToolsBounds();
}

document.getElementById('close-drawer').onclick = () => {
  sideDrawer.classList.remove('open');
  syncDevToolsBounds();
};

document.getElementById('close-settings').onclick = () => {
  settingsModal.classList.remove('open');
  syncDevToolsBounds();
};
document.getElementById('save-settings-btn').onclick = () => {
  config.homepage = document.getElementById('setting-homepage').value.trim() || 'https://www.google.com';
  config.searchEngine = document.getElementById('setting-search').value;
  localStorage.setItem('vortex_config', JSON.stringify(config));
  settingsModal.classList.remove('open');
  syncDevToolsBounds();
};
document.getElementById('clear-history-btn').onclick = () => {
  historyList = [];
  localStorage.removeItem('vortex_history');
};
document.getElementById('clear-bookmarks-btn').onclick = () => {
  bookmarks = [];
  localStorage.removeItem('vortex_bookmarks');
  updateAddressBar(getActiveWebview()?.getURL() || '');
};

ipcRenderer.on('download-started', (event, file) => {
  downloadsList.unshift(file);
});

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 't') { e.preventDefault(); createTab(); }
  if (e.ctrlKey && e.key.toLowerCase() === 'n') { e.preventDefault(); ipcRenderer.send('new-window'); }
  if (e.ctrlKey && e.key.toLowerCase() === 'w') { e.preventDefault(); closeTab(activeTabId); }
  if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); urlBar.focus(); urlBar.select(); }
  if (e.ctrlKey && e.key.toLowerCase() === 'b') { e.preventDefault(); openDrawer('Bookmarks', bookmarks); }
  if (e.ctrlKey && e.key.toLowerCase() === 'h') { e.preventDefault(); openDrawer('History', historyList); }
  if (e.ctrlKey && e.key.toLowerCase() === 'j') { e.preventDefault(); openDrawer('Downloads', downloadsList.map(d => ({ title: d.filename, url: d.url }))); }
});


/* =========================================================
   AUTO-UPDATER UI HANDLERS
========================================================= */
const updateToast = document.getElementById('update-toast');
const updateText = document.getElementById('update-text');
const restartUpdateBtn = document.getElementById('restart-update-btn');

document.getElementById('menu-check-update')?.addEventListener('click', () => {
  chromeMenu.classList.remove('open');
  syncDevToolsBounds();
  updateText.textContent = 'Checking for updates...';
  restartUpdateBtn.style.display = 'none';
  updateToast.classList.add('open');
  ipcRenderer.send('check-for-updates');
});

document.getElementById('dismiss-update-btn').onclick = () => {
  updateToast.classList.remove('open');
};

restartUpdateBtn.onclick = () => {
  ipcRenderer.send('install-update-now');
};

ipcRenderer.on('update-status', (event, data) => {
  if (data.state === 'checking') return; // Silent background check unless user clicked menu

  updateText.textContent = data.text;
  restartUpdateBtn.style.display = data.state === 'downloaded' ? 'inline-block' : 'none';
  updateToast.classList.add('open');

  if (data.state === 'none') {
    setTimeout(() => updateToast.classList.remove('open'), 3000);
  }
});
// Launch initial tab


/* =========================================================
   VORTEX SHIELD (AD & TRACKER BLOCKER)
========================================================= */
const adblockBtn = document.getElementById('adblock-btn');
const adblockCountEl = document.getElementById('adblock-count');

function renderShieldUI(enabled, count) {
  adblockBtn.classList.toggle('active', enabled);
  adblockCountEl.textContent = enabled ? count.toLocaleString() : 'OFF';
  adblockBtn.title = enabled
    ? `Vortex Shield ON — ${count.toLocaleString()} ads & trackers blocked (Click to disable)`
    : 'Vortex Shield OFF (Click to enable)';
}

// Sync initial state (persisted preference)
(async () => {
  const savedPref = localStorage.getItem('vortex_adblock_enabled');
  const desiredState = savedPref === null ? true : savedPref === 'true';
  const state = await ipcRenderer.invoke('toggle-adblocker', desiredState);
  renderShieldUI(state.enabled, state.count);
})();

adblockBtn.addEventListener('click', async () => {
  const state = await ipcRenderer.invoke('toggle-adblocker');
  localStorage.setItem('vortex_adblock_enabled', String(state.enabled));
  renderShieldUI(state.enabled, state.count);

  // Reload active tab so changes apply immediately
  getActiveWebview()?.reload();
});

ipcRenderer.on('adblocker-stats', (event, state) => {
  renderShieldUI(state.enabled, state.count);
});
createTab(config.homepage);