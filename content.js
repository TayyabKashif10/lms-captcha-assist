// Presses "Sign in" once Chrome has autofilled both fields. Never reads or stores the credentials.
(() => {
  const GIVE_UP_MS = 30 * 1000;

  const user = document.querySelector('#username');
  const pass = document.querySelector('#password');
  const button = document.querySelector('form.sx-form button[type="submit"]');
  if (!user || !pass || !button) return; // e.g. the "2. Verify" step

  // Arriving here from login.php itself means the last sign-in was rejected. Don't resubmit, or a
  // wrong saved password would loop until the account is locked.
  if (document.referrer.startsWith(location.origin + '/login.php')) {
    console.info('[AMS auto sign-in] Last sign-in did not go through, leaving this one to you.');
    return;
  }

  // :autofill also ensures we never submit while you are typing by hand.
  const autofilled = () => user.matches(':autofill') && pass.matches(':autofill');

  let visibleMs = 0;
  const timer = setInterval(async () => {
    if (document.hidden) return; // wait until the tab is in front
    visibleMs += 250;
    if (visibleMs > GIVE_UP_MS) return clearInterval(timer);
    if (!autofilled()) return;

    clearInterval(timer);

    // Switched on or off in the extension popup; on by default.
    const { autoLogin } = await chrome.storage.local.get({ autoLogin: true });
    if (!autoLogin) return;

    if (user.value && pass.value) {
      button.click();
      return;
    }

    // Chrome shows the credentials but withholds them until a real key press or click,
    // so ask the background worker to press Enter on the focused button.
    button.focus();
    const result = await chrome.runtime.sendMessage('press-enter').catch((e) => ({ error: e.message }));
    if (result?.error) console.warn('[AMS auto sign-in]', result.error);
  }, 250);
})();
