const state = {
  folders: [],
  games: [],
  activeTab: 'library', // 'library' | 'favorites' | 'recent'
  sidebarFilter: 'all', // 'all' | 'favorites' | 'hidden'
  searchQuery: '',
  sortBy: 'name',
  selectedGameId: null,
  contextGameId: null,
  renamingGameId: null
};

// DOM references
const el = {
  totalCount: document.getElementById('total-count'),
  searchInput: document.getElementById('search-input'),
  searchClear: document.getElementById('search-clear'),
  sidebarList: document.getElementById('sidebar-list'),
  btnHome: document.getElementById('btn-home'),

  emptyState: document.getElementById('empty-state'),
  libraryView: document.getElementById('library-view'),
  detailView: document.getElementById('detail-view'),

  recentShelfSection: document.getElementById('recent-shelf-section'),
  recentShelf: document.getElementById('recent-shelf'),
  recentCountLabel: document.getElementById('recent-count-label'),
  gridHeading: document.getElementById('grid-heading'),
  gridCountLabel: document.getElementById('grid-count-label'),
  gamesGrid: document.getElementById('games-grid'),
  sortSelect: document.getElementById('sort-select'),

  detailHeroBg: document.getElementById('detail-hero-bg'),
  detailIconFrame: document.getElementById('detail-icon-frame'),
  detailBadges: document.getElementById('detail-badges'),
  detailTitle: document.getElementById('detail-title'),
  detailPath: document.getElementById('detail-path'),
  detailPlayBtn: document.getElementById('detail-play-btn'),
  detailLastPlayed: document.getElementById('detail-last-played'),
  detailPlaytime: document.getElementById('detail-playtime'),
  detailFavBtn: document.getElementById('detail-fav-btn'),
  detailCoverBtn: document.getElementById('detail-cover-btn'),
  detailFolderBtn: document.getElementById('detail-folder-btn'),
  detailRenameBtn: document.getElementById('detail-rename-btn'),
  detailHideBtn: document.getElementById('detail-hide-btn'),
  detailResetCoverBtn: document.getElementById('detail-reset-cover-btn'),
  detailRemoveManualBtn: document.getElementById('detail-remove-manual-btn'),
  infoLaunchPath: document.getElementById('info-launch-path'),
  infoWorkingDir: document.getElementById('info-working-dir'),
  infoSourceFolder: document.getElementById('info-source-folder'),
  infoType: document.getElementById('info-type'),

  contextMenu: document.getElementById('context-menu'),
  foldersModal: document.getElementById('folders-modal'),
  modalFolderList: document.getElementById('modal-folder-list'),
  renameModal: document.getElementById('rename-modal'),
  renameInput: document.getElementById('rename-input'),
  toastContainer: document.getElementById('toast-container')
};

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

function getCardGradient(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) % 360;
  }
  const hue1 = (hash % 60) + 195; // Cool steel/ocean blue-teal Steam range
  const hue2 = (hue1 + 25) % 360;
  return `linear-gradient(155deg, hsl(${hue1}, 38%, 24%) 0%, hsl(${hue2}, 42%, 13%) 100%)`;
}

function getMonogram(name) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function formatPlayTime(seconds) {
  if (!seconds || seconds < 60) return seconds > 0 ? '< 1 min' : '0 mins';
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'}`;
  const hrs = (mins / 60).toFixed(1);
  return `${hrs} hrs`;
}

function formatLastPlayed(timestamp) {
  if (!timestamp) return 'Never';
  const diffMs = Date.now() - timestamp;
  const mins = Math.floor(diffMs / 60000);
  if (mins < 2) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const d = new Date(timestamp);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function getVisibleGames() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.games.filter((g) => {
    if (state.sidebarFilter === 'hidden') {
      if (!g.hidden) return false;
    } else {
      if (g.hidden) return false;
    }

    if (state.sidebarFilter === 'favorites' || state.activeTab === 'favorites') {
      if (!g.favorite) return false;
    }

    if (state.activeTab === 'recent' && !g.lastPlayed) {
      return false;
    }

    if (q && !g.name.toLowerCase().includes(q)) return false;
    return true;
  });
}

function sortGames(games) {
  const copy = [...games];
  if (state.sortBy === 'recent' || state.activeTab === 'recent') {
    copy.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || a.name.localeCompare(b.name));
  } else if (state.sortBy === 'playtime') {
    copy.sort((a, b) => (b.playTimeSec || 0) - (a.playTimeSec || 0) || a.name.localeCompare(b.name));
  } else if (state.sortBy === 'favorites') {
    copy.sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name));
  } else {
    copy.sort((a, b) => a.name.localeCompare(b.name));
  }
  return copy;
}

function renderSidebar() {
  const nonHiddenCount = state.games.filter((g) => !g.hidden).length;
  el.totalCount.textContent = nonHiddenCount;

  const q = state.searchQuery.trim().toLowerCase();
  const listGames = state.games.filter((g) => {
    if (state.sidebarFilter === 'hidden') return g.hidden && (!q || g.name.toLowerCase().includes(q));
    if (g.hidden) return false;
    if (state.sidebarFilter === 'favorites' && !g.favorite) return false;
    if (q && !g.name.toLowerCase().includes(q)) return false;
    return true;
  });

  el.sidebarList.innerHTML = '';
  if (listGames.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-empty';
    empty.textContent = state.games.length === 0 ? 'No games added yet' : 'No matching games';
    el.sidebarList.appendChild(empty);
    return;
  }

  for (const game of listGames) {
    const item = document.createElement('div');
    item.className = 'sidebar-item';
    if (game.id === state.selectedGameId) item.classList.add('active');
    if (game.isRunning) item.classList.add('running');

    if (game.iconDataUrl) {
      const img = document.createElement('img');
      img.className = 'sidebar-game-icon';
      img.src = game.iconDataUrl;
      img.alt = '';
      item.appendChild(img);
    } else {
      const fb = document.createElement('div');
      fb.className = 'sidebar-game-fallback';
      fb.style.background = getCardGradient(game.name);
      fb.textContent = getMonogram(game.name);
      item.appendChild(fb);
    }

    const label = document.createElement('span');
    label.className = 'sidebar-game-name';
    label.textContent = game.name;
    item.appendChild(label);

    if (game.isRunning) {
      const dot = document.createElement('span');
      dot.className = 'running-dot';
      dot.title = 'Running';
      item.appendChild(dot);
    } else if (game.favorite) {
      const star = document.createElement('span');
      star.className = 'sidebar-star';
      star.innerHTML = '&#9733;';
      item.appendChild(star);
    }

    item.addEventListener('click', () => openGameDetail(game.id));
    item.addEventListener('dblclick', () => triggerLaunch(game.id));
    item.addEventListener('contextmenu', (e) => openContextMenu(e, game.id));

    el.sidebarList.appendChild(item);
  }
}

function renderRecentShelf() {
  const recent = state.games
    .filter((g) => !g.hidden && g.lastPlayed)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, 4);

  if (recent.length === 0 || state.activeTab !== 'library' || state.searchQuery.trim()) {
    el.recentShelfSection.classList.add('hidden');
    return;
  }

  el.recentShelfSection.classList.remove('hidden');
  el.recentCountLabel.textContent = `${recent.length} recently played`;
  el.recentShelf.innerHTML = '';

  for (const game of recent) {
    const card = document.createElement('div');
    card.className = 'recent-card';

    const bg = document.createElement('div');
    bg.className = 'recent-card-bg';
    if (game.coverDataUrl || game.iconDataUrl) {
      bg.style.backgroundImage = `url("${game.coverDataUrl || game.iconDataUrl}")`;
    } else {
      bg.style.background = getCardGradient(game.name);
    }
    card.appendChild(bg);

    const content = document.createElement('div');
    content.className = 'recent-card-content';

    if (game.iconDataUrl) {
      const icon = document.createElement('img');
      icon.className = 'recent-icon';
      icon.src = game.iconDataUrl;
      icon.alt = game.name;
      content.appendChild(icon);
    }

    const info = document.createElement('div');
    info.className = 'recent-info';
    const title = document.createElement('h3');
    title.textContent = game.name;
    const meta = document.createElement('p');
    meta.textContent = `${formatLastPlayed(game.lastPlayed)} • ${formatPlayTime(game.playTimeSec)}`;
    info.appendChild(title);
    info.appendChild(meta);
    content.appendChild(info);

    card.appendChild(content);
    card.addEventListener('click', () => openGameDetail(game.id));
    card.addEventListener('dblclick', () => triggerLaunch(game.id));
    card.addEventListener('contextmenu', (e) => openContextMenu(e, game.id));
    el.recentShelf.appendChild(card);
  }
}

function renderLibraryGrid() {
  const games = sortGames(getVisibleGames());

  if (state.activeTab === 'favorites') el.gridHeading.textContent = 'FAVORITE GAMES';
  else if (state.activeTab === 'recent') el.gridHeading.textContent = 'RECENTLY PLAYED';
  else if (state.sidebarFilter === 'hidden') el.gridHeading.textContent = 'HIDDEN GAMES';
  else el.gridHeading.textContent = 'ALL GAMES';

  el.gridCountLabel.textContent = `${games.length} game${games.length === 1 ? '' : 's'}`;
  el.gamesGrid.innerHTML = '';

  for (const game of games) {
    const card = document.createElement('div');
    card.className = 'game-card';

    if (game.coverDataUrl) {
      const cover = document.createElement('img');
      cover.className = 'game-card-cover';
      cover.src = game.coverDataUrl;
      cover.alt = game.name;
      card.appendChild(cover);
    } else {
      const gen = document.createElement('div');
      gen.className = 'game-card-generated';
      gen.style.background = getCardGradient(game.name);

      const iconWrap = document.createElement('div');
      iconWrap.className = 'game-card-icon-wrap';
      if (game.iconDataUrl) {
        const icon = document.createElement('img');
        icon.className = 'game-card-icon';
        icon.src = game.iconDataUrl;
        icon.alt = game.name;
        iconWrap.appendChild(icon);
      } else {
        const mono = document.createElement('span');
        mono.className = 'game-card-monogram';
        mono.textContent = getMonogram(game.name);
        iconWrap.appendChild(mono);
      }
      gen.appendChild(iconWrap);
      card.appendChild(gen);
    }

    // Badges
    const badges = document.createElement('div');
    badges.className = 'game-card-badges';
    if (game.favorite) {
      const fav = document.createElement('span');
      fav.className = 'badge-fav';
      fav.innerHTML = '&#9733;';
      badges.appendChild(fav);
    } else {
      badges.appendChild(document.createElement('span'));
    }
    if (game.isRunning) {
      const run = document.createElement('span');
      run.className = 'badge-running';
      run.textContent = 'RUNNING';
      badges.appendChild(run);
    }
    card.appendChild(badges);

    // Quick Play Button on Hover
    const playBtn = document.createElement('button');
    playBtn.className = 'card-hover-play';
    playBtn.title = `Play ${game.name}`;
    playBtn.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerLaunch(game.id);
    });
    card.appendChild(playBtn);

    // Footer title
    const footer = document.createElement('div');
    footer.className = 'game-card-footer';
    const title = document.createElement('div');
    title.className = 'game-card-title';
    title.textContent = game.name;
    const sub = document.createElement('div');
    sub.className = 'game-card-sub';
    sub.textContent = game.playTimeSec > 0 ? formatPlayTime(game.playTimeSec) : game.type.toUpperCase();
    footer.appendChild(title);
    footer.appendChild(sub);
    card.appendChild(footer);

    card.addEventListener('click', () => openGameDetail(game.id));
    card.addEventListener('dblclick', () => triggerLaunch(game.id));
    card.addEventListener('contextmenu', (e) => openContextMenu(e, game.id));

    el.gamesGrid.appendChild(card);
  }
}

function renderDetailView() {
  const game = state.games.find((g) => g.id === state.selectedGameId);
  if (!game) {
    state.selectedGameId = null;
    renderMain();
    return;
  }

  const heroImg = game.heroDataUrl || game.coverDataUrl || game.iconDataUrl;
  if (heroImg) {
    el.detailHeroBg.style.backgroundImage = `url("${heroImg}")`;
  } else {
    el.detailHeroBg.style.backgroundImage = getCardGradient(game.name);
  }

  el.detailIconFrame.innerHTML = '';
  if (game.coverDataUrl) {
    const img = document.createElement('img');
    img.src = game.coverDataUrl;
    img.className = 'full-cover';
    el.detailIconFrame.appendChild(img);
  } else if (game.iconDataUrl) {
    const img = document.createElement('img');
    img.src = game.iconDataUrl;
    el.detailIconFrame.appendChild(img);
  } else {
    const mono = document.createElement('span');
    mono.className = 'game-card-monogram';
    mono.textContent = getMonogram(game.name);
    el.detailIconFrame.appendChild(mono);
  }

  el.detailBadges.innerHTML = '';
  const typeTag = document.createElement('span');
  typeTag.className = 'hero-tag';
  typeTag.textContent = game.type.toUpperCase();
  el.detailBadges.appendChild(typeTag);
  if (game.hidden) {
    const hTag = document.createElement('span');
    hTag.className = 'hero-tag';
    hTag.textContent = 'HIDDEN';
    el.detailBadges.appendChild(hTag);
  }
  if (game.firewallBlocked) {
    const fwTag = document.createElement('span');
    fwTag.className = 'hero-tag danger';
    fwTag.textContent = 'FIREWALL BLOCKED';
    el.detailBadges.appendChild(fwTag);
  }

  el.detailTitle.textContent = game.name;
  el.detailPath.textContent = game.launchPath;
  el.detailLastPlayed.textContent = formatLastPlayed(game.lastPlayed);
  el.detailPlaytime.textContent = formatPlayTime(game.playTimeSec);

  if (game.isRunning) {
    el.detailPlayBtn.classList.add('running');
    el.detailPlayBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="6" y="6" width="12" height="12"/></svg><span>RUNNING</span>';
  } else {
    el.detailPlayBtn.classList.remove('running');
    el.detailPlayBtn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5v14l11-7z"/></svg><span>PLAY</span>';
  }

  el.detailFavBtn.classList.toggle('active', game.favorite);
  const fwBtn = document.getElementById('detail-firewall-btn');
  if (fwBtn) {
    fwBtn.classList.toggle('firewall-blocked', Boolean(game.firewallBlocked));
    fwBtn.querySelector('span').textContent = game.firewallBlocked ? 'Firewall: Blocked' : 'Firewall: Allowed';
  }
  el.detailHideBtn.querySelector('span').textContent = game.hidden ? 'Unhide' : 'Hide';
  el.detailResetCoverBtn.classList.toggle('hidden', !game.hasCustomCover);
  el.detailRemoveManualBtn.classList.toggle('hidden', !game.isManual);

  el.infoLaunchPath.textContent = game.launchPath;
  el.infoWorkingDir.textContent = game.workingDir;
  el.infoSourceFolder.textContent = game.sourceFolder;
  el.infoType.textContent = game.type.toUpperCase();

  // Cloud Saves detail card
  const savePathEl = document.getElementById('detail-save-path');
  const cloudStatusEl = document.getElementById('detail-cloud-status');
  savePathEl.textContent = game.saveFolderPath || 'Save folder not detected yet — click "Set Save Folder" or "Auto-Detect".';
  if (game.lastCloudBackup) {
    cloudStatusEl.textContent = `Backed up ${formatLastPlayed(game.lastCloudBackup)}`;
    cloudStatusEl.classList.remove('offline');
  } else {
    cloudStatusEl.textContent = 'Not backed up yet';
    cloudStatusEl.classList.add('offline');
  }
}

let selectedFirewallGameId = null;

function renderFirewallView() {
  const tbody = document.getElementById('fw-table-body');
  const summary = document.getElementById('fw-summary-label');
  if (!tbody) return;

  const q = state.searchQuery.trim().toLowerCase();
  const list = state.games
    .filter((g) => !q || g.name.toLowerCase().includes(q) || (g.launchPath || '').toLowerCase().includes(q))
    .sort((a, b) => Number(b.firewallBlocked) - Number(a.firewallBlocked) || a.name.localeCompare(b.name));

  const blockedCount = state.games.filter((g) => g.firewallBlocked).length;
  const allowedCount = state.games.length - blockedCount;
  summary.textContent = `${state.games.length} app(s) • ${blockedCount} internet blocked • ${allowedCount} allowed`;

  tbody.innerHTML = '';
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="sidebar-empty">No games or executables yet. Click "+ Browse .EXE..." or add a Games Folder.</td></tr>';
    return;
  }

  for (const game of list) {
    const tr = document.createElement('tr');
    tr.className = 'fw-row' + (game.firewallBlocked ? ' blocked' : '') + (game.id === selectedFirewallGameId ? ' selected' : '');
    tr.innerHTML = `
      <td><span class="${game.firewallBlocked ? 'fw-status-blocked' : 'fw-status-allowed'}">${game.firewallBlocked ? '&#9940; Blocked' : '&#10004; Allowed'}</span></td>
      <td><strong>${game.name}</strong></td>
      <td class="fw-path">${game.targetPath || game.launchPath}</td>
      <td style="text-align:right;">
        <button class="${game.firewallBlocked ? 'fw-btn-allow' : 'fw-btn-cut'}" style="padding:5px 11px;font-size:12px;">
          ${game.firewallBlocked ? 'Allow Internet' : 'Cut Internet'}
        </button>
      </td>
    `;
    tr.addEventListener('click', () => {
      selectedFirewallGameId = game.id;
      renderFirewallView();
    });
    tr.querySelector('button').addEventListener('click', async (e) => {
      e.stopPropagation();
      selectedFirewallGameId = game.id;
      showToast(`Updating Windows Firewall for ${game.name} (approve UAC)...`, 'info');
      const res = await window.gameVault.setFirewallBlocked(game.id, !game.firewallBlocked);
      if (res && res.state) applyState(res.state);
      if (res && res.ok) {
        showToast(res.blocked ? `${game.name} internet blocked!` : `${game.name} internet allowed!`, 'success');
      } else {
        showToast((res && res.error) || 'Firewall update failed', 'error');
      }
    });
    tbody.appendChild(tr);
  }
}

function renderMain() {
  renderSidebar();
  const fwView = document.getElementById('firewall-view');

  if (state.activeTab === 'firewall') {
    el.btnHome.classList.remove('active');
    el.emptyState.classList.add('hidden');
    el.libraryView.classList.add('hidden');
    el.detailView.classList.add('hidden');
    if (fwView) fwView.classList.remove('hidden');
    renderFirewallView();
    return;
  }

  if (fwView) fwView.classList.add('hidden');

  if (state.games.length === 0) {
    el.emptyState.classList.remove('hidden');
    el.libraryView.classList.add('hidden');
    el.detailView.classList.add('hidden');
    return;
  }

  el.emptyState.classList.add('hidden');

  if (state.selectedGameId) {
    el.btnHome.classList.remove('active');
    el.libraryView.classList.add('hidden');
    el.detailView.classList.remove('hidden');
    renderDetailView();
  } else {
    el.btnHome.classList.add('active');
    el.detailView.classList.add('hidden');
    el.libraryView.classList.remove('hidden');
    renderRecentShelf();
    renderLibraryGrid();
  }
}

function openGameDetail(gameId) {
  if (state.activeTab === 'firewall') {
    state.activeTab = 'library';
    document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'library'));
  }
  state.selectedGameId = gameId;
  renderMain();
}

function openLibraryHome() {
  if (state.activeTab === 'firewall') {
    state.activeTab = 'library';
    document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'library'));
  }
  state.selectedGameId = null;
  renderMain();
}

let pendingConflict = null;

function openConflictModal(conflict) {
  pendingConflict = conflict;
  const fmtSize = (b) => (!b ? '0 KB' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / (1024 * 1024)).toFixed(1)} MB`);
  document.getElementById('conflict-modal-title').textContent = `Cloud Save Conflict — ${conflict.gameName}`;
  document.getElementById('conflict-reason').textContent = conflict.reason || 'Your Cloud save and Local save are different.';
  const providers = Array.isArray(conflict.cloud.providers) ? conflict.cloud.providers.join(' + ') : 'Cloud';
  document.getElementById('conflict-cloud-info').textContent =
    `${formatLastPlayed(conflict.cloud.updatedAt)} • ${fmtSize(conflict.cloud.sizeBytes)} • ${conflict.cloud.fileCount || 1} files (${providers})`;
  document.getElementById('conflict-local-info').textContent =
    `${formatLastPlayed(conflict.local.updatedAt)} • ${fmtSize(conflict.local.sizeBytes)} • ${conflict.local.fileCount || 1} files`;
  document.getElementById('conflict-modal').classList.remove('hidden');
}

function closeConflictModal() {
  document.getElementById('conflict-modal').classList.add('hidden');
  pendingConflict = null;
}

async function triggerLaunch(gameId, options = {}) {
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return;

  if (game.isRunning) {
    const res = await window.gameVault.stopGame(gameId);
    if (res.ok) showToast(`Stopped ${game.name}`, 'info');
    return;
  }

  if (!options.conflictChoice) {
    showToast(`Checking Cloud Saves & launching ${game.name}...`, 'info');
  }
  const res = await window.gameVault.launchGame(gameId, options);
  if (res && res.needsConflictChoice && res.conflict) {
    openConflictModal(res.conflict);
    return;
  }
  if (res && res.ok) {
    showToast(`Launching ${game.name}...`, 'success');
  } else {
    showToast(`Could not launch ${game.name}: ${(res && res.error) || 'Unknown error'}`, 'error');
  }
}

function applyState(newState) {
  state.folders = newState.folders || [];
  state.games = newState.games || [];
  if (newState.cloudConfig) {
    const dot = document.getElementById('cloud-dot');
    if (dot) dot.classList.toggle('hidden', !newState.cloudConfig.isConnected);
  }
  renderMain();
  renderFoldersModalList();
}

async function selectGamesFolder() {
  const res = await window.gameVault.selectFolder();
  if (!res.canceled && res.state) {
    applyState(res.state);
    showToast(`Library updated — ${res.state.games.length} games found`, 'success');
  }
}

async function addSingleGame() {
  const res = await window.gameVault.addSingleGame();
  if (!res.canceled && res.state) {
    applyState(res.state);
    showToast('Game added to library', 'success');
  }
}

// Context menu
function openContextMenu(event, gameId) {
  event.preventDefault();
  state.contextGameId = gameId;
  const menu = el.contextMenu;
  menu.classList.remove('hidden');

  const x = Math.min(event.clientX, window.innerWidth - 210);
  const y = Math.min(event.clientY, window.innerHeight - 250);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
}

function closeContextMenu() {
  el.contextMenu.classList.add('hidden');
  state.contextGameId = null;
}

// Modals
function renderFoldersModalList() {
  el.modalFolderList.innerHTML = '';
  if (state.folders.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-empty';
    empty.textContent = 'No folders added yet. Click "+ Add Folder" below.';
    el.modalFolderList.appendChild(empty);
    return;
  }

  for (const folder of state.folders) {
    const row = document.createElement('div');
    row.className = 'folder-row';
    const pathSpan = document.createElement('span');
    pathSpan.className = 'folder-path';
    pathSpan.textContent = folder;
    const removeBtn = document.createElement('button');
    removeBtn.className = 'steam-danger-btn';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', async () => {
      const updated = await window.gameVault.removeFolder(folder);
      applyState(updated);
      showToast('Folder removed', 'info');
    });
    row.appendChild(pathSpan);
    row.appendChild(removeBtn);
    el.modalFolderList.appendChild(row);
  }
}

function openRenameModal(gameId) {
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return;
  state.renamingGameId = gameId;
  el.renameInput.value = game.name;
  el.renameModal.classList.remove('hidden');
  el.renameInput.focus();
  el.renameInput.select();
}

function closeRenameModal() {
  el.renameModal.classList.add('hidden');
  state.renamingGameId = null;
}

// Event Wiring
function wireEvents() {
  // Window controls
  document.getElementById('win-min').addEventListener('click', () => window.gameVault.minimize());
  document.getElementById('win-max').addEventListener('click', () => window.gameVault.maximize());
  document.getElementById('win-close').addEventListener('click', () => window.gameVault.close());

  // Navigation tabs
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeTab = btn.dataset.tab;
      state.selectedGameId = null;
      renderMain();
    });
  });

  // Sidebar filters
  document.querySelectorAll('.filter-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.sidebarFilter = btn.dataset.filter;
      renderMain();
    });
  });

  el.btnHome.addEventListener('click', openLibraryHome);
  document.getElementById('btn-back-library').addEventListener('click', openLibraryHome);

  // Search
  el.searchInput.addEventListener('input', () => {
    state.searchQuery = el.searchInput.value;
    el.searchClear.classList.toggle('hidden', !state.searchQuery);
    renderMain();
  });
  el.searchClear.addEventListener('click', () => {
    el.searchInput.value = '';
    state.searchQuery = '';
    el.searchClear.classList.add('hidden');
    renderMain();
  });

  // Sort
  el.sortSelect.addEventListener('change', () => {
    state.sortBy = el.sortSelect.value;
    renderLibraryGrid();
  });

  // Folder & game buttons
  document.getElementById('btn-add-folder').addEventListener('click', selectGamesFolder);
  document.getElementById('btn-empty-select-folder').addEventListener('click', selectGamesFolder);
  document.getElementById('btn-add-exe').addEventListener('click', addSingleGame);
  document.getElementById('btn-empty-add-exe').addEventListener('click', addSingleGame);

  document.getElementById('btn-fetch-art').addEventListener('click', async () => {
    showToast('Fetching official Steam covers & icons...', 'info');
    const res = await window.gameVault.fetchAllArtwork(true);
    if (res && res.state) {
      applyState(res.state);
      showToast(`Artwork updated for ${res.updatedCount} game${res.updatedCount === 1 ? '' : 's'}!`, 'success');
    }
  });

  document.getElementById('btn-rescan').addEventListener('click', async () => {
    const updated = await window.gameVault.rescanAll();
    applyState(updated);
    showToast(`Rescan complete — ${updated.games.length} games`, 'success');
  });

  // Folders modal
  document.getElementById('btn-manage-folders').addEventListener('click', () => {
    renderFoldersModalList();
    el.foldersModal.classList.remove('hidden');
  });
  document.getElementById('close-folders-modal').addEventListener('click', () => el.foldersModal.classList.add('hidden'));
  document.getElementById('modal-done').addEventListener('click', () => el.foldersModal.classList.add('hidden'));
  document.getElementById('modal-add-folder').addEventListener('click', selectGamesFolder);
  document.getElementById('modal-rescan').addEventListener('click', async () => {
    const updated = await window.gameVault.rescanAll();
    applyState(updated);
    showToast('Folders rescanned', 'success');
  });

  async function handleToggleFirewall(gameId) {
    const game = state.games.find((g) => g.id === gameId);
    if (!game) return;
    showToast(`Updating Windows Firewall for ${game.name} (approve UAC prompt)...`, 'info');
    const res = await window.gameVault.toggleFirewall(gameId);
    if (res && res.state) applyState(res.state);
    if (res && res.ok) {
      showToast(
        res.blocked
          ? `${game.name} blocked in Windows Firewall (Offline Mode)`
          : `${game.name} allowed in Windows Firewall`,
        'success'
      );
    } else {
      showToast((res && res.error) || 'Could not update Windows Firewall', 'error');
    }
  }

  // Detail view actions
  el.detailPlayBtn.addEventListener('click', () => state.selectedGameId && triggerLaunch(state.selectedGameId));
  el.detailFavBtn.addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    applyState(await window.gameVault.toggleFavorite(state.selectedGameId));
  });
  document.getElementById('detail-firewall-btn').addEventListener('click', () => {
    if (state.selectedGameId) handleToggleFirewall(state.selectedGameId);
  });
  document.getElementById('detail-fetch-art-btn').addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    showToast('Fetching Steam artwork...', 'info');
    const res = await window.gameVault.fetchGameArtwork(state.selectedGameId);
    if (res && res.state) applyState(res.state);
    showToast(res && res.ok ? 'Steam artwork updated!' : 'No Steam match found — try renaming the game.', res && res.ok ? 'success' : 'error');
  });
  document.getElementById('detail-icon-btn').addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    const res = await window.gameVault.setCustomIcon(state.selectedGameId);
    if (!res.canceled && res.state) {
      applyState(res.state);
      showToast('Custom icon updated', 'success');
    }
  });
  el.detailCoverBtn.addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    const res = await window.gameVault.setCustomCover(state.selectedGameId);
    if (!res.canceled && res.state) {
      applyState(res.state);
      showToast('Custom cover art updated', 'success');
    }
  });
  el.detailResetCoverBtn.addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    applyState(await window.gameVault.clearCustomCover(state.selectedGameId));
    showToast('Custom artwork reset', 'info');
  });
  el.detailFolderBtn.addEventListener('click', () => {
    if (state.selectedGameId) window.gameVault.openGameFolder(state.selectedGameId);
  });
  el.detailRenameBtn.addEventListener('click', () => {
    if (state.selectedGameId) openRenameModal(state.selectedGameId);
  });
  el.detailHideBtn.addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    applyState(await window.gameVault.toggleHidden(state.selectedGameId));
  });
  el.detailRemoveManualBtn.addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    const id = state.selectedGameId;
    state.selectedGameId = null;
    applyState(await window.gameVault.removeManualGame(id));
    showToast('Manual game removed', 'info');
  });

  // Rename modal
  document.getElementById('close-rename-modal').addEventListener('click', closeRenameModal);
  document.getElementById('cancel-rename').addEventListener('click', closeRenameModal);
  document.getElementById('confirm-rename').addEventListener('click', async () => {
    if (!state.renamingGameId) return;
    const updated = await window.gameVault.renameGame(state.renamingGameId, el.renameInput.value);
    closeRenameModal();
    applyState(updated);
    showToast('Game renamed', 'success');
  });
  el.renameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('confirm-rename').click();
    if (e.key === 'Escape') closeRenameModal();
  });

  // Context menu actions
  el.contextMenu.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ctx-item');
    if (!btn || !state.contextGameId) return;
    const id = state.contextGameId;
    const action = btn.dataset.action;
    closeContextMenu();

    if (action === 'play') triggerLaunch(id);
    else if (action === 'details') openGameDetail(id);
    else if (action === 'favorite') applyState(await window.gameVault.toggleFavorite(id));
    else if (action === 'firewall') handleToggleFirewall(id);
    else if (action === 'fetch-art') {
      showToast('Fetching Steam artwork...', 'info');
      const res = await window.gameVault.fetchGameArtwork(id);
      if (res && res.state) applyState(res.state);
      showToast(res && res.ok ? 'Steam artwork updated!' : 'No Steam match found', res && res.ok ? 'success' : 'error');
    } else if (action === 'icon') {
      const res = await window.gameVault.setCustomIcon(id);
      if (!res.canceled && res.state) applyState(res.state);
    } else if (action === 'cover') {
      const res = await window.gameVault.setCustomCover(id);
      if (!res.canceled && res.state) applyState(res.state);
    } else if (action === 'rename') openRenameModal(id);
    else if (action === 'open-folder') window.gameVault.openGameFolder(id);
    else if (action === 'hide') applyState(await window.gameVault.toggleHidden(id));
  });

  window.addEventListener('click', closeContextMenu);

  // Live game running status updates
  window.gameVault.onGameStatusChanged(({ gameId, isRunning, playTimeSec, lastPlayed }) => {
    const game = state.games.find((g) => g.id === gameId);
    if (game) {
      game.isRunning = isRunning;
      game.playTimeSec = playTimeSec;
      game.lastPlayed = lastPlayed;
      renderMain();
    }
  });

  // Live background Steam artwork updates
  window.gameVault.onArtworkUpdated(({ gameId, coverDataUrl, heroDataUrl, iconDataUrl }) => {
    const game = state.games.find((g) => g.id === gameId);
    if (game) {
      if (coverDataUrl) game.coverDataUrl = coverDataUrl;
      if (heroDataUrl) game.heroDataUrl = heroDataUrl;
      if (iconDataUrl && !game.iconDataUrl) game.iconDataUrl = iconDataUrl;
      renderMain();
    }
  });

  // Auto-update UI wiring
  let pendingUpdate = null;
  const updateBanner = document.getElementById('update-banner');
  const updateTitle = document.getElementById('update-banner-title');
  const updateSub = document.getElementById('update-banner-sub');
  const updateDot = document.getElementById('update-dot');
  const btnInstallUpdate = document.getElementById('btn-install-update');

  async function runUpdateCheck(silent = false) {
    if (!silent) showToast('Checking for updates...', 'info');
    const res = await window.gameVault.checkUpdates();
    if (!res.ok) {
      if (!silent) showToast('Could not check updates right now.', 'error');
      return;
    }
    if (res.hasUpdate) {
      pendingUpdate = res;
      updateDot.classList.remove('hidden');
      updateTitle.textContent = `GameVault v${res.latestVersion} is available!`;
      updateSub.textContent = `You are on v${res.currentVersion}. Click Download & Install to update directly.`;
      updateBanner.classList.remove('hidden');
      if (!silent) showToast(`New update v${res.latestVersion} available!`, 'success');
    } else if (!silent) {
      showToast(`GameVault v${res.currentVersion} is up to date!`, 'success');
    }
  }

  document.getElementById('btn-check-updates').addEventListener('click', () => runUpdateCheck(false));
  document.getElementById('btn-dismiss-update').addEventListener('click', () => updateBanner.classList.add('hidden'));

  btnInstallUpdate.addEventListener('click', async () => {
    if (!pendingUpdate) return;
    btnInstallUpdate.disabled = true;
    btnInstallUpdate.textContent = 'Downloading...';
    const res = await window.gameVault.installUpdate({
      downloadUrl: pendingUpdate.downloadUrl,
      assetName: pendingUpdate.assetName,
      releaseUrl: pendingUpdate.releaseUrl
    });
    if (res.ok) {
      showToast(res.openedBrowser ? 'Opened GitHub Releases page' : 'Installer launched!', 'success');
      btnInstallUpdate.textContent = 'Installer Ready';
    } else {
      showToast(`Update download failed: ${res.error || 'Unknown error'}`, 'error');
      btnInstallUpdate.disabled = false;
      btnInstallUpdate.textContent = 'Download & Install';
    }
  });

  window.gameVault.onUpdateProgress(({ percent }) => {
    btnInstallUpdate.textContent = `Downloading ${percent}%`;
  });

  // Silent update check 3 seconds after launch
  setTimeout(() => runUpdateCheck(true), 3000);

  // ============================================================
  // Cloud Saves UI & Modal Wiring
  // ============================================================
  const cloudModal = document.getElementById('cloud-modal');
  const cloudDot = document.getElementById('cloud-dot');
  const autoSyncToggle = document.getElementById('cloud-autosync-toggle');
  const folderPill = document.getElementById('cloud-folder-pill');
  const folderPathBox = document.getElementById('cloud-folder-path');
  const detectedFoldersWrap = document.getElementById('cloud-detected-folders');
  const btnClearFolder = document.getElementById('btn-clear-cloud-folder');
  const ghPill = document.getElementById('cloud-gh-pill');
  const ghConnectedBox = document.getElementById('cloud-gh-connected-box');
  const ghRepoLabel = document.getElementById('cloud-gh-repo-label');
  const ghForm = document.getElementById('cloud-gh-form');
  const ghTokenInput = document.getElementById('cloud-gh-token');
  const ghRepoInput = document.getElementById('cloud-gh-repo');
  const gdPill = document.getElementById('cloud-gd-pill');
  const gdConnectedBox = document.getElementById('cloud-gd-connected-box');
  const gdEmailLabel = document.getElementById('cloud-gd-email-label');
  const gdForm = document.getElementById('cloud-gd-form');
  const gdClientIdInput = document.getElementById('cloud-gd-client-id');
  const gdClientSecretInput = document.getElementById('cloud-gd-client-secret');
  const backupListEl = document.getElementById('cloud-backup-list');

  function formatBytes(bytes) {
    if (!bytes) return '0 KB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function renderCloudConfigUI(cfg) {
    if (!cfg) return;
    cloudDot.classList.toggle('hidden', !cfg.isConnected);
    autoSyncToggle.checked = cfg.autoSync !== false;

    if (cfg.hasGoogleDrive) {
      gdPill.textContent = 'Connected';
      gdPill.classList.remove('offline');
      gdEmailLabel.textContent = `Signed in: ${cfg.googleEmail || 'Google Drive'} → Google Drive / GameVaultSaves`;
      gdConnectedBox.classList.remove('hidden');
      gdForm.classList.add('hidden');
    } else {
      gdPill.textContent = 'Not Connected';
      gdPill.classList.add('offline');
      gdConnectedBox.classList.add('hidden');
      gdForm.classList.remove('hidden');
      if (cfg.googleClientId && !gdClientIdInput.value) {
        gdClientIdInput.value = cfg.googleClientId;
      }
    }

    if (cfg.hasFolder) {
      folderPill.textContent = 'Connected';
      folderPill.classList.remove('offline');
      folderPathBox.textContent = cfg.syncFolder;
      folderPathBox.classList.remove('hidden');
      btnClearFolder.classList.remove('hidden');
    } else {
      folderPill.textContent = 'Not Connected';
      folderPill.classList.add('offline');
      folderPathBox.classList.add('hidden');
      btnClearFolder.classList.add('hidden');
    }

    detectedFoldersWrap.innerHTML = '';
    if (!cfg.hasFolder && Array.isArray(cfg.detectedCloudFolders)) {
      for (const f of cfg.detectedCloudFolders) {
        const b = document.createElement('button');
        b.className = 'steam-ghost-btn';
        b.textContent = `Use ${f.label}`;
        b.addEventListener('click', async () => {
          const updated = await window.gameVault.setSyncFolder(f.path);
          renderCloudConfigUI(updated);
          refreshCloudBackups();
          showToast(`Connected ${f.label} for Cloud Saves!`, 'success');
        });
        detectedFoldersWrap.appendChild(b);
      }
    }

    if (cfg.hasGitHub) {
      ghPill.textContent = 'Connected';
      ghPill.classList.remove('offline');
      ghRepoLabel.textContent = `Private Repo: ${cfg.githubOwner}/${cfg.githubRepo}`;
      ghConnectedBox.classList.remove('hidden');
      ghForm.classList.add('hidden');
    } else {
      ghPill.textContent = 'Not Connected';
      ghPill.classList.add('offline');
      ghConnectedBox.classList.add('hidden');
      ghForm.classList.remove('hidden');
      if (cfg.githubRepo) ghRepoInput.value = cfg.githubRepo;
    }
  }

  async function refreshCloudBackups() {
    backupListEl.innerHTML = '<div class="sidebar-empty">Loading cloud backups...</div>';
    const res = await window.gameVault.listCloudBackups();
    if (!res.ok) {
      backupListEl.innerHTML = `<div class="sidebar-empty">Could not load backups: ${res.error || 'Error'}</div>`;
      return;
    }
    if (!res.backups || res.backups.length === 0) {
      backupListEl.innerHTML = '<div class="sidebar-empty">No cloud save backups found yet. Play a game or click "Backup Saves Now" on any game.</div>';
      return;
    }

    backupListEl.innerHTML = '';
    for (const item of res.backups) {
      const row = document.createElement('div');
      row.className = 'backup-row';
      const meta = document.createElement('div');
      meta.className = 'backup-meta';
      const providers = Array.isArray(item.providers) ? item.providers.join(' + ') : 'Cloud';
      meta.innerHTML = `<strong>${item.name}</strong><span>${formatLastPlayed(item.updatedAt)} • ${formatBytes(item.sizeBytes)} • ${item.fileCount || 1} files (${providers})</span>`;
      const btn = document.createElement('button');
      btn.className = 'steam-blue-btn';
      btn.textContent = 'Restore';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Restoring...';
        const r = await window.gameVault.restoreCloudSlug(item.slug);
        btn.disabled = false;
        btn.textContent = 'Restore';
        if (r.ok) showToast(`Restored ${item.name} saves to ${r.restoredTo}`, 'success');
        else showToast(`Restore failed: ${r.error}`, 'error');
      });
      row.appendChild(meta);
      row.appendChild(btn);
      backupListEl.appendChild(row);
    }
  }

  document.getElementById('btn-cloud-saves').addEventListener('click', async () => {
    cloudModal.classList.remove('hidden');
    const cfg = await window.gameVault.getCloudConfig();
    renderCloudConfigUI(cfg);
    if (cfg.isConnected) refreshCloudBackups();
  });
  document.getElementById('close-cloud-modal').addEventListener('click', () => cloudModal.classList.add('hidden'));
  document.getElementById('btn-cloud-done').addEventListener('click', () => cloudModal.classList.add('hidden'));

  autoSyncToggle.addEventListener('change', async () => {
    const cfg = await window.gameVault.setAutoSync(autoSyncToggle.checked);
    renderCloudConfigUI(cfg);
  });

  document.getElementById('btn-pick-cloud-folder').addEventListener('click', async () => {
    const res = await window.gameVault.selectSyncFolder();
    if (!res.canceled && res.cloudConfig) {
      renderCloudConfigUI(res.cloudConfig);
      refreshCloudBackups();
      showToast('Cloud Sync Folder connected!', 'success');
    }
  });

  btnClearFolder.addEventListener('click', async () => {
    const cfg = await window.gameVault.clearSyncFolder();
    renderCloudConfigUI(cfg);
    showToast('Cloud Sync Folder disconnected', 'info');
  });

  document.getElementById('btn-open-gd-console').addEventListener('click', () => {
    window.gameVault.openExternal('https://console.cloud.google.com/apis/credentials');
  });

  document.getElementById('btn-import-gd-json').addEventListener('click', async () => {
    const res = await window.gameVault.importGoogleCredentialsJson();
    if (res.canceled) return;
    if (res.ok) {
      gdClientIdInput.value = res.clientId || '';
      gdClientSecretInput.value = '';
      if (res.cloudConfig) renderCloudConfigUI(res.cloudConfig);
      showToast('Imported Google credentials! Now click "Sign in with Google Drive".', 'success');
    } else {
      showToast(res.error || 'Failed to import JSON', 'error');
    }
  });

  document.getElementById('btn-connect-gd').addEventListener('click', async () => {
    const btn = document.getElementById('btn-connect-gd');
    btn.disabled = true;
    btn.textContent = 'Waiting for browser sign-in...';
    const res = await window.gameVault.connectGoogleDrive({
      clientId: gdClientIdInput.value,
      clientSecret: gdClientSecretInput.value
    });
    btn.disabled = false;
    btn.textContent = 'Sign in with Google Drive';
    if (res.ok) {
      gdClientSecretInput.value = '';
      renderCloudConfigUI(res.cloudConfig);
      refreshCloudBackups();
      showToast(`Connected Google Drive (${res.email})!`, 'success');
    } else {
      showToast(`Google Drive sign-in failed: ${res.error}`, 'error');
    }
  });

  document.getElementById('btn-disconnect-gd').addEventListener('click', async () => {
    const cfg = await window.gameVault.disconnectGoogleDrive();
    renderCloudConfigUI(cfg);
    showToast('Disconnected Google Drive', 'info');
  });

  document.getElementById('btn-open-gh-token').addEventListener('click', () => {
    window.gameVault.openExternal('https://github.com/settings/tokens/new?scopes=repo&description=GameVault+Cloud+Saves');
  });

  document.getElementById('btn-connect-gh').addEventListener('click', async () => {
    const btn = document.getElementById('btn-connect-gh');
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    const res = await window.gameVault.connectGitHubCloud({
      token: ghTokenInput.value,
      repoName: ghRepoInput.value
    });
    btn.disabled = false;
    btn.textContent = 'Connect';
    if (res.ok) {
      ghTokenInput.value = '';
      renderCloudConfigUI(res.cloudConfig);
      refreshCloudBackups();
      showToast(`Connected GitHub Private Cloud (${res.owner}/${res.repo})!`, 'success');
    } else {
      showToast(`GitHub connection failed: ${res.error}`, 'error');
    }
  });

  document.getElementById('btn-disconnect-gh').addEventListener('click', async () => {
    const cfg = await window.gameVault.disconnectGitHubCloud();
    renderCloudConfigUI(cfg);
    showToast('Disconnected GitHub Private Cloud', 'info');
  });

  document.getElementById('btn-refresh-backups').addEventListener('click', refreshCloudBackups);

  document.getElementById('btn-restore-all-cloud').addEventListener('click', async () => {
    const btn = document.getElementById('btn-restore-all-cloud');
    btn.disabled = true;
    btn.textContent = 'Restoring...';
    const res = await window.gameVault.restoreAllCloudSaves();
    btn.disabled = false;
    btn.textContent = 'Restore All Saves';
    if (res.ok) {
      showToast(`Restored saves for ${res.restoredCount}/${res.total} games!`, 'success');
    } else {
      showToast(`Restore failed: ${res.error}`, 'error');
    }
  });

  // Detail card Cloud Save buttons
  document.getElementById('detail-set-save-folder-btn').addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    const res = await window.gameVault.setGameSaveFolder(state.selectedGameId);
    if (!res.canceled && res.state) {
      applyState(res.state);
      showToast('Game save folder updated', 'success');
    }
  });

  document.getElementById('detail-detect-save-btn').addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    const res = await window.gameVault.autoDetectSaveFolder(state.selectedGameId);
    if (res.ok && res.state) {
      applyState(res.state);
      showToast(`Detected save folder: ${res.saveFolderPath}`, 'success');
    } else {
      showToast('Could not auto-detect save folder — click "Set Save Folder" to choose it manually.', 'info');
    }
  });

  document.getElementById('detail-backup-saves-btn').addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    showToast('Backing up game saves to cloud...', 'info');
    const res = await window.gameVault.backupGameSaves(state.selectedGameId);
    if (res.ok) {
      if (res.state) applyState(res.state);
      showToast(`Saves backed up (${res.syncedProviders.join(' + ')})!`, 'success');
    } else {
      showToast(res.error || 'Backup failed', 'error');
    }
  });

  document.getElementById('detail-restore-saves-btn').addEventListener('click', async () => {
    if (!state.selectedGameId) return;
    showToast('Restoring saves from cloud...', 'info');
    const res = await window.gameVault.restoreGameSaves(state.selectedGameId);
    if (res.ok) {
      if (res.state) applyState(res.state);
      showToast(`Restored saves from ${res.sourceProvider}!`, 'success');
    } else {
      showToast(res.error || 'Restore failed', 'error');
    }
  });

  // Cloud Save Conflict Modal buttons
  document.getElementById('close-conflict-modal').addEventListener('click', closeConflictModal);
  document.getElementById('btn-conflict-cancel').addEventListener('click', closeConflictModal);
  document.getElementById('btn-conflict-use-cloud').addEventListener('click', async () => {
    if (!pendingConflict) return;
    const id = pendingConflict.gameId;
    closeConflictModal();
    showToast('Downloading Cloud Save & launching...', 'info');
    await triggerLaunch(id, { conflictChoice: 'use_cloud' });
  });
  document.getElementById('btn-conflict-use-local').addEventListener('click', async () => {
    if (!pendingConflict) return;
    const id = pendingConflict.gameId;
    closeConflictModal();
    await triggerLaunch(id, { conflictChoice: 'use_local' });
  });

  window.gameVault.onCloudSyncEvent(async ({ type, message }) => {
    showToast(message, type === 'error' ? 'error' : 'success');
    const latest = await window.gameVault.getState();
    applyState(latest);
  });

  // ============================================================
  // Plugins: Performance Overlay HUD Settings
  // ============================================================
  const pluginsModal = document.getElementById('plugins-modal');
  const pluginDot = document.getElementById('plugin-dot');
  const overlayPill = document.getElementById('overlay-status-pill');
  const overlayEnabledEl = document.getElementById('plugin-overlay-enabled');
  const overlayOnlyGameEl = document.getElementById('plugin-overlay-only-game');
  const overlayPosEl = document.getElementById('plugin-overlay-position');
  const overlayOpacityEl = document.getElementById('plugin-overlay-opacity');
  const overlayOpacityVal = document.getElementById('plugin-overlay-opacity-val');

  function renderOverlayPluginUI(cfg) {
    if (!cfg) return;
    pluginDot.classList.toggle('hidden', !cfg.enabled);
    overlayPill.textContent = cfg.enabled ? 'Enabled' : 'Disabled';
    overlayPill.classList.toggle('offline', !cfg.enabled);
    overlayEnabledEl.checked = Boolean(cfg.enabled);
    overlayOnlyGameEl.checked = Boolean(cfg.onlyDuringGame);
    overlayPosEl.value = cfg.position || 'top-center';
    const op = typeof cfg.opacity === 'number' ? cfg.opacity : 0.85;
    overlayOpacityEl.value = op;
    overlayOpacityVal.textContent = `${Math.round(op * 100)}%`;
  }

  const lhmPill = document.getElementById('lhm-status-pill');
  const btnStartLhm = document.getElementById('btn-start-lhm');
  const fpsPill = document.getElementById('fps-status-pill');
  const btnStartFpsAdmin = document.getElementById('btn-start-fps-admin');

  async function refreshLhmStatus() {
    if (!lhmPill) return;
    try {
      const s = await window.gameVault.getSensorStatus();
      if (s && s.running) {
        lhmPill.textContent = 'Active (Exact CPU Temp)';
        lhmPill.classList.remove('offline');
        btnStartLhm.textContent = 'Exact CPU Sensor Running';
        btnStartLhm.disabled = true;
      } else {
        lhmPill.textContent = s && s.bundled ? 'Ready (Bundled)' : 'Not Running';
        lhmPill.classList.add('offline');
        btnStartLhm.textContent = 'Start Exact CPU Sensor';
        btnStartLhm.disabled = false;
      }

      if (fpsPill && btnStartFpsAdmin && s && s.fps) {
        const f = s.fps;
        if (f.running) {
          fpsPill.textContent = f.elevated ? 'Active (Admin ETW)' : 'Active';
          fpsPill.classList.remove('offline');
          btnStartFpsAdmin.textContent = f.elevated ? 'FPS Counter Running (Admin)' : 'Restart FPS Counter (Admin)';
          btnStartFpsAdmin.disabled = Boolean(f.elevated);
        } else if (f.needsAdmin) {
          fpsPill.textContent = 'Needs Admin (ETW)';
          fpsPill.classList.add('offline');
          btnStartFpsAdmin.textContent = 'Start FPS Counter (Admin)';
          btnStartFpsAdmin.disabled = false;
        } else {
          fpsPill.textContent = f.bundled ? 'Ready (Bundled)' : 'Not Running';
          fpsPill.classList.add('offline');
          btnStartFpsAdmin.textContent = 'Start FPS Counter (Admin)';
          btnStartFpsAdmin.disabled = false;
        }
      }
    } catch {}
  }

  document.getElementById('btn-plugins').addEventListener('click', async () => {
    pluginsModal.classList.remove('hidden');
    renderOverlayPluginUI(await window.gameVault.getOverlayConfig());
    refreshLhmStatus();
  });
  document.getElementById('close-plugins-modal').addEventListener('click', () => pluginsModal.classList.add('hidden'));
  document.getElementById('btn-plugins-done').addEventListener('click', () => pluginsModal.classList.add('hidden'));

  overlayEnabledEl.addEventListener('change', async () => {
    const updated = await window.gameVault.updateOverlayConfig({ enabled: overlayEnabledEl.checked });
    renderOverlayPluginUI(updated);
    showToast(updated.enabled ? 'Performance Overlay Enabled (Ctrl+Shift+O)' : 'Performance Overlay Disabled', 'info');
    if (updated.enabled) setTimeout(refreshLhmStatus, 2500);
  });

  overlayOnlyGameEl.addEventListener('change', async () => {
    const updated = await window.gameVault.updateOverlayConfig({ onlyDuringGame: overlayOnlyGameEl.checked });
    renderOverlayPluginUI(updated);
  });

  overlayPosEl.addEventListener('change', async () => {
    const updated = await window.gameVault.updateOverlayConfig({ position: overlayPosEl.value });
    renderOverlayPluginUI(updated);
  });

  overlayOpacityEl.addEventListener('input', async () => {
    const op = parseFloat(overlayOpacityEl.value);
    overlayOpacityVal.textContent = `${Math.round(op * 100)}%`;
    const updated = await window.gameVault.updateOverlayConfig({ opacity: op });
    renderOverlayPluginUI(updated);
  });

  window.gameVault.onOverlayConfigChanged((cfg) => {
    renderOverlayPluginUI(cfg);
  });

  if (btnStartFpsAdmin) {
    btnStartFpsAdmin.addEventListener('click', async () => {
      btnStartFpsAdmin.disabled = true;
      btnStartFpsAdmin.textContent = 'Starting (Approve UAC)...';
      const res = await window.gameVault.startFpsElevated();
      await refreshLhmStatus();
      if (res && res.ok) {
        showToast('FPS Counter (PresentMon) started with Admin ETW access!', 'success');
      } else {
        showToast((res && res.error) || 'Could not start FPS Counter', 'error');
      }
    });
  }

  btnStartLhm.addEventListener('click', async () => {
    btnStartLhm.disabled = true;
    btnStartLhm.textContent = 'Starting (Approve UAC)...';
    const res = await window.gameVault.startExactCpuSensor();
    await refreshLhmStatus();
    if (res && res.ok) {
      showToast('Exact CPU & RAM Sensor (LibreHardwareMonitor) started!', 'success');
    } else {
      showToast((res && res.error) || 'Could not start Exact CPU Sensor', 'error');
    }
  });

  document.getElementById('btn-open-pawnio').addEventListener('click', () => {
    window.gameVault.openExternal('https://pawnio.eu/');
  });

  document.getElementById('btn-open-win-firewall').addEventListener('click', () => {
    window.gameVault.openWindowsFirewall();
  });

  // Firewall Manager Tab Toolbar
  document.getElementById('fw-browse-btn').addEventListener('click', async () => {
    showToast('Select .EXE to block internet (approve UAC)...', 'info');
    const res = await window.gameVault.browseFirewallExe();
    if (res && !res.canceled) {
      if (res.state) applyState(res.state);
      if (res.ok) showToast('Application added & internet blocked in Windows Firewall!', 'success');
      else showToast(res.error || 'Could not block application', 'error');
    }
  });

  document.getElementById('fw-cut-selected').addEventListener('click', async () => {
    if (!selectedFirewallGameId) return showToast('Select a game row first', 'info');
    const res = await window.gameVault.setFirewallBlocked(selectedFirewallGameId, true);
    if (res && res.state) applyState(res.state);
    if (res && res.ok) showToast('Internet blocked in Windows Firewall!', 'success');
    else showToast((res && res.error) || 'Firewall update failed', 'error');
  });

  document.getElementById('fw-allow-selected').addEventListener('click', async () => {
    if (!selectedFirewallGameId) return showToast('Select a game row first', 'info');
    const res = await window.gameVault.setFirewallBlocked(selectedFirewallGameId, false);
    if (res && res.state) applyState(res.state);
    if (res && res.ok) showToast('Internet allowed in Windows Firewall!', 'success');
    else showToast((res && res.error) || 'Firewall update failed', 'error');
  });

  document.getElementById('fw-refresh-btn').addEventListener('click', async () => {
    const latest = await window.gameVault.getState();
    applyState(latest);
    showToast('Firewall list refreshed', 'info');
  });

  document.getElementById('fw-allow-all-btn').addEventListener('click', async () => {
    showToast('Unblocking all games in Windows Firewall...', 'info');
    const res = await window.gameVault.allowAllFirewall();
    if (res && res.state) applyState(res.state);
    showToast(`Allowed internet for ${res.unblockedCount || 0} game(s)`, 'success');
  });

  // Sync dot on startup
  window.gameVault.getOverlayConfig().then(renderOverlayPluginUI).catch(() => {});
}

async function init() {
  wireEvents();
  const initialState = await window.gameVault.getState();
  applyState(initialState);
}

init();



