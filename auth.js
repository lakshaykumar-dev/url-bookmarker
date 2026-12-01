// Links in Supabase's emails land here: auth.html?n=<nonce>#access_token=…&type=signup|recovery.
// Confirm sign-up: signs you in. Reset password: asks for a new one, saves it, signs you in.
// Signing in only happens on the browser that asked for the email (the nonce matches), so a
// link from someone else can't sign you into their account.
const $ = id => document.getElementById(id);
const say = t => { $('msg').textContent = t; $('msg').hidden = false; };
(async () => {
  const h = new URLSearchParams(location.hash.slice(1)), nonce = new URLSearchParams(location.search).get('n');
  history.replaceState(null, '', location.pathname); // keep the tokens out of the address bar and history
  if (h.get('error')) return say(`${h.get('error_description') || h.get('error')}. Open URL Bookmarker and try again.`);
  const token = h.get('access_token');
  const { authNonce } = await chrome.storage.local.get('authNonce');
  const ours = !!token && !!nonce && nonce === authNonce;

  if (h.get('type') === 'recovery' && token) {
    $('msg').hidden = true;
    $('reset').hidden = false;
    $('pw').focus();
    $('reset').onsubmit = async e => {
      e.preventDefault();
      $('err').textContent = '';
      if ($('pw').value !== $('pw2').value) return ($('err').textContent = "The two passwords don't match.");
      $('save').disabled = true;
      try {
        await sbFetch('/auth/v1/user', { method: 'PUT', token, body: { password: $('pw').value } });
        $('reset').hidden = true;
        // Another browser asked for this reset: the password is changed, but sign in there yourself.
        if (!ours) return say('Your password is changed. Open URL Bookmarker and sign in with the new password.');
        await signIn(h);
      } catch (e) {
        $('err').textContent = e.message;
        $('save').disabled = false;
      }
    };
    return;
  }
  if (!ours) return say('Your email is confirmed. Open URL Bookmarker and sign in with your email and password.');
  await signIn(h);
})().catch(e => say(`Couldn't sign you in (${e.message}). Open URL Bookmarker and sign in.`));

// Hand the session to the bookmarks page (it signs you in and says so), show it, close this tab.
async function signIn(h) {
  const token = h.get('access_token');
  const user = await sbFetch('/auth/v1/user', { token }); // also proves the token is real
  await chrome.storage.local.set({ confirmedSession: toAccount({ access_token: token, refresh_token: h.get('refresh_token'), expires_in: Number(h.get('expires_in')) || 3600, user }) });
  await chrome.storage.local.remove('authNonce');
  const page = await findPinnedPage();
  if (!page) return location.replace('bookmarks.html');
  await chrome.tabs.update(page.id, { active: true });
  await chrome.windows.update(page.windowId, { focused: true }).catch(() => {});
  chrome.tabs.remove((await chrome.tabs.getCurrent()).id);
}
