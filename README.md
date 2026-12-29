# NLCA: Nust LMS Captcha Assist

A Chrome extension that signs you in to [ams.nust.edu.pk](https://ams.nust.edu.pk/login.php). It presses **Sign in** once Chrome has filled in your saved username and password, then submits the verify page as soon as its Cloudflare Turnstile check has passed. If the page shows the older picture CAPTCHA instead, it reads it, fills in the answer and submits that.

Everything runs locally in your browser. The extension never stores your credentials or sends them anywhere.

> This is an unofficial tool, not affiliated with NUST. It can answer the picture CAPTCHA automatically, which the site's rules may not allow. Check them first, and use it only with your own account.

## Install

Requires Chrome 110 or later. There is no build step.

1. Download or clone this folder.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select this folder (the one containing `manifest.json`).
4. Save your AMS username and password in Chrome's password manager, if you haven't already.

Then open the [login page](https://ams.nust.edu.pk/login.php) and keep the tab in front.

## Settings

Click the extension icon to change these. Both are on by default, and changes apply the next time a page loads.

| Setting | On | Off |
| --- | --- | --- |
| **Auto login** | Submits the login form once Chrome has autofilled it | Leaves the login form to you |
| **Auto CAPTCHA** | Submits the verify page once Turnstile has passed, or once the picture CAPTCHA is filled in | Leaves submitting to you (a picture CAPTCHA is still filled in) |

## When it stops and leaves it to you

To avoid repeated failed attempts that could lock your account, the extension does not submit when:

- **The last sign-in was rejected.** It won't resubmit the same saved password. Correct it in Chrome's password manager, then open the login page afresh.
- **The last Turnstile check was rejected.** Press **Continue** yourself once it passes again.
- **The last CAPTCHA answer was wrong.** It fills in an answer for the new CAPTCHA, but you check it and submit.

It also won't submit login details you typed by hand, and it stops waiting for autofill after the tab has been visible for 30 seconds.

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `debugger` | Chrome can display saved credentials but withhold them from the page until a real key press or click. In that case the extension attaches to the login tab, sends one Enter key press and detaches. Chrome may briefly show a "started debugging this browser" banner. |
| `storage` | Remembers the two settings above. |

Its content scripts run only on `ams.nust.edu.pk/login.php` and `ams.nust.edu.pk/verify.php`.

## Troubleshooting

Messages from the extension appear in the page's DevTools console (F12), prefixed with `[NLCA]`.

| Problem | Things to check |
| --- | --- |
| Nothing happens on the login page | Chrome must fill in **both** fields, the tab must be in front, and **Auto login** must be on. |
| "Last sign-in did not go through" | See [When it stops and leaves it to you](#when-it-stops-and-leaves-it-to-you). |
| Sign-in fails with a debugger error | Close DevTools or any other tool debugging that tab, then reload. |
| The verify page is not submitted | If Turnstile asks you to tick a box, tick it: the extension only waits for the check to pass. **Auto CAPTCHA** must be on. |
| The CAPTCHA answer is wrong | The console shows the answer and a confidence for each character. With **Auto CAPTCHA** on, low-confidence and incomplete answers are still submitted. Turn it off to check them first. |

## How it works

| File | Role |
| --- | --- |
| `manifest.json` | Extension manifest (Manifest V3) |
| `content.js` | Login page: waits for autofill, then submits |
| `verify.js` | Verify page: waits for Turnstile to pass, or solves the picture CAPTCHA, then submits |
| `background.js` | Service worker: runs the CAPTCHA solver and sends the Enter key press |
| `popup.html`, `popup.js` | Settings popup |
| `browser-pipeline/` | CAPTCHA solver, with its model and ONNX Runtime Web bundled |

The solver splits the CAPTCHA image into six characters and recognises each one with a small ONNX model running in WebAssembly. See the [pipeline README](browser-pipeline/README.md) for details.

## Development

Edit the files directly, then click the reload icon on the extension's card in `chrome://extensions` and refresh the AMS page.

The extension depends on the AMS page markup. If the site changes, update the selectors in `content.js` (`#username`, `#password`, `form.sx-form`) and `verify.js` (`form[data-turnstile-form]`, `[name="cf-turnstile-response"]`, `#captcha`, `img.sx-captcha-img`, `button.sx-submit`, `.sx-alert-error`).
