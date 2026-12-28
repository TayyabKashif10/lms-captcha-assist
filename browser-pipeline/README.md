# Captcha pipeline for the browser

Image → 6 letter boxes → character model → text, all in the browser (Chrome extension friendly).

```
captcha-pipeline.js          the whole pipeline (no dependencies)
model/character.onnx         character model (copy of runs/character-ocr/pplcnetv4-tiny/best.onnx)
vendor/ort.wasm.bundle.min.mjs, ort-wasm-simd-threaded.wasm, ort-wasm-simd-threaded.mjs
                             onnxruntime-web 1.31.1, WebAssembly build (MIT licence)
test/parity.mjs              checks the JS splitter against the training crops (Node)
```

## Use

```js
import * as ort from "./vendor/ort.wasm.bundle.min.mjs";
import { createCaptchaSolver, imageDataFromBlob } from "./captcha-pipeline.js";

ort.env.wasm.numThreads = 1;               // no SharedArrayBuffer / workers needed
const solver = await createCaptchaSolver({ ort, model: chrome.runtime.getURL("model/character.onnx") });

const blob = await (await fetch(captchaUrl)).blob();
const { text, confidences, found, complete } = await solver.solve(await imageDataFromBlob(blob));
```

- `solve()` takes anything shaped like `ImageData` (`{data: RGBA bytes, width, height}`). The image must be
  80 px high (the captchas are 240×80).
- `text` holds the letters that were found, left to right. `complete` is false when fewer than 6 letters
  were found; `confidences` gives the softmax probability per character.
- **Exact pixel colours matter.** The splitter identifies letters by their exact RGB value. Use
  `imageDataFromBlob()` (it turns off colour-space conversion and alpha premultiplication) or do the same
  yourself. Taking pixels from a screenshot or a scaled `<img>` will break it.
- `splitCaptcha(pixels, width, height, channels)` on its own returns the 6 boxes (`Uint8Array`,
  6×80×40, 255 = white) and the number found, if you want only the splitter.

## Chrome extension (Manifest V3)

- Bundle the files; extensions can't load code from a CDN.
- WebAssembly needs this in `manifest.json`:
  ```json
  "content_security_policy": { "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" }
  ```
- Run it in the background service worker (`"background": {"service_worker": "background.js", "type": "module"}`)
  or in an offscreen document. Keep `numThreads = 1`. Use `ort.wasm.bundle.min.mjs`, because it doesn't need the
  dynamic `import()` that service workers forbid.
- If a content script finds the captcha, send the image bytes or URL to the background with
  `chrome.runtime.sendMessage` and do the decoding there.

## Testing

```
npm install
node test/parity.mjs 3000          # images, [start]; needs ../dataset-200k and ../dataset-characters
```

It prints box parity against `dataset-characters` (made by `split_gpu.split_batch`) and the text
accuracy of the full pipeline in onnxruntime-web.
