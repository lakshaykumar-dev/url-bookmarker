const $ = id => document.getElementById(id);
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const host = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const folderOf = b => b.folder || 'Unsorted';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const ALL = '\0all';
const HOME = '\0home';
const TODO = '\0todo';
const NOTES = '\0notes';
const CB = '\0cb:'; // + a Chrome bookmark folder id

// The browser's own bookmarks, read-only: every folder that holds links, e.g. "Bookmarks bar / Work".
let chromeFolders = [];
async function loadChrome() {
  const out = [];
  const walk = (node, path) => {
    const links = (node.children || []).filter(c => c.url).map(c => ({ url: c.url, title: c.title }));
    if (links.length) out.push({ key: CB + node.id, name: node.title || 'Bookmarks', path: path.join(' / '), links });
    for (const c of node.children || []) if (!c.url) walk(c, [...path, c.title]);
  };
  try { for (const root of (await chrome.bookmarks.getTree())[0].children) walk(root, [root.title]); } catch {}
  chromeFolders = out;
  if (selected.startsWith(CB) && !out.some(f => f.key === selected)) selected = ALL;
  render();
}
const chromeFolder = key => chromeFolders.find(f => f.key === key);
for (const ev of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportEnded'])
  chrome.bookmarks?.[ev]?.addListener(() => loadChrome());

// Line icon from the <symbol> sprite in bookmarks.html.
function svgIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

let toastTimer;
function toast(text, action) {
  const t = $('toast');
  t.replaceChildren(el('span', { textContent: text }));
  if (action) {
    const b = el('button', { textContent: action.label });
    b.onclick = () => { t.classList.remove('show'); action.run(); };
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 6000 : 2200);
}

// Snapshot of storage that an "Undo" button puts back.
async function snapshot() {
  return structuredClone(await chrome.storage.local.get(['bookmarks', 'folders']));
}
const undo = (before, folder) => ({
  label: 'Undo',
  run: async () => { await chrome.storage.local.set(before); select(folder); },
});

// Page edits apply on refresh, but manifest changes (e.g. the "favicon" permission that
// website icons need) only apply after the extension reloads. Do that automatically when
// manifest.json on disk has a newer version than the one Chrome loaded.
fetch(chrome.runtime.getURL('manifest.json')).then(r => r.json()).then(async m => {
  if (m.version === chrome.runtime.getManifest().version) return;
  chrome.runtime.reload(); // background reopens this page as a pinned tab afterwards
}).catch(() => {});

// Keep the main copy (opened as bookmarks.html#pinned) pinned so it stays put and is hard to
// close by accident.
if (location.hash === '#pinned') chrome.tabs.getCurrent(t => t && !t.pinned && chrome.tabs.update(t.id, { pinned: true }));

let data = { bookmarks: [], folders: [], todos: [], notes: [] };
let uses = {}; // url -> { n: times opened, last: when }, for "Frequently used" on Home
let draft = null; // unsaved new note, see Notes below
let selected = HOME; // the page always opens on Home

async function load() {
  const { bookmarks = [], folders = [], todos = [], notes = [], linkUses = {} } = await chrome.storage.local.get(['bookmarks', 'folders', 'todos', 'notes', 'linkUses']);
  uses = linkUses;
  data = { bookmarks, folders: [...new Set([...folders, ...bookmarks.map(folderOf)])], todos,
    notes: draft && !notes.some(n => n.id === draft.id) ? [draft, ...notes] : notes };
  if (![ALL, HOME, TODO, NOTES].includes(selected) && !selected.startsWith(CB) && !data.folders.includes(selected)) selected = ALL;
  render();
}

function select(name) {
  selected = name;
  $('q').value = '';
  render();
  document.querySelector('main').scrollTop = 0;
}

function navButton(name, label, count, icon) {
  const b = el('button', { className: selected === name && !$('q').value ? 'active' : '' });
  b.append(svgIcon(icon), el('span', { className: 'name', textContent: label, title: label }),
    el('span', { className: 'count', textContent: count ?? '' }));
  b.onclick = () => select(name);
  return b;
}

function row(b, i, showFolder) {
  const fav = el('span', { className: 'fav' });
  fav.append(siteIcon(b.url, 'favimg', b.icon));

  const info = el('div', { className: 'info' });
  info.append(
    trackOpens(el('a', { href: safeHref(b.url), target: '_blank', rel: 'noopener', title: b.url, textContent: b.title || b.url }), b.url),
    el('div', { className: 'meta', textContent: host(b.url) })
  );

  const li = el('li');
  li.append(fav, info);

  if (showFolder) {
    const chip = el('button', { className: 'chip', title: `Open ${folderOf(b)}` });
    chip.append(svgIcon('folder'), el('span', { textContent: folderOf(b) }));
    chip.onclick = () => select(folderOf(b));
    li.append(chip);
  }

  const actions = el('div', { className: 'row-actions' });
  const copy = el('button', { className: 'icon-btn', title: 'Copy link' });
  copy.append(svgIcon('copy'));
  copy.onclick = async () => {
    await navigator.clipboard.writeText(b.url);
    copy.replaceChildren(svgIcon('check'));
    copy.classList.add('done');
    setTimeout(() => { copy.replaceChildren(svgIcon('copy')); copy.classList.remove('done'); }, 1200);
  };
  const edit = el('button', { className: 'icon-btn', title: 'Edit title' });
  edit.append(svgIcon('pencil'));
  edit.onclick = () => editTitle(li, b, i);
  const del = el('button', { className: 'icon-btn danger', title: 'Delete' });
  del.append(svgIcon('trash'));
  del.onclick = async () => {
    if (!confirm(`Delete "${b.title || b.url}" from ${folderOf(b)}?`)) return;
    const before = await snapshot();
    data.bookmarks.splice(i, 1);
    await chrome.storage.local.set({ bookmarks: data.bookmarks }); // onChanged reloads
    toast('Bookmark deleted', undo(before, selected));
  };
  actions.append(copy);
  if (i >= 0) actions.append(edit, del);
  li.append(actions);
  return li;
}

// ---------- Frequently used (Home) ----------
const safeHref = url => /^\s*(javascript|data|vbscript):/i.test(url) ? '#' : url;

// Count a link each time it's opened from this page: click, Ctrl+click or middle click.
function trackOpens(a, url) {
  const count = () => {
    const u = uses[url];
    uses = { ...uses, [url]: { n: (u?.n || 0) + 1, last: Date.now() } };
    chrome.storage.local.set({ linkUses: uses });
  };
  a.addEventListener('click', count);
  a.addEventListener('auxclick', e => e.button === 1 && count());
  return a;
}

// The 8 most-opened links that are still saved (here or in Chrome's bookmarks).
function topLinks() {
  const known = new Map();
  for (const f of chromeFolders) for (const b of f.links) known.set(b.url, b);
  for (const b of data.bookmarks) known.set(b.url, b); // your own titles win
  return Object.entries(uses).filter(([url]) => known.has(url))
    .sort(([, a], [, b]) => b.n - a.n || b.last - a.last).slice(0, 8).map(([url]) => known.get(url));
}

function renderFrequent() {
  const top = topLinks();
  $('frequent').hidden = !top.length;
  $('frequentList').replaceChildren(...top.map(b => {
    const name = b.title || host(b.url);
    const icon = el('span', { className: 'fq-icon' });
    icon.append(siteIcon(b.url, 'favimg', b.icon));
    const a = trackOpens(el('a', { href: safeHref(b.url), target: '_blank', rel: 'noopener', title: `${name}\n${b.url}` }), b.url);
    a.append(icon, el('span', { className: 'fq-name', textContent: name }));
    const x = el('button', { className: 'fq-x', type: 'button', title: 'Remove from Frequently used' });
    x.append(svgIcon('x'));
    x.onclick = () => {
      const before = uses;
      uses = { ...uses };
      delete uses[b.url];
      chrome.storage.local.set({ linkUses: uses });
      toast(`Removed “${name}” from Frequently used`, { label: 'Undo', run: () => chrome.storage.local.set({ linkUses: before }) });
    };
    const tile = el('div', { className: 'fq' });
    tile.append(a, x);
    return tile;
  }));
}
chrome.storage.onChanged.addListener(c => {
  if (!c.linkUses) return;
  uses = c.linkUses.newValue || {};
  if (!$('home').hidden) renderFrequent();
});

// Rename a saved link in place. Enter or clicking away saves, Esc cancels. Sync carries it over
// (any change to a link gets a new stamp, and the newest version wins in the other browser).
function editTitle(li, b, i) {
  const link = li.querySelector('.info a');
  const input = el('input', { className: 'title-input', value: b.title || '', placeholder: b.url, maxLength: 300 });
  input.setAttribute('aria-label', 'Title');
  li.classList.add('editing');
  link.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async save => {
    if (done) return;
    done = true;
    const title = input.value.trim();
    if (!save || !title || title === b.title) { li.classList.remove('editing'); return input.replaceWith(link); }
    const before = await snapshot();
    data.bookmarks[i] = { ...b, title };
    await chrome.storage.local.set({ bookmarks: data.bookmarks }); // onChanged redraws
    toast('Title saved', undo(before, selected));
  };
  input.onkeydown = e => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
}

function render() {
  const { bookmarks, folders } = data;
  const q = $('q').value.trim().toLowerCase();

  const focused = document.activeElement?.closest?.('nav [data-folder]')?.dataset.folder; // keep focus across redraws
  $('nav').replaceChildren(
    navButton(HOME, 'Home', null, 'home'),
    navButton(TODO, 'To-do', data.todos.filter(t => !t.done).length || null, 'todo'),
    navButton(NOTES, 'Notes', data.notes.length || null, 'note'),
    navButton(ALL, 'All bookmarks', bookmarks.length, 'all'),
    el('div', { className: 'label', textContent: 'Folders', title: 'Drag a folder to reorder, or Alt+Up / Alt+Down' }),
    ...folders.map(folderButton),
    ...(chromeFolders.length ? [el('div', { className: 'label', textContent: 'Chrome bookmarks', title: 'Your browser bookmarks (read-only here)' })] : []),
    ...chromeFolders.map(f => { const b = navButton(f.key, f.name, f.links.length, 'bookmark'); b.title = f.path; return b; })
  );
  $('nav').querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (focused !== undefined) $('nav').querySelector(`[data-folder="${CSS.escape(focused)}"]`)?.focus();

  // Home tab: slideshow + clocks (home.js). A search always shows results instead.
  const homeMode = !q && selected === HOME;
  $('home').hidden = !homeMode;
  $('wrap').hidden = homeMode;
  document.body.classList.toggle('home-mode', homeMode); // photo behind the whole page
  if (typeof setHomeVisible === 'function') setHomeVisible(homeMode);
  const todoMode = !q && selected === TODO;
  $('todo').hidden = !todoMode;
  const notesMode = !q && selected === NOTES;
  if (!notesMode) dropDraft();
  $('notes').hidden = !notesMode;
  if (homeMode) return renderFrequent();
  if (todoMode) { $('wrap').hidden = true; return renderTodos(); }
  if (notesMode) { $('wrap').hidden = true; return renderNotes(); }

  // Search always looks across every folder.
  let rows = bookmarks.map((b, i) => [b, i]);
  const words = q.split(/\s+/);
  if (q) rows = rows.filter(([b]) => {
    const text = `${b.title} ${b.url} ${folderOf(b)}`.toLowerCase();
    return words.every(w => text.includes(w)); // every word, any order
  });
  else if (selected.startsWith(CB)) rows = (chromeFolder(selected)?.links ?? []).map(b => [b, -1]);
  else if (selected !== ALL) rows = rows.filter(([b]) => folderOf(b) === selected);
  const showFolder = !!q || selected === ALL || selected === HOME;

  $('title').textContent = q ? `Results for “${$('q').value.trim()}”` : selected === ALL ? 'All bookmarks' : chromeFolder(selected)?.path ?? selected;
  $('title').hidden = renaming;
  $('renameInput').hidden = !renaming;
  $('folderActions').hidden = renaming || !!q || selected === ALL || selected.startsWith(CB);
  $('sub').textContent = plural(rows.length, 'link');

  $('list').hidden = !rows.length;
  $('empty').hidden = !!rows.length;
  $('empty-icon').firstElementChild.setAttribute('href', q ? '#i-search' : bookmarks.length ? '#i-folder' : '#i-bookmark');
  $('empty-title').textContent = q ? 'No matches' : bookmarks.length ? 'This folder is empty' : 'No bookmarks yet';
  $('empty-text').textContent = q ? 'Try a different word, or part of the URL.'
    : 'Click the extension icon on any page to save it here.';

  $('list').replaceChildren(...rows.map(([b, i]) => row(b, i, showFolder)));
}

// ---------- Folder rename / delete ----------
let renaming = false;

$('renameBtn').onclick = () => {
  renaming = true;
  render();
  $('renameInput').value = selected;
  $('renameInput').focus();
  $('renameInput').select();
};
$('renameInput').onkeydown = e => {
  if (e.key === 'Enter') commitRename();
  if (e.key === 'Escape') { renaming = false; render(); }
};
$('renameInput').onblur = () => renaming && commitRename();

async function commitRename() {
  const old = selected, name = $('renameInput').value.trim();
  renaming = false;
  render();
  if (!name || name === old) return;

  const merge = data.folders.includes(name);
  if (merge && !confirm(`A folder named "${name}" already exists. Move all links from "${old}" into it?`)) return;

  const before = await snapshot();
  const { bookmarks = [], folders = [] } = structuredClone(before);
  const inTarget = new Set(bookmarks.filter(b => folderOf(b) === name).map(b => b.url));
  const next = bookmarks
    .filter(b => !(folderOf(b) === old && inTarget.has(b.url))) // already in target: drop the duplicate
    .map(b => (folderOf(b) === old ? { ...b, folder: name } : b));
  let nextFolders = folders.filter(f => f !== old);
  if (!merge) {
    nextFolders = [...folders];
    const at = folders.indexOf(old);
    if (at >= 0) nextFolders[at] = name; else nextFolders.push(name); // keep its place in the list
  }

  const { lastFolder } = await chrome.storage.local.get('lastFolder');
  selected = name;
  await chrome.storage.local.set({ bookmarks: next, folders: nextFolders, ...(lastFolder === old && { lastFolder: name }) });
  toast(merge ? `Moved links into “${name}”` : `Renamed to “${name}”`, undo(before, old));
}

$('deleteBtn').onclick = async () => {
  const name = selected;
  const count = data.bookmarks.filter(b => folderOf(b) === name).length;
  if (!confirm(count ? `Delete the folder "${name}" and its ${plural(count, 'link')}?` : `Delete the empty folder "${name}"?`)) return;

  const before = await snapshot();
  const { bookmarks = [], folders = [] } = before;
  select(ALL);
  await chrome.storage.local.set({
    bookmarks: bookmarks.filter(b => folderOf(b) !== name),
    folders: folders.filter(f => f !== name),
  });
  toast(`Deleted “${name}”`, undo(before, name));
};

$('q').oninput = render;
document.addEventListener('keydown', e => {
  if (e.key === '/' && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName) && !document.activeElement.isContentEditable) { e.preventDefault(); $('q').focus(); }
  if (e.key === 'Escape' && document.activeElement === $('q')) { $('q').value = ''; render(); }
});

$('export').onclick = exportJson;
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  try {
    const added = await mergeBookmarks(JSON.parse(await $('file').files[0].text()));
    toast(`Imported ${plural(added, 'new item')}. Nothing you already had was changed.`);
  } catch (e) {
    toast(`Couldn't import that file: ${e.message}`);
  }
  $('file').value = '';
};

load();
loadChrome();

// ---------- Backup into the extension's own folder ----------
// Browsers only let an extension save into Downloads by itself. Writing anywhere else needs a folder
// you pick once; the handle is kept in IndexedDB. The file is bookmarks.json (git-ignored), which a
// reinstall reads back in (background.js). The Downloads backup keeps running as a fallback.
const idb = (mode, fn) => new Promise((resolve, reject) => {
  const open = indexedDB.open('backup', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('kv');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction('kv', mode), req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  };
});
const folderState = { dir: null, at: null, error: '' };
// Chrome's permission check on a saved folder can throw or never answer (seen after updates and
// restarts). Give up after 2 s and treat it as "needs your OK", so the panel and button still work.
const permission = dir => Promise.race([dir.queryPermission({ mode: 'readwrite' }), new Promise(r => setTimeout(r, 2000, 'prompt'))]).catch(() => 'prompt');
async function showFolder() {
  const { dir, at, error } = folderState;
  const allowed = !!dir && await permission(dir) === 'granted';
  $('folderState').textContent = !dir ? `Not set${error ? ` (${error})` : ''}. Pick the extension folder (bookmark-extension) to keep a backup there too.`
    : error ? `${dir.name}: ${error}`
    : !allowed ? `${dir.name}: paused. Click "Pick folder again" and select it to keep saving there.`
    : `Saving to ${dir.name}\\bookmarks.json${at ? `, last at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}.`;
  $('folderBtn').textContent = dir && !allowed ? 'Pick folder again' : dir ? 'Change folder' : 'Choose folder';
  return allowed;
}
async function writeFolderBackup() {
  try {
    if (!(await showFolder())) return;
    const file = await (await folderState.dir.getFileHandle('bookmarks.json', { create: true })).createWritable();
    await file.write(await backupJson());
    await file.close();
    Object.assign(folderState, { at: Date.now(), error: '' });
  } catch (e) {
    folderState.error = `couldn't save (${e.message})`;
  }
  showFolder();
}
let folderTimer;
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' || !['bookmarks', 'folders', 'todos', 'notes', 'homeSettings'].some(k => c[k])) return;
  clearTimeout(folderTimer);
  folderTimer = setTimeout(writeFolderBackup, 1500);
});
$('folderBtn').onclick = async () => {
  try {
    // Always the folder picker, opened in the saved folder: selecting it grants the permission again.
    // ponytail: Chrome's own re-ask (requestPermission) never answered on some setups, so it isn't used.
    const open = startIn => showDirectoryPicker({ id: 'url-bookmarker-backup', mode: 'readwrite', ...(startIn && { startIn }) });
    const pick = await open(folderState.dir).catch(e => (e.name === 'AbortError' ? Promise.reject(e) : open())); // a broken saved folder: start fresh
    // Catch picking the wrong folder: the extension folder has this extension's manifest.json.
    const name = await pick.getFileHandle('manifest.json').then(h => h.getFile()).then(f => f.text()).then(t => JSON.parse(t).name).catch(() => null);
    if (name !== chrome.runtime.getManifest().name
      && !confirm(`"${pick.name}" isn't the extension folder, so a reinstall won't find the backup there. Use it anyway?`)) return;
    await idb('readwrite', s => s.put(pick, 'dir'));
    Object.assign(folderState, { dir: pick, error: '' });
    writeFolderBackup();
  } catch (e) {
    if (e.name === 'AbortError') return; // you closed the picker
    folderState.error = `couldn't use that folder (${e.message})`;
    showFolder();
    toast(`Couldn't use that folder: ${e.message}`);
  }
};
// On load: save once (changes may have come in while this page was closed). If the browser
// wants your OK again (it can after a restart), say so once instead of failing silently.
idb('readonly', s => s.get('dir')).then(async dir => {
  folderState.dir = dir || null;
  if (await showFolder()) return writeFolderBackup();
  if (dir) toast('Backup to the extension folder is paused.', { label: 'Pick folder', run: () => $('folderBtn').click() });
}).catch(e => { folderState.error = `couldn't read the saved folder (${e.message})`; showFolder(); });

// After a reinstall the background pulls the Downloads backup back in (see background.js).
const restoredToast = r => {
  if (!r) return;
  const { added = r } = typeof r === 'object' ? r : {};
  toast(`Restored ${plural(added, 'item')} from your backup in Downloads. Sign in under Sync to sync again.`);
  chrome.storage.local.remove('restoredNotice');
};
chrome.storage.local.get('restoredNotice').then(r => restoredToast(r.restoredNotice));
chrome.storage.onChanged.addListener(c => restoredToast(c.restoredNotice?.newValue));

// Version in the header. When GitHub has a newer release (background.js checks twice a day),
// an Update link to it appears next to Sync.
const myVersion = chrome.runtime.getManifest().version;
$('ver').textContent = `v${myVersion}`;
function isNewer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
function showUpdate(u) {
  const on = /^[\d.]+$/.test(u?.version || '') && isNewer(u.version, myVersion) && /^https:\/\/github\.com\//.test(u.url);
  $('update').hidden = !on;
  if (on) { $('update').href = u.url; $('updateLabel').textContent = `Update to v${u.version}`; }
}
chrome.storage.local.get('updateInfo').then(r => showUpdate(r.updateInfo));
chrome.storage.onChanged.addListener(c => c.updateInfo && showUpdate(c.updateInfo.newValue));
chrome.storage.onChanged.addListener(c => (c.bookmarks || c.folders || c.todos || c.notes) && load());

// ---------- Account and sync (syncing happens in background.js) ----------
async function showSync() {
  const { account, syncStatus = {} } = await chrome.storage.local.get(['account', 'syncStatus']);
  const on = !!account, err = syncStatus.error, code = !on && pending;
  const time = syncStatus.at && new Date(syncStatus.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  // Three states: signed out (email + password), waiting for the emailed code, signed in.
  // Fields in hidden parts are disabled too, so they don't block submitting the form.
  const show = (id, yes) => { $(id).hidden = !yes; $(id).querySelectorAll('input').forEach(i => (i.disabled = !yes)); };
  show('signedOut', !on && !code);
  show('outButtons', !on && !code);
  show('codeStep', !!code);
  show('codeButtons', !!code);
  show('newPwRow', code?.kind === 'reset');
  show('inButtons', on);
  $('acctCode').required = !!code;
  $('acctNewPw').required = code?.kind === 'reset';
  $('codeOk').textContent = code?.kind === 'reset' ? 'Save password' : 'Confirm';
  $('acctTitle').textContent = on ? 'Your account' : code ? 'Check your email' : 'Sign in to sync';
  $('acctHint').textContent = on ? `Signed in as ${account.email}. Your links, folders, to-dos and notes sync to your account.`
    : code?.kind === 'reset' ? `If ${code.email} has an account, we emailed it a code. Enter it and choose a new password.`
    : code ? `We emailed a code to ${code.email}. Enter it to finish creating your account.`
    : 'Keep your links, folders, to-dos and notes in your account. Sign in on any computer or browser to get them back.';
  if (!code || err) $('syncNote').textContent = err || '';
  $('syncState').textContent = !on ? '' : time && !err ? `Last synced at ${time}.` : err ? '' : 'Syncing…';
  $('syncBtn').classList.toggle('on', on && !err);
  $('syncBtn').classList.toggle('err', !!err);
  $('syncBtn').querySelector('span').textContent = on ? 'Sync' : 'Sign in';
  $('syncBtn').title = !on ? 'Sign in to sync' : err ? `Sync problem: ${err}` : time ? `Synced at ${time}` : 'Syncing…';
}
$('syncBtn').onclick = async () => {
  const open = $('syncPanel').hidden;
  $('syncPanel').hidden = !open;
  if (!open) return;
  await showSync();
  if (pending && !$('codeStep').hidden) return $('acctCode').focus();
  if ($('signedOut').hidden) return;
  // Start with the email this Chrome profile is signed in with (empty if it isn't).
  const profile = (await chrome.identity?.getProfileUserInfo({ accountStatus: 'ANY' }).catch(() => null))?.email;
  if (profile && !$('acctEmail').value) $('acctEmail').value = profile; // never over what you already typed
  ($('acctEmail').value ? $('acctPassword') : $('acctEmail')).focus();
};
const syncNow = () => chrome.runtime.sendMessage({ sync: true }).catch(() => {});
// Runs one account request with the buttons disabled; errors show under the form.
async function accountStep(fn) {
  $('syncNote').textContent = '';
  $('syncPanel').classList.add('busy');
  try { await fn(); } catch (e) { $('syncNote').textContent = e.message === 'Failed to fetch' ? "Couldn't reach the server. Check your connection." : e.message; }
  finally { $('syncPanel').classList.remove('busy'); }
}
const credentials = () => ({ email: $('acctEmail').value.trim(), password: $('acctPassword').value });
async function useAccount(account) {
  // Someone else was signed in here before: their links are safe in their account, so start
  // from this account's copy instead of mixing the two. (Writing syncStamps in the same call
  // keeps background.js from treating this as deletes.) First sign-in ever: your links upload.
  const { lastUserId } = await chrome.storage.local.get('lastUserId');
  if (lastUserId && lastUserId !== account.userId) {
    await chrome.storage.local.set({ bookmarks: [], folders: [], todos: [], notes: [], syncStamps: {} });
  }
  await chrome.storage.local.set({ account, lastUserId: account.userId, syncStatus: {} });
  $('acctPassword').value = '';
  syncNow();
}
// Creating an account and resetting a password both email a code (Supabase's {{ .Token }}),
// typed in here. No links, so nothing depends on Supabase's redirect settings.
let pending = null; // { kind: 'signup' | 'reset', email } while waiting for the code
const waitForCode = (kind, email) => {
  pending = { kind, email };
  $('acctCode').value = $('acctNewPw').value = '';
  showSync().then(() => $('acctCode').focus());
};
const verify = (type, token) => sbFetch('/auth/v1/verify', { method: 'POST', body: { type, email: pending.email, token } });
$('syncPanel').onsubmit = e => {
  e.preventDefault();
  if (!pending) return accountStep(async () => useAccount(toAccount(await sbFetch('/auth/v1/token?grant_type=password', { method: 'POST', body: credentials() }))));
  accountStep(async () => {
    const token = $('acctCode').value.trim(), { kind, email } = pending;
    let s;
    if (kind === 'signup') {
      // 'email' is the current type for a sign-up code; older Supabase versions only know 'signup'.
      s = await verify('email', token).catch(e => verify('signup', token).catch(() => { throw e; }));
    } else {
      if ($('acctNewPw').value.length < 6) throw new Error('Choose a new password of at least 6 characters.');
      s = await verify('recovery', token);
      await sbFetch('/auth/v1/user', { method: 'PUT', token: s.access_token, body: { password: $('acctNewPw').value } });
    }
    pending = null;
    $('acctCode').value = $('acctNewPw').value = '';
    await useAccount(toAccount(s));
    toast(kind === 'reset' ? `Password changed. You're signed in as ${email}.` : `Account created. You're signed in as ${email}.`);
  });
};
$('forgot').onclick = () => {
  if (!$('acctEmail').reportValidity()) return;
  accountStep(async () => {
    const { email } = credentials();
    await sbFetch('/auth/v1/recover', { method: 'POST', body: { email } });
    waitForCode('reset', email);
  });
};
$('signUp').onclick = () => {
  if (!$('syncPanel').reportValidity()) return;
  accountStep(async () => {
    const s = await sbFetch('/auth/v1/signup', { method: 'POST', body: credentials() });
    if (s?.access_token) return useAccount(toAccount(s)); // email confirmation is off in Supabase
    $('acctPassword').value = '';
    waitForCode('signup', credentials().email);
  });
};
$('resend').onclick = () => accountStep(async () => {
  const { kind, email } = pending;
  if (kind === 'reset') await sbFetch('/auth/v1/recover', { method: 'POST', body: { email } });
  else await sbFetch('/auth/v1/resend', { method: 'POST', body: { type: 'signup', email } });
  toast(`New code sent to ${email}.`);
});
$('codeBack').onclick = () => { pending = null; $('syncNote').textContent = ''; showSync(); };
$('signOut').onclick = () => accountStep(async () => {
  const { account } = await chrome.storage.local.get('account');
  await chrome.storage.local.remove(['account', 'syncStatus']);
  sbFetch('/auth/v1/logout', { method: 'POST', token: account?.access }).catch(() => {}); // ends the session on the server too
  toast('Signed out. Your links stay in this browser.');
});
$('syncNow').onclick = syncNow;
// Clicking anywhere outside a panel, or pressing Esc, closes it. (Its own button already toggles it.)
const panels = [['syncPanel', 'syncBtn'], ['homeSettings', 'homeSettingsBtn']];
document.addEventListener('pointerdown', e => {
  for (const [panel, btn] of panels) if (!$(panel).hidden && !$(panel).contains(e.target) && !$(btn).contains(e.target)) $(panel).hidden = true;
});
document.addEventListener('keydown', e => e.key === 'Escape' && panels.forEach(([panel]) => ($(panel).hidden = true)));
chrome.storage.onChanged.addListener(c => (c.account || c.syncStatus) && showSync());
document.addEventListener('visibilitychange', () => document.hidden || syncNow());
showSync();

// ---------- To-do (synced like bookmarks) ----------
const saveTodos = todos => chrome.storage.local.set({ todos }); // onChanged re-renders

function renderTodos() {
  const todos = [...data.todos].sort((a, b) => a.done - b.done); // open first, newest on top
  const open = todos.filter(t => !t.done).length;
  $('todoSub').textContent = `${open} open`;
  $('todoClear').hidden = open === todos.length;
  $('todoEmpty').hidden = !!todos.length;
  $('todoList').replaceChildren(...todos.map(t => {
    const li = el('li', { className: t.done ? 'done' : '' });
    const box = el('input', { type: 'checkbox', checked: t.done, title: t.done ? 'Mark as not done' : 'Mark as done' });
    box.onchange = () => saveTodos(data.todos.map(x => (x.id === t.id ? { ...x, done: box.checked } : x)));
    const del = el('button', { className: 'icon-btn danger', title: 'Delete task' });
    del.append(svgIcon('trash'));
    del.onclick = () => saveTodos(data.todos.filter(x => x.id !== t.id));
    li.append(box, el('span', { className: 'todo-text', textContent: t.text }), del);
    return li;
  }));
}
$('todoForm').onsubmit = e => {
  e.preventDefault();
  const text = $('todoInput').value.trim();
  if (!text) return;
  $('todoInput').value = '';
  saveTodos([{ id: crypto.randomUUID(), text, done: false, at: new Date().toISOString() }, ...data.todos]);
};
$('todoClear').onclick = async () => {
  const before = await chrome.storage.local.get('todos');
  await saveTodos(data.todos.filter(t => !t.done));
  toast('Finished tasks cleared', { label: 'Undo', run: () => chrome.storage.local.set(before) });
};

// ---------- Notes (synced like bookmarks) ----------
// A note is a document with tabs, like OneNote: {id, title, tabs: [{id, title, html, body}], body, updated}.
// Each tab has its own page: html is the formatted text, body the same as plain text. The note's
// body is all tabs' text, for the list preview. Notes from before tabs have only html/body:
// they open as one tab, "Page 1" (id "main", the same in every browser so sync matches it up).
let noteId = null; // the open note
const tabsOf = n => (n.tabs?.length ? n.tabs : [{ id: 'main', title: 'Page 1', html: n.html ?? textToHtml(n.body), body: n.body || '' }]);
// The tab each note was last on (this browser only).
let openTabs = {};
try { openTabs = JSON.parse(localStorage.getItem('noteTabs') || '{}'); } catch {}
const tabIdOf = n => (tabsOf(n).some(t => t.id === openTabs[n.id]) ? openTabs[n.id] : tabsOf(n)[0].id);
function setTab(nId, tId) {
  openTabs[nId] = tId;
  try { localStorage.setItem('noteTabs', JSON.stringify(openTabs)); } catch {}
}
// Change a note (fn gets it with its tabs) and save it.
function commitNote(id, fn) {
  data.notes = data.notes.map(x => {
    if (x.id !== id) return x;
    const { html, ...n } = fn({ ...x, tabs: tabsOf(x) });
    return { ...n, body: n.tabs.map(t => (t.body || '').trim()).filter(Boolean).join('\n'), updated: new Date().toISOString() };
  });
  if (draft?.id === id) draft = null;
  chrome.storage.local.set({ notes: data.notes.filter(x => x.id !== draft?.id) });
}
// A new note stays a draft (not saved, not synced) until you type in it, so clicking
// New note and walking away doesn't leave an empty "Untitled" behind.
const isEmptyNote = n => !(n.title || '').trim() && !(n.body || '').trim() && tabsOf(n).length < 2;
function dropDraft(keepId) {
  if (!draft || draft.id === keepId) return;
  data.notes = data.notes.filter(n => n.id !== draft.id);
  draft = null;
}
let noteTimer;
const when = iso => {
  const d = new Date(iso);
  if (isNaN(d)) return ''; // synced note without a date
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};
const textToHtml = s => (s || '').split('\n').map(l => `<div>${el('div', { textContent: l }).innerHTML || '<br>'}</div>`).join('');

// Keep only simple formatting. Notes come from sync and from pasted web pages, so drop
// scripts, styles, colours, images and every attribute except links and checklist ticks.
const NOTE_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'H1', 'H2', 'H3', 'P', 'DIV', 'BR', 'UL', 'OL', 'LI', 'A', 'BLOCKQUOTE', 'CODE', 'PRE']);
const DROP_WITH_CONTENT = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'HEAD', 'TITLE', 'META', 'LINK']);
function cleanHtml(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  const walk = node => {
    for (const c of [...node.children]) {
      walk(c);
      const tag = c.tagName.toUpperCase();
      if (!NOTE_TAGS.has(tag)) { c.replaceWith(...(DROP_WITH_CONTENT.has(tag) ? [] : c.childNodes)); continue; }
      const cls = [...c.classList].filter(x => x === 'checklist' || x === 'checked');
      for (const a of [...c.attributes]) {
        if (!(a.name === 'href' && tag === 'A' && /^(https?:|mailto:)/i.test(a.value.trim()))) c.removeAttribute(a.name);
      }
      if (cls.length) c.className = cls.join(' ');
    }
  };
  walk(t.content);
  return t.innerHTML;
}

function renderNotes() {
  const typingIn = $('noteEditor').contains(document.activeElement) ? noteId : null;
  const junk = data.notes.filter(n => n.id !== draft?.id && n.id !== typingIn && isEmptyNote(n));
  if (junk.length) {
    data.notes = data.notes.filter(n => !junk.includes(n));
    chrome.storage.local.set({ notes: data.notes.filter(n => n.id !== draft?.id) });
  }
  const notes = [...data.notes].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || ''))); // last edited on top
  if (!notes.some(n => n.id === noteId)) noteId = notes[0]?.id ?? null;
  $('notesSub').textContent = plural(notes.length, 'note');
  $('notesEmpty').hidden = !!notes.length;
  $('notesBody').hidden = !notes.length;
  $('noteList').replaceChildren(...notes.map(n => {
    // Just the name (and tab count): no text preview, so what's inside stays out of sight.
    const title = (n.title || '').trim() || 'Untitled', tabs = tabsOf(n).length;
    const b = el('button', { className: `note-item${n.id === noteId ? ' active' : ''}`, title: `${title}
Edited ${when(n.updated)}` });
    b.append(svgIcon('note'), el('strong', { textContent: title }));
    if (tabs > 1) b.append(el('span', { className: 'count', textContent: tabs, title: plural(tabs, 'tab') }));
    b.onclick = () => { flushNote(); dropDraft(n.id); noteId = n.id; renderNotes(); };
    return b;
  }));
  const n = notes.find(x => x.id === noteId);
  if (!n) return;
  const tabId = tabIdOf(n), tab = tabsOf(n).find(t => t.id === tabId);
  renderTabs(n, tabId);
  // Don't overwrite what you're typing: only refill for another note or tab, or when the editor isn't focused.
  const ed = $('noteEditor');
  const typing = ed.contains(document.activeElement) && !$('noteTabs').contains(document.activeElement);
  if (ed.dataset.id !== n.id || ed.dataset.tab !== tabId || !typing) {
    ed.dataset.id = n.id;
    ed.dataset.tab = tabId;
    if (document.activeElement !== $('noteTitle')) $('noteTitle').value = n.title || '';
    $('noteText').innerHTML = cleanHtml(tab.html ?? textToHtml(tab.body));
    ed.dataset.loaded = $('noteText').innerHTML; // so just opening a note doesn't count as an edit
    ed.dataset.title = n.title || '';
    $('noteSaved').textContent = `Edited ${when(n.updated)}`;
    updateTools();
  }
}

// ---------- Tabs ----------
function renderTabs(n, tabId) {
  const strip = $('noteTabs');
  if (strip.querySelector('input')) return; // renaming a tab: leave it alone
  const tabs = tabsOf(n);
  const items = tabs.map(t => {
    const item = el('div', { className: `note-tab${t.id === tabId ? ' active' : ''}` });
    const name = el('button', { type: 'button', className: 'tab-name', textContent: (t.title || '').trim() || 'Untitled',
      title: t.id === tabId ? 'Click to rename, drag to move' : 'Open tab (double-click to rename), drag to move' });
    name.setAttribute('role', 'tab');
    name.setAttribute('aria-selected', String(t.id === tabId));
    name.onclick = () => (t.id === tabId ? renameTab(item, n.id, t) : openTab(n.id, t.id));
    name.onkeydown = e => { if (e.key === 'F2') renameTab(item, n.id, t); };
    item.append(name);
    if (tabs.length > 1) {
      const x = el('button', { type: 'button', className: 'tab-x', title: 'Delete tab' });
      x.append(svgIcon('x'));
      x.onclick = () => deleteTab(n.id, t.id);
      item.append(x);
    }
    // Drag a tab to move it.
    item.draggable = true;
    item.ondragstart = e => { e.dataTransfer.setData('text/x-tab', t.id); e.dataTransfer.effectAllowed = 'move'; item.classList.add('dragging'); };
    item.ondragend = () => { item.classList.remove('dragging'); clearTabDrop(); };
    item.ondragover = e => {
      if (!e.dataTransfer.types.includes('text/x-tab')) return;
      e.preventDefault();
      const r = item.getBoundingClientRect();
      clearTabDrop();
      item.classList.add(e.clientX > r.left + r.width / 2 ? 'drop-after' : 'drop-before');
    };
    item.ondragleave = () => item.classList.remove('drop-before', 'drop-after');
    item.ondrop = e => {
      e.preventDefault();
      const from = e.dataTransfer.getData('text/x-tab'), after = item.classList.contains('drop-after');
      clearTabDrop();
      if (!from || from === t.id) return;
      flushNote();
      commitNote(n.id, d => {
        const moving = d.tabs.find(x => x.id === from), rest = d.tabs.filter(x => x.id !== from);
        rest.splice(rest.findIndex(x => x.id === t.id) + (after ? 1 : 0), 0, moving);
        return { ...d, tabs: rest };
      });
      renderNotes();
    };
    return item;
  });
  const add = el('button', { type: 'button', className: 'tab-add', title: 'New tab' });
  add.append(svgIcon('plus'));
  add.onclick = () => addTab(n.id);
  strip.replaceChildren(...items, add);
  strip.querySelector('.note-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
const clearTabDrop = () => document.querySelectorAll('.note-tab.drop-before, .note-tab.drop-after')
  .forEach(x => x.classList.remove('drop-before', 'drop-after'));

function openTab(nId, tId) {
  flushNote();
  setTab(nId, tId);
  renderNotes();
}
function addTab(nId) {
  flushNote();
  const id = crypto.randomUUID();
  commitNote(nId, n => ({ ...n, tabs: [...n.tabs, { id, title: `Page ${n.tabs.length + 1}`, html: '', body: '' }] }));
  setTab(nId, id);
  renderNotes();
  const item = [...$('noteTabs').querySelectorAll('.note-tab')].at(-1);
  renameTab(item, nId, tabsOf(data.notes.find(x => x.id === nId)).at(-1)); // name it straight away
}
function renameTab(item, nId, t) {
  const name = item.querySelector('.tab-name');
  const input = el('input', { value: t.title || '', maxLength: 60, placeholder: 'Tab name' });
  input.setAttribute('aria-label', 'Tab name');
  name.replaceWith(input);
  item.draggable = false;
  input.focus();
  input.select();
  let done = false;
  const finish = save => {
    if (done) return;
    done = true;
    input.replaceWith(name); // first, so the redraw below isn't skipped
    const title = input.value.trim();
    if (save && title && title !== t.title) commitNote(nId, n => ({ ...n, tabs: n.tabs.map(x => (x.id === t.id ? { ...x, title } : x)) }));
    renderNotes();
  };
  input.onkeydown = e => {
    if (e.key === 'Enter') { finish(true); $('noteText').focus(); }
    if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
}
async function deleteTab(nId, tId) {
  flushNote();
  const n = data.notes.find(x => x.id === nId), tabs = tabsOf(n), t = tabs.find(x => x.id === tId);
  if (tabs.length < 2) return;
  if ((t.body || '').trim() && !confirm(`Delete the tab "${(t.title || '').trim() || 'Untitled'}" and its text?`)) return;
  const before = structuredClone(await chrome.storage.local.get('notes'));
  const i = tabs.indexOf(t);
  if (tabIdOf(n) === tId) setTab(nId, (tabs[i + 1] || tabs[i - 1]).id);
  commitNote(nId, d => ({ ...d, tabs: d.tabs.filter(x => x.id !== tId) }));
  renderNotes();
  toast('Tab deleted', { label: 'Undo', run: () => { setTab(nId, tId); chrome.storage.local.set(before); } });
}

// Saves 0.6 s after you stop typing, and when you leave the note or tab.
function flushNote() {
  clearTimeout(noteTimer);
  const ed = $('noteEditor');
  const n = data.notes.find(x => x.id === ed.dataset.id);
  if (!n) return;
  const title = $('noteTitle').value, html = $('noteText').innerHTML;
  if (ed.dataset.title === title && html === ed.dataset.loaded) return;
  ed.dataset.loaded = html;
  ed.dataset.title = title;
  const body = $('noteText').innerText, tabId = ed.dataset.tab;
  if (draft?.id === n.id && !title.trim() && !body.trim()) return; // still blank: keep it a draft
  commitNote(n.id, d => ({ ...d, title, tabs: d.tabs.map(t => (t.id === tabId ? { ...t, html, body } : t)) }));
  $('noteSaved').textContent = 'Saved';
}
function onNoteInput() {
  const t = $('noteText');
  if (/^(<br>|<div><br><\/div>)$/.test(t.innerHTML)) t.innerHTML = ''; // so the placeholder comes back
  $('noteSaved').textContent = 'Saving…';
  clearTimeout(noteTimer);
  noteTimer = setTimeout(flushNote, 600);
}
$('noteTitle').oninput = $('noteText').oninput = onNoteInput;
$('noteEditor').addEventListener('focusout', e => !$('noteTabs').contains(e.target) && flushNote());
$('noteTitle').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('noteText').focus(); } };
window.addEventListener('beforeunload', flushNote);

// Pasting from a web page keeps bold/lists/links but not its fonts and colours.
$('noteText').addEventListener('paste', e => {
  const html = e.clipboardData.getData('text/html');
  if (!html) return; // plain text pastes as it is
  e.preventDefault();
  document.execCommand('insertHTML', false, cleanHtml(html));
});

$('noteText').addEventListener('click', e => {
  const a = e.target.closest('a');
  if (a && (e.ctrlKey || e.metaKey)) return window.open(a.href, '_blank', 'noopener');
  // The tick box is drawn just left of the list item.
  const li = e.target.closest('ul.checklist > li');
  if (li && e.clientX < li.getBoundingClientRect().left) { li.classList.toggle('checked'); onNoteInput(); }
});

// ---------- Formatting toolbar ----------
// ponytail: execCommand is deprecated but every Chromium browser supports it; swap for a
// small editor library if it is ever removed.
const listOf = () => {
  const n = getSelection().anchorNode;
  return (n?.nodeType === 1 ? n : n?.parentElement)?.closest('#noteText ul');
};
const isHeading = () => /^h2$/i.test(document.queryCommandValue('formatBlock'));
function updateTools() {
  const inNote = $('noteText').contains(getSelection().anchorNode);
  for (const b of document.querySelectorAll('#noteTools [data-cmd]')) {
    const c = b.dataset.cmd;
    let on = false;
    if (inNote) try {
      on = c === 'heading' ? isHeading()
        : c === 'checklist' ? !!listOf()?.classList.contains('checklist')
        : c === 'insertUnorderedList' ? !!listOf() && !listOf().classList.contains('checklist')
        : ['bold', 'italic', 'underline', 'strikeThrough', 'insertOrderedList'].includes(c) && document.queryCommandState(c);
    } catch {}
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
  }
}
document.addEventListener('selectionchange', () => $('noteText').contains(getSelection().anchorNode) && updateTools());

$('noteTools').addEventListener('mousedown', e => e.preventDefault()); // keep the text selected
$('noteTools').addEventListener('click', e => {
  const cmd = e.target.closest('button')?.dataset.cmd;
  if (!cmd) return;
  if (!$('noteText').contains(getSelection().anchorNode)) $('noteText').focus();
  if (cmd === 'heading') document.execCommand('formatBlock', false, isHeading() ? 'div' : 'h2');
  else if (cmd === 'checklist') {
    if (listOf()?.classList.contains('checklist')) document.execCommand('insertUnorderedList'); // turn it off
    else {
      if (!listOf()) document.execCommand('insertUnorderedList');
      listOf()?.classList.add('checklist');
    }
  } else if (cmd === 'insertUnorderedList' && listOf()?.classList.contains('checklist')) {
    listOf().classList.remove('checklist'); // checklist -> plain bullets
  } else if (cmd === 'createLink') {
    const url = prompt('Link address (Ctrl+click a link to open it)', 'https://')?.trim();
    if (url && /^(https?:|mailto:)/i.test(url)) document.execCommand('createLink', false, url);
  } else document.execCommand(cmd);
  onNoteInput();
  updateTools();
});

const newNote = () => {
  flushNote();
  if (!draft) {
    draft = { id: crypto.randomUUID(), title: '', tabs: [{ id: crypto.randomUUID(), title: 'Page 1', html: '', body: '' }], body: '', updated: new Date().toISOString() };
    data.notes = [draft, ...data.notes];
  }
  noteId = draft.id;
  renderNotes();
  $('noteSaved').textContent = 'New note';
  $('noteTitle').focus();
};
$('newNote').onclick = $('newNoteEmpty').onclick = newNote;

// Copies the open page as rich text (bold, lists, links…) plus plain text for apps without formatting.
// Checklist ticks are CSS-drawn, so they become ☐/☑ characters to survive the paste.
$('copyNote').onclick = async () => {
  const text = $('noteText').innerText.trim();
  if (!text) return toast('Nothing to copy on this page');
  const copy = $('noteText').cloneNode(true);
  copy.querySelectorAll('ul.checklist > li').forEach(li => li.prepend(li.classList.contains('checked') ? '☑ ' : '☐ '));
  const blob = (s, type) => new Blob([s], { type });
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob(copy.innerHTML, 'text/html'), 'text/plain': blob(text, 'text/plain') })]);
    toast('Copied with formatting');
  } catch (e) {
    toast(`Couldn't copy: ${e.message}`);
  }
};

$('deleteNote').onclick = async () => {
  const n = data.notes.find(x => x.id === noteId);
  if (!n) return;
  clearTimeout(noteTimer);
  if (n.id === draft?.id) { dropDraft(); noteId = null; return renderNotes(); } // never saved: nothing to confirm
  const tabs = tabsOf(n).length;
  if (!confirm(`Delete "${(n.title || '').trim() || 'Untitled'}"${tabs > 1 ? ` and all ${tabs} tabs` : ''}?`)) return;
  const before = await chrome.storage.local.get('notes');
  await chrome.storage.local.set({ notes: data.notes.filter(x => x.id !== n.id) });
  toast('Note deleted', { label: 'Undo', run: () => { noteId = n.id; chrome.storage.local.set(before); } });
};

// ---------- Reorder folders: drag in the sidebar, or Alt+Up / Alt+Down on a folder ----------
function moveFolder(name, to) {
  const list = data.folders.filter(f => f !== name);
  list.splice(Math.max(0, Math.min(to, list.length)), 0, name);
  if (list.join('\n') === data.folders.join('\n')) return;
  data.folders = list;
  render();
  chrome.storage.local.set({ folders: list });
}
const clearDrop = () => document.querySelectorAll('nav .drop-before, nav .drop-after')
  .forEach(x => x.classList.remove('drop-before', 'drop-after'));

function folderButton(f) {
  const b = navButton(f, f, data.bookmarks.filter(x => folderOf(x) === f).length, 'folder');
  b.draggable = true;
  b.dataset.folder = f;
  b.ondragstart = e => {
    e.dataTransfer.setData('text/x-folder', f);
    e.dataTransfer.effectAllowed = 'move';
    b.classList.add('dragging');
  };
  b.ondragend = () => { b.classList.remove('dragging'); clearDrop(); };
  b.ondragover = e => {
    if (!e.dataTransfer.types.includes('text/x-folder')) return;
    e.preventDefault();
    const r = b.getBoundingClientRect();
    const row = getComputedStyle($('nav')).display === 'flex'; // narrow window: folders are a horizontal strip
    const after = row ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
    clearDrop();
    b.classList.add(after ? 'drop-after' : 'drop-before');
  };
  b.ondragleave = () => b.classList.remove('drop-before', 'drop-after');
  b.ondrop = e => {
    e.preventDefault();
    const from = e.dataTransfer.getData('text/x-folder');
    const after = b.classList.contains('drop-after');
    clearDrop();
    if (!from || from === f) return;
    moveFolder(from, data.folders.filter(x => x !== from).indexOf(f) + (after ? 1 : 0));
  };
  b.onkeydown = e => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    moveFolder(f, data.folders.indexOf(f) + (e.key === 'ArrowUp' ? -1 : 1)); // render() keeps it focused
  };
  return b;
}
