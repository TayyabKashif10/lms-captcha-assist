// Toggle for auto login only; verify.js does not read this setting.
(async () => {
  const autoLoginbox = document.querySelector('#auto-login');
  const { autoLogin } = await chrome.storage.local.get({ autoLogin: true });
  autoLoginbox.checked = autoLogin;
  autoLoginbox.disabled = false;
  autoLoginbox.addEventListener('change', () => chrome.storage.local.set({ autoLogin: autoLoginbox.checked }));

  const autoCaptchabox = document.querySelector('#auto-captcha');
  const { autoCaptcha } = await chrome.storage.local.get({ autoCaptcha: true });
  autoCaptchabox.checked = autoCaptcha;
  autoCaptchabox.disabled = false;
  autoCaptchabox.addEventListener('change', () => chrome.storage.local.set({ autoCaptcha: autoCaptchabox.checked }));
})();
