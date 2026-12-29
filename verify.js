// On the verify page, either:
// - Cloudflare Turnstile: waits until the check has passed, then submits. It never touches the check itself.
// - picture CAPTCHA (the older version of the page): solves it with the background pipeline,
//   writes the answer in the CAPTCHA field and submits.
(() => {

  var MIN_CONFIDENCE = 0.8;   // below this a character is a guess

  function fillCaptchaField(text) {
    const field = document.querySelector('#captcha');
    if (!field) return console.warn('[NLCA] CAPTCHA field not found.');
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function captchaMismatch() {
  const alert = document.querySelector('.sx-alert.sx-alert-error');
  return !!alert && alert.textContent.includes('characters did not match');
  }

    function submitVerify() {
    const button = document.querySelector('button.sx-submit');
    if (!button) return console.warn('[NLCA] Verify button not found.');
    if (button.disabled) return console.warn('[NLCA] Verify button is disabled.');
    const form = button.form;
    if (form && form.requestSubmit) form.requestSubmit(button);   // like a real click: validation + submit handlers
    else button.click();
  }

  // Exact pixels of the picture already shown (re-fetching my.php may give a new CAPTCHA),
  // as a lossless PNG data URL that can go through sendMessage.
  async function captchaDataUrl(img) {
    if (!img.complete || !img.naturalWidth) await img.decode();
    const bmp = await createImageBitmap(img, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const png = await canvas.convertToBlob({ type: 'image/png' });
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(png);
    });
  }

  // True if the last attempt was rejected. The "could not load" box is also an .sx-alert-error, but it
  // is always in the page (hidden) and says nothing about the last attempt.
  function turnstileRejected() {
    return document.referrer.startsWith(location.origin + '/verify.php')
      || !!document.querySelector('.sx-alert-error:not([data-turnstile-blocked])');
  }

  function submitWhenTurnstilePasses(form) {
    // Submitting again by itself could loop for as long as the site keeps rejecting it.
    if (turnstileRejected()) {
      console.info('[NLCA] Last check did not go through, leaving this one to you.');
      return;
    }
    const timer = setInterval(async () => {
      // Turnstile adds this hidden field itself and fills it in once the check has passed.
      if (!form.querySelector('[name="cf-turnstile-response"]')?.value) return;
      clearInterval(timer);

      const { autoCaptcha } = await chrome.storage.local.get({ autoCaptcha: true });
      if (!autoCaptcha) {
        console.info('[NLCA] Auto CAPTCHA is off; leaving the form for you to submit.');
        return;
      }
      submitVerify();
    }, 250);
  }

  const turnstileForm = document.querySelector('form[data-turnstile-form]');
  if (turnstileForm) return submitWhenTurnstilePasses(turnstileForm);

  const img = document.querySelector('img.sx-captcha-img');
  if (!img) return; // no CAPTCHA on this page
  console.log('[NLCA] CAPTCHA id:', new URL(img.src).searchParams.get('id'));

  (async () => {
    const r = await chrome.runtime.sendMessage({ type: 'solve-captcha', url: await captchaDataUrl(img) });
    if (!r || r.error) return console.warn('[NLCA] CAPTCHA solver failed:', r && r.error);

    console.log('[NLCA] CAPTCHA text:', r.text, 'confidences:', r.confidences.map((c) => c.toFixed(2)).join(' '));
    if (!r.complete) console.warn(`[NLCA] only ${r.text.length} of 6 characters found; answer is probably wrong.`);
    else if (r.confidences.some((c) => c < MIN_CONFIDENCE)) console.warn('[NLCA] low confidence on some characters.');

    fillCaptchaField(r.text);
    const { autoCaptcha } = await chrome.storage.local.get({ autoCaptcha: true });
    if (!autoCaptcha) {
      console.info('[NLCA] Auto CAPTCHA is off; leaving the form for you to submit.');
      return
    };
    if (!captchaMismatch()){
      submitVerify();
    }else{
      console.warn('[NLCA] CAPTCHA mismatch detected; not submitting the form to avoid lockout.')
    };
    

  })().catch((e) => console.warn('[NLCA] CAPTCHA solving error:', e));
})();