// The "Confirm your mail" link in the sign-up email lands here (Supabase redirects to
// auth.html?n=<nonce>#access_token=…). It only signs you in if this browser started that
// sign-up (the nonce matches), so a link from anyone else can't sign you into their account.
(async () => {
  const msg = t => (document.getElementById('msg').textContent = t);
  const h = new URLSearchParams(location.hash.slice(1)), nonce = new URLSearchParams(location.search).get('n');
  history.replaceState(null, '', location.pathname); // keep the tokens out of the address bar and history
  if (h.get('error')) return msg(`${h.get('error_description') || h.get('error')}. Open URL Bookmarker and sign in, or create the account again.`);
  const { signupNonce } = await chrome.storage.local.get('signupNonce');
  if (!h.get('access_token') || !nonce || nonce !== signupNonce) return msg('Your email is confirmed. Open URL Bookmarker and sign in with your email and password.');
  const user = await sbFetch('/auth/v1/user', { token: h.get('access_token') }); // also proves the token is real
  await chrome.storage.local.set({ confirmedSession: toAccount({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: Number(h.get('expires_in')) || 3600, user }) });
  await chrome.storage.local.remove('signupNonce');
  // The bookmarks page signs you in and says so. Show it, and close this tab.
  const page = await findPinnedPage();
  if (!page) return location.replace('bookmarks.html');
  await chrome.tabs.update(page.id, { active: true });
  await chrome.windows.update(page.windowId, { focused: true }).catch(() => {});
  chrome.tabs.remove((await chrome.tabs.getCurrent()).id);
})().catch(e => (document.getElementById('msg').textContent = `Couldn't sign you in (${e.message}). Open URL Bookmarker and sign in.`));
