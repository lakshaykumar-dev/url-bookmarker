importScripts('shared.js');

// 1) On install / reload. (bookmarks.json in this folder is read by the restore below.)
chrome.runtime.onInstalled.addListener(async () => {
  // Old keys, no longer used. The GitHub Gist sync was replaced by sign-in: drop its token everywhere.
  await chrome.storage.local.remove(['reopenPage', 'seedText', 'syncSettings', 'syncDisabled']);
  chrome.storage.sync.remove('ghToken').catch(() => {});
  ensurePage();
});

// Right-click a link (or the page) -> "Save to URL Bookmarker": opens the normal save popup
// for that link, so the folder suggestion works the same.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => // reload/update: don't add it twice
    chrome.contextMenus.create({ id: 'save', title: 'Save to URL Bookmarker…', contexts: ['link', 'page'] }));
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = info.linkUrl || info.pageUrl;
  const title = info.linkUrl ? (info.selectionText || info.linkText || '').trim() || url : tab?.title || url;
  await chrome.storage.session.set({ pendingSave: { url, title, favIconUrl: info.linkUrl ? undefined : tab?.favIconUrl, at: Date.now() } });
  try { await chrome.action.openPopup(); } catch {
    // Older browser or no toolbar button: show the same popup in a small window.
    chrome.windows.create({ url: 'popup.html', type: 'popup', width: 380, height: 480 });
  }
});

// 2) The bookmarks page always stays open as a pinned tab.
//    Chrome doesn't let extensions block closing a tab, so if it's closed we open it again.
const PAGE = chrome.runtime.getURL(PINNED_PAGE);

// A tab Chrome restored before the extension finished loading (or open while it reloaded)
// stays on "…is blocked" (ERR_BLOCKED_BY_CLIENT) even once we're running. Ours is titled "Bookmarks".
const dead = t => t.status === 'complete' && t.title !== 'Bookmarks';
chrome.tabs.onActivated.addListener(({ tabId }) => chrome.tabs.get(tabId)
  .then(t => [t.url, t.pendingUrl].some(u => u?.startsWith(chrome.runtime.getURL('bookmarks.html'))) && dead(t) && chrome.tabs.reload(tabId))
  .catch(() => {}));

let pending; // startup fires several events at once; only open one tab
// windowId: where to open it if it's missing. Default: the window you used last.
function ensurePage(windowId) {
  pending ??= (async () => {
    const open = await findPinnedPages();
    // Copies left over from earlier restarts: keep one (the one you're looking at, if any).
    open.sort((a, b) => dead(a) - dead(b) || b.active - a.active);
    if (open.length > 1) await chrome.tabs.remove(open.slice(1).map(t => t.id)).catch(() => {});
    if (open.length) return dead(open[0]) && chrome.tabs.reload(open[0].id);
    if (windowId === undefined) {
      windowId = (await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null))?.id;
    }
    if (windowId !== undefined) await chrome.tabs.create({ url: PAGE, pinned: true, active: false, windowId });
  })().catch(console.error).finally(() => setTimeout(() => (pending = null), 1000));
  return pending;
}

chrome.runtime.onStartup.addListener(() => ensurePage());
chrome.windows.onCreated.addListener(() => ensurePage()); // covers Chrome starting with no windows yet
chrome.tabs.onRemoved.addListener((tabId, { windowId, isWindowClosing }) => {
  // Closed by itself: reopen in the same window. Closing the whole window / quitting
  // Chrome is fine; it comes back next start.
  if (!isWindowClosing) setTimeout(() => ensurePage(windowId), 300);
});

// 2) Every change is backed up silently to Downloads/URL Bookmarker/bookmarks.json.
// The bubble is hidden only while a backup saves. If the browser stopped this script mid-backup,
// turn it back on whenever the script starts again.
chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
let timer;
const backupIds = new Set();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || (!changes.bookmarks && !changes.folders && !changes.todos && !changes.notes && !changes.homeSettings)) return;
  clearTimeout(timer);
  timer = setTimeout(backup, 1000);
});

// Installed or reinstalled (the browser wiped this extension's storage): read the backups back in,
// once, before a new backup overwrites them. Only once per install: Chrome and Edge both write
// these files, so reading them again later would bring back links the other browser deleted.
//  1. bookmarks.json in this extension's folder (the backup folder you picked, or a file you put there)
//  2. Downloads/URL Bookmarker/bookmarks.json. Reading it works because an unpacked extension may
//     read local files ("Allow access to file URLs", on by default for unpacked extensions).
// Both are merged: nothing is overwritten, missing items are added.
const restoring = (async () => {
  const { restoreChecked } = await chrome.storage.local.get('restoreChecked');
  if (restoreChecked) return;
  let added = 0;
  const sources = [
    () => chrome.runtime.getURL('bookmarks.json'),
    async () => {
      const dir = await chrome.extension.isAllowedFileSchemeAccess() && await downloadsFolder();
      return dir && encodeURI(`file:///${dir.replace(/\\/g, '/')}/bookmarks.json`);
    },
  ];
  for (const where of sources) {
    try {
      const url = await where();
      const res = url && await fetch(url).catch(() => null);
      const data = res?.ok && JSON.parse(await res.text());
      if (!data) continue;
      added += await mergeBookmarks(data);
      const { homeSettings = {} } = await chrome.storage.local.get('homeSettings');
      if (data.home && !homeSettings.name && !homeSettings.zones) await chrome.storage.local.set({ homeSettings: { ...homeSettings, ...data.home } });
    } catch (e) { console.error('Restore from backup failed', e); }
  }
  if (added) await chrome.storage.local.set({ restoredNotice: { added } }); // the bookmarks page shows a toast
  await chrome.storage.local.set({ restoreChecked: true });
})();

// Extensions can't ask where Downloads is, so save a tiny file next to the backup, read its
// full path, then delete it.
async function downloadsFolder() {
  await chrome.downloads.setUiOptions({ enabled: false }).catch(() => {});
  try {
    const id = await chrome.downloads.download({ url: 'data:text/plain,', filename: 'URL Bookmarker/where.txt', conflictAction: 'overwrite', saveAs: false });
    let item;
    for (let i = 0; i < 100 && (item = (await chrome.downloads.search({ id }))[0])?.state === 'in_progress'; i++) await new Promise(r => setTimeout(r, 100));
    await chrome.downloads.removeFile(id).catch(() => {});
    await chrome.downloads.erase({ id });
    return item?.state === 'complete' ? item.filename.replace(/[\\/][^\\/]+$/, '') : null;
  } finally {
    chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
  }
}

async function backup() {
  await restoring; // never overwrite the old backup before it was read back
  const json = await backupJson();
  // ponytail: hides Chrome's download bubble only while our backup is saving.
  await chrome.downloads.setUiOptions({ enabled: false });
  try {
    backupIds.add(await chrome.downloads.download({
      url: 'data:application/json;charset=utf-8,' + encodeURIComponent(json),
      filename: 'URL Bookmarker/bookmarks.json',
      conflictAction: 'overwrite',
      saveAs: false,
    }));
  } catch (e) {
    console.error('Backup failed', e);
    chrome.downloads.setUiOptions({ enabled: true });
  }
}

// 4) Sync through your account (Supabase), so every browser and PC you sign in on shares one list.
let chain = Promise.resolve(); // stamping and syncing run one at a time
const queue = fn => (chain = chain.then(fn).catch(console.error));

// Stamp every add/remove. A write that includes syncStamps came from sync itself: skip it.
chrome.storage.onChanged.addListener((changes, area) => {
  const hs = changes.homeSettings;
  const changed = k => JSON.stringify(hs?.oldValue?.[k] ?? null) !== JSON.stringify(hs?.newValue?.[k] ?? null);
  const settings = hs ? ['name', 'zones'].filter(changed) : [];
  if (area !== 'local' || changes.syncStamps || (!changes.bookmarks && !changes.folders && !changes.todos && !changes.notes && !settings.length)) return;
  queue(async () => {
    const now = Date.now();
    const { syncStamps = {} } = await chrome.storage.local.get('syncStamps');
    for (const k of settings) syncStamps[`p:${k}`] = { t: now };
    const diff = (ch, key) => { // added or edited -> {t}, removed -> {t, del}
      if (!ch) return;
      const before = new Map((ch.oldValue || []).map(x => [key(x), JSON.stringify(x)]));
      const after = new Map((ch.newValue || []).map(x => [key(x), JSON.stringify(x)]));
      for (const [k, v] of after) if (before.get(k) !== v) syncStamps[k] = { t: now };
      for (const k of before.keys()) if (!after.has(k)) syncStamps[k] = { t: now, del: true };
    };
    diff(changes.bookmarks, bKey);
    diff(changes.folders, fKey);
    // You dragged a folder: the folders both lists share are now in a different order.
    // (Comparing only shared folders still works when a folder was added or renamed at the same time.)
    const { oldValue: was = [], newValue: is = [] } = changes.folders || {};
    const shared = list => list.filter(f => was.includes(f) && is.includes(f)).join('\n');
    if (shared(was) !== shared(is)) syncStamps['o:folders'] = { t: now };
    diff(changes.todos, tKey);
    diff(changes.notes, nKey);
    await chrome.storage.local.set({ syncStamps });
  });
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => queue(sync), 2000);
});
let syncTimer;

// Signed in (chrome.storage.local `account`): read your row, merge, write it back if it changed.
async function sync() {
  let { account: a, syncStatus = {} } = await chrome.storage.local.get(['account', 'syncStatus']);
  if (!a) return;
  try {
    if (Date.now() > a.expires - 60e3) { // access tokens last an hour: refresh first
      try {
        a = toAccount(await sbFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: a.refresh } }));
      } catch (e) {
        if (e.status !== 400 && e.status !== 401) throw e;
        await chrome.storage.local.remove('account'); // the session ended (password changed, signed out elsewhere)
        return chrome.storage.local.set({ syncStatus: { error: 'You were signed out. Sign in again to sync.' } });
      }
      if (!(await chrome.storage.local.get('account')).account) return; // signed out meanwhile
      await chrome.storage.local.set({ account: a });
    }
    const rows = await sbFetch('/rest/v1/bookmarker_data?select=data', { token: a.access });
    const remote = { bookmarks: [], folders: [], todos: [], notes: [], stamps: {} };
    const got = rows?.[0]?.data;
    if (got) for (const k of Object.keys(got)) if (got[k] != null) remote[k] = got[k];
    for (const k of ['bookmarks', 'folders', 'todos', 'notes']) if (!Array.isArray(remote[k])) remote[k] = [];
    const local = await chrome.storage.local.get(['bookmarks', 'folders', 'todos', 'notes', 'syncStamps', 'homeSettings']);
    const mine = { name: local.homeSettings?.name || '', zones: local.homeSettings?.zones, bookmarks: local.bookmarks || [], folders: local.folders || [], todos: local.todos || [], notes: local.notes || [], stamps: local.syncStamps || {} };
    const merged = mergeSync(mine, remote);
    // ponytail: an edit landing between this read and the write below (a few ms) is lost locally; its stamp survives.
    if (syncFingerprint(merged) !== syncFingerprint(mine)) {
      await chrome.storage.local.set({ bookmarks: merged.bookmarks, folders: merged.folders, todos: merged.todos, notes: merged.notes, syncStamps: merged.stamps,
        homeSettings: { ...local.homeSettings, name: merged.name, ...(merged.zones && { zones: merged.zones }) } });
    }
    // ponytail: two browsers writing in the same second: the later write wins and the other's change comes back on its next sync.
    if (!got || syncFingerprint(merged) !== syncFingerprint(remote)) {
      await sbFetch('/rest/v1/bookmarker_data', { method: 'POST', token: a.access, prefer: 'resolution=merge-duplicates,return=minimal',
        body: { user_id: a.userId, data: merged, updated_at: new Date().toISOString() } });
    }
    await chrome.storage.local.set({ syncStatus: { at: Date.now() } });
  } catch (e) {
    if (e.status === 401) await chrome.storage.local.set({ account: { ...a, expires: 0 } }); // refresh on the next try
    await chrome.storage.local.set({ syncStatus: { at: syncStatus.at, error: e.message || 'Sync failed. Check your connection.' } });
  }
}

chrome.alarms.get('sync', a => a || chrome.alarms.create('sync', { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener(a => {
  if (a.name !== 'sync') return;
  queue(sync);
  reloadIfUpdated();
  checkRelease();
});
// A newer release on GitHub? The bookmarks page then shows an Update link to it.
// At most twice a day (GitHub allows 60 unauthenticated calls an hour).
async function checkRelease(force) {
  const { updateInfo } = await chrome.storage.local.get('updateInfo');
  if (!force && Date.now() - (updateInfo?.at ?? 0) < 12 * 36e5) return;
  let info = { ...updateInfo, at: Date.now() };
  try {
    const r = await fetch('https://api.github.com/repos/lakshaykumar-smartdata/url-bookmarker/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
    if (r.ok) {
      const { tag_name, html_url } = await r.json();
      info = { at: Date.now(), version: String(tag_name).replace(/^v/, ''), url: html_url };
    }
  } catch {}
  await chrome.storage.local.set({ updateInfo: info });
}
chrome.runtime.onStartup.addListener(() => checkRelease());
chrome.runtime.onInstalled.addListener(() => checkRelease(true));
// New files on disk (git pull, an edit) apply within a minute in every browser, even if the
// bookmarks tab is never refreshed. The bookmarks tab reopens by itself afterwards.
async function reloadIfUpdated() {
  try {
    const m = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
    if (m.version !== chrome.runtime.getManifest().version) chrome.runtime.reload();
  } catch {}
}
chrome.runtime.onStartup.addListener(() => queue(sync));
chrome.runtime.onMessage.addListener((m, _, reply) => {
  if (!m?.sync) return;
  queue(sync).then(() => reply(true));
  return true;
});

chrome.downloads.onChanged.addListener(({ id, state }) => {
  if (!backupIds.has(id) || !state || state.current === 'in_progress') return;
  backupIds.delete(id);
  chrome.downloads.erase({ id }); // removes the history entry only; the file stays
  chrome.downloads.setUiOptions({ enabled: true });
});
