// Updates for the Android app installed from the GitHub download (the "sideload" build).
// The app looks for a newer version once a day and asks before updating: it reads android/version.json
// from the app's GitHub site, downloads the APK, checks its SHA-256 and hands it to Android's installer.
//
// The Google Play build of the app does NOT include this file: the "play" flavor in
// apk/android/app/build.gradle packs apk/android/app/src/play/web/updates.js (no update code at all)
// in its place, because Google Play delivers the updates there. In Chrome none of this runs: isAndroidApp is false.
import { call, cap } from "./native.js";
import { isAndroidApp, settings } from "./platform.js";
import { openSheet, busy, toast, h, esc, switchHTML } from "./ui.js";

// What main.js tells us about the app: its version, and whether a file is open / has unsaved changes.
let ctx = { version: "", hasOpenFile: () => false, isDirty: () => false };

const UPDATE_INFO = "https://surya-vallala.github.io/tesseract-pdf-tools/android/version.json";

export function newerThan(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/** Reads android/version.json from the app's GitHub site. */
export async function fetchUpdateInfo() {
  const r = await call("TesseractUpdate", "fetchText", { url: `${UPDATE_INFO}?t=${Date.now()}` });
  const info = JSON.parse(r.text);
  if (!info || !info.version || !info.url || !info.sha256) throw new Error("Bad update info");
  return info;
}

/** Downloads the new APK, checks it, and opens Android's installer. */
export async function installUpdate(info, onProgress) {
  const listener = cap.addListener("TesseractUpdate", "updateProgress", (p) => { if (p && onProgress) onProgress(p); });
  try {
    await call("TesseractUpdate", "installUpdate", { url: info.url, sha256: info.sha256 });
  } finally {
    listener.remove();
  }
}

const UPDATE_EVERY = 24 * 3600 * 1000;
const autoUpdates = () => settings.get("update-auto", true) !== false;

/** Looks for a newer version. auto: the daily look, which stays quiet unless there is one. */
async function checkForUpdates({ auto = false } = {}) {
  let info;
  const b = auto ? null : busy("Checking for updates…");
  try {
    info = await fetchUpdateInfo();
    settings.set("update-checked", Date.now());
  } catch (e) {
    console.warn(e);
    if (!auto) toast("Couldn't check for updates. Check your internet connection and try again.", { ms: 6000 });
    return;
  } finally {
    if (b) b.close();
  }
  if (!newerThan(info.version, ctx.version)) {
    if (!auto) toast(`You have the latest version (${ctx.version}).`);
    return;
  }
  // working on a file: a quiet note instead of a sheet over it
  if (auto && ctx.hasOpenFile()) {
    toast(`Version ${info.version} of the app is ready.`, { ms: 12000, action: { label: "Update", fn: () => offerUpdate(info) } });
    return;
  }
  offerUpdate(info);
}

/** Once a day, when the app opens or comes back on screen. */
function dailyUpdateCheck() {
  if (!isAndroidApp || !autoUpdates() || document.visibilityState !== "visible") return;
  const now = Date.now();
  if (now - settings.get("update-checked", 0) < UPDATE_EVERY) return;
  if (now - settings.get("update-tried", 0) < 3600 * 1000) return; // offline: try again in an hour
  settings.set("update-tried", now);
  checkForUpdates({ auto: true }).catch((e) => console.warn(e));
}

function offerUpdate(info) {
  const notes = Array.isArray(info.notes) ? info.notes.slice(0, 8) : [];
  const body = h(`<div>
    <p style="margin-top:0">Version ${esc(info.version)} is ready${info.size_mb ? ` (${esc(String(info.size_mb))} MB)` : ""}. You have ${ctx.version}.</p>
    ${notes.length ? `<ul class="save-notes">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
    <p class="muted" style="font-size:13px">Android will ask you to confirm the update. Your settings and My blocks stay.</p>
  </div>`);
  const foot = h(`<div class="foot-row">
    <button class="btn" type="button" data-later>Later</button>
    <button class="btn primary" type="button" data-now>Update now</button>
  </div>`);
  const sheet = openSheet({ title: "Update available", body, foot });
  foot.querySelector("[data-later]").addEventListener("click", () => sheet.close());
  foot.querySelector("[data-now]").addEventListener("click", async () => {
    if (ctx.isDirty()) {
      toast("Save or close your file first, then update.", { ms: 5000 });
      return;
    }
    sheet.close();
    const d = busy("Downloading the update…");
    try {
      await installUpdate(info, (p) => {
        if (p.total > 0) d.set(`Downloading the update… ${Math.min(99, Math.round((p.done / p.total) * 100))}%`);
      });
    } catch (e) {
      console.warn(e);
      const code = e && e.code;
      toast(code === "NO_PERMISSION" ? "To update, allow Tesseract PDF to install apps, then tap Update now again."
        : code === "BAD_FILE" ? "The download was damaged. Try again."
        : "The update couldn't be downloaded. Check your internet connection and try again.", { ms: 7000 });
    } finally {
      d.close();
    }
  });
}

/** The "Updates" card of the About sheet (empty outside the Android app). */
export function aboutUpdatesHTML(version) {
  if (!isAndroidApp) return "";
  return `<section class="about-card">
  <p class="lbl">Updates</p>
  <p>You have version ${version}. The app looks for a newer version once a day and asks before updating. None of your files are sent.</p>
  <button type="button" role="switch" class="switch-row about-switch" data-auto aria-checked="${autoUpdates()}"><span class="grow">Look for updates every day</span>${switchHTML(autoUpdates())}</button>
  <button class="btn" type="button" data-update>Check now</button>
</section>`;
}

/** Wires the About sheet's Check now button and daily-check switch. */
export function bindAboutUpdates(body, sheet) {
  const upd = body.querySelector("[data-update]");
  if (upd) upd.addEventListener("click", () => { sheet.close(); checkForUpdates(); });
  const auto = body.querySelector("[data-auto]");
  if (auto) auto.addEventListener("click", () => {
    const on = !autoUpdates();
    settings.set("update-auto", on);
    auto.setAttribute("aria-checked", on);
    auto.querySelector(".switch").classList.toggle("on", on);
  });
}

/** Starts the daily look for a newer version (Android app only). */
export function startUpdates(app) {
  ctx = app;
  if (!isAndroidApp) return;
  setTimeout(dailyUpdateCheck, 4000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") setTimeout(dailyUpdateCheck, 1500); });
}
