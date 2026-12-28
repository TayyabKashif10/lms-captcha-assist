
import * as ort from "./browser-pipeline/vendor/ort.wasm.bundle.min.mjs";
import { createCaptchaSolver, imageDataFromBlob } from "./browser-pipeline/captcha-pipeline.js";


ort.env.wasm.numThreads = 1;
let solverPromise;                       // load the model once, reuse it
const getSolver = () => solverPromise ??= createCaptchaSolver({
  ort, model: chrome.runtime.getURL("browser-pipeline/model/character.onnx"),
});

export async function solvePng(blob) {   // blob = the PNG file's bytes
  const solver = await getSolver();
  return solver.solve(await imageDataFromBlob(blob));   // { text, confidences, found, complete }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type !== "solve-captcha") return;
  (async () => {
    // msg.url can be a normal https URL or a data: URL; both give the PNG bytes
    const blob = await (await fetch(msg.url)).blob();
    const r = await solvePng(blob);
    sendResponse({ text: r.text, confidences: r.confidences, complete: r.complete });
  })().catch((e) => sendResponse({ error: String(e) }));
  return true;                           // keeps sendResponse open for the async reply
});

// Sends one browser-level Enter key press to the AMS login tab, then detaches immediately.
const LOGIN_URL = 'https://ams.nust.edu.pk/login.php';

async function pressEnter(tabId) {
  const target = { tabId };
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await chrome.debugger.attach(target, '1.3');
  try {
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message !== 'press-enter' || !sender.tab || !sender.url?.startsWith(LOGIN_URL)) return;
  pressEnter(sender.tab.id).then(
    () => sendResponse({ ok: true }),
    (e) => sendResponse({ error: e.message })
  );
  return true; // reply is async
});

