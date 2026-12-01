# URL Bookmarker

A Chrome extension (Manifest V3) that gives you one page for everything you keep: links saved into folders, a Home screen with a photo slideshow, clocks and your most-used sites, a to-do list, and notes with tabs. Sign in with your email and password, and it all syncs to your account: sign in on any computer or browser and everything is there.

*Developed by Lakshay.*

## Screenshots

The screenshots use made-up sample data.

**Popup:** click the toolbar icon on any page, change the title if you like, pick a folder and save.

<img src="screenshots/popup.png" alt="Save popup" width="340">

**Home:** greeting, clock, Google search, your 8 most-used links and world clocks, over an Unsplash slideshow.

![Home](screenshots/home.png)

**Folders:** every saved link as a card with its site icon. Press `/` to search all folders.

![A folder of links](screenshots/folder.png)

**To-do:** a simple checklist. Type a task and press Enter.

![To-do list](screenshots/todo.png)

**Notes:** each note is a document with its own tabs, like OneNote.

![Notes with tabs](screenshots/notes.png)

**Sign in:** create an account or sign in with your email and password, and pick a backup folder.

![Sync panel](screenshots/sync.png)

**Update:** when a newer release is on GitHub, a blue button appears next to Sync and opens the release page.

![Update button](screenshots/update.png)

## Install

1. Download `url-bookmarker-<version>.zip` from [Releases](https://github.com/lakshaykumar-smartdata/url-bookmarker/releases) (or clone this repo) and unzip it to a folder that won't move, e.g. `C:\Extensions\url-bookmarker`. Avoid OneDrive, Downloads and USB drives: if Chrome can't find the folder at startup, it turns the extension off.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick that folder.
4. Pin the extension. Click it on any page to save that page into a folder. The bookmarks page stays open as a pinned tab.

## Features

- **Save from the toolbar.** The popup saves the current page into a folder (or a new one), and lets you change the title first.
- **Folders and search.** Rename, delete or drag to reorder folders; deletes can be undone.
- **To-do.** A checklist; **Clear done** removes finished tasks.
- **Notes with tabs.** Each note is a document with its own tabs, like OneNote: **+** adds a tab, click the open tab (or double-click any tab, or press F2) to rename it, drag to reorder, × deletes it (with Undo). Each note reopens on the tab you were last on. Older notes open as one tab, "Page 1".
- **Edit titles.** Hover a link and click the pencil to rename it (Enter or click away saves, Esc cancels). In the popup, edit the title box (with the pencil) before saving; on a page you already saved, changing it and clicking **Update title** renames the saved link. Renames sync to your other browsers.
- **Frequently used.** Home shows the 8 links you open most from the bookmarks page (click, Ctrl+click or middle click), as shortcut tiles under Google search. Hover a tile and click × to drop it from the row. Counts stay in this browser; they aren't synced or backed up.
- **Chrome bookmarks.** The sidebar lists your browser's own bookmark folders under *Chrome bookmarks*, below your folders. They're read-only here and update live; edit them in Chrome's bookmark manager.
- **Updates.** The header shows your version next to "Developed by Lakshay". When a newer release is on GitHub, an **Update to vX** button appears next to Sync and opens the release page. Download the zip and unzip it over the extension's folder (or run `git pull`); the extension reloads by itself within a minute. It checks GitHub twice a day.
- **Import** on the bookmarks page accepts this extension's JSON export or a Bonjourr backup. It only adds what's missing (links, to-dos, notes); nothing you have is changed.

## Backups

- Every change is saved as `bookmarks.json` (links, folders, to-dos, notes, greeting name and clocks) in two places:
  - **This extension's folder**, once you pick it: **Sync → Backup folder → Choose folder**, then select the extension's folder. Browsers only let an extension write outside Downloads to a folder you picked, and they may ask again after a restart. The page then shows "Backup to the extension folder is paused"; click **Allow**. The file is git-ignored.
  - **Downloads/URL Bookmarker/**, always, as a fallback.
  **Export** saves the same file. Backups never contain your password or sign-in session.
- **Reinstalled?** On first start the extension reads both backups back in by itself, before any new backup overwrites them. Nothing is replaced; missing items are added. Sign in again to sync. After a reinstall, pick the backup folder once more. Reading Downloads needs "Allow access to file URLs", which is on by default for an unpacked extension.
- The backups are read only on a fresh install, never later. Chrome and Edge both write them, so reading them again would bring back links the other browser deleted.

## Sync with your account

Click **Sign in** on the bookmarks page, enter an email and a password (at least 6 characters) and click **Create account**. If Supabase asks you to confirm your email, click **Confirm your mail** in the email: it comes back to the extension and signs you in. Your links, folders, to-dos, notes, Home greeting name and world clocks upload to your account.

On another computer or browser, install the extension and sign in with the same email and password: everything comes down within a few seconds. Each browser syncs every minute and right after a change; deletes, renames and folder order sync too.

- **Sign out** keeps your links in that browser. If someone else then signs in there, they start from their own account; your links stay safe in yours.
- If the session ends (for example you changed your password), the panel says so; sign in again.
- **Forgot password?** under the password box emails you a reset link. It opens a page in the extension where you choose a new password; saving it signs you in. If you open the link in a different browser, the password still changes and you sign in by hand.

### Setting up the backend (once, for whoever hosts it)

Accounts live in a [Supabase](https://supabase.com) project. The project URL and its *publishable* key are in `shared.js` (`SB_URL`, `SB_KEY`). The publishable key is meant to be public: row-level security lets each signed-in user read and write only their own row. Run [`supabase.sql`](supabase.sql) once in the project's SQL Editor to create the `bookmarker_data` table and its policies. Never put the `service_role` or secret key in the extension.

So the confirmation and password-reset emails come back to the extension, add `chrome-extension://dahemekchifjfjfbccdkpagnfdgebdbl/**` under **Authentication → URL Configuration → Redirect URLs** (the `key` in manifest.json keeps this ID the same everywhere). Without it, Supabase sends people to the project's Site URL instead; their email is still confirmed and they can sign in by hand. The link only signs someone in on the browser that started that sign-up.

## Files

| File | What it does |
| --- | --- |
| `popup.html/js` | Save the current tab into a folder |
| `bookmarks.html/js` | Bookmarks page: folders, search, rename/delete, undo |
| `home.js` | Home tab: slideshow and clocks |
| `shared.js` | Import/merge, sync merge, site icons, export, Supabase sign-in |
| `auth.html/js` | Where the email links land: confirms sign-up or sets a new password, then signs you in |
| `background.js` | Import on install, auto-backup, keeps the bookmarks tab pinned |
| `icons/make_icons.py` | Regenerates the toolbar icons (needs Pillow) |
