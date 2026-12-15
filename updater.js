/*
 * updater.js — in-app updates from GitHub Releases (main process).
 *
 *   idle ──check──► checking ──► current            (nothing newer)
 *                       │
 *                       └──────► available ──download──► downloading ──► verifying ──► ready
 *                                    ▲                        │                          │
 *                                    └────────cancel──────────┘                    install (asks first)
 *                                                                                        ▼
 *   any step can end in "error", which the user can retry                installer runs, app quits
 *
 * To publish an update: change the "version" file, run `npm run build`, and attach
 * the generated "... Setup x.y.z.exe" to a published GitHub release. Drafts and
 * pre-releases are ignored.
 *
 * The UI lives in ui/update-button.js. It only ever sends verbs ("check", "download"…);
 * URLs and file paths never come from the renderer, because the app displays remote pages.
 */
'use strict';

const { app, dialog, ipcMain, net, shell } = require('electron');
const { spawn } = require('child_process');
const { createHash } = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const fs = require('fs');
const path = require('path');

const REPO = 'Lexyl1225/preventive-maintenance-desktop';
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=30`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const DOWNLOAD_PREFIX = `${RELEASES_PAGE}/download/`;

const FIRST_CHECK_MS = 8 * 1000;             // let the first page load before using the network
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 20 * 1000;
const STALL_TIMEOUT_MS = 60 * 1000;          // give up if no data arrives for this long
const DAY_MS = 24 * 60 * 60 * 1000;

// ── Release selection ──────────────────────────────────────────────────────

// Finds x.y.z anywhere in the text: "pm-v2.0.0", "PM-V1.0.4EPM", "…Setup.2.0.0.exe"
function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? m.slice(1, 4).map(Number) : null;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

// Release notes are shown as plain text
function plainNotes(body) {
  return String(body || '')
    .replace(/\r/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^.*\*\*Full Changelog\*\*.*$/gim, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#+[ \t]*/gm, '')
    .replace(/^[ \t]*[*-][ \t]+/gm, '• ')
    .replace(/\*\*|`/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 3000);
}

// Newest published release that has a usable Windows installer, or null
function pickLatest(releases) {
  let best = null;
  for (const rel of Array.isArray(releases) ? releases : []) {
    if (!rel || rel.draft || rel.prerelease) continue;
    for (const asset of rel.assets || []) {
      if (!/setup.*\.exe$/i.test(asset.name) || asset.state !== 'uploaded') continue;
      if (!String(asset.browser_download_url).startsWith(DOWNLOAD_PREFIX)) continue;
      // The file name carries the version the installer was really built with. Trusting a
      // mistyped tag instead could offer the same update over and over.
      const version = parseVersion(asset.name) || parseVersion(rel.tag_name);
      if (!version || (best && compareVersions(version, best.parts) <= 0)) continue;
      const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
      best = {
        parts: version,
        version: version.join('.'),
        url: asset.browser_download_url,
        size: asset.size,
        sha256: digest ? digest[1].toLowerCase() : null,
        date: rel.published_at,
        notes: plainNotes(rel.body)
      };
    }
  }
  return best;
}

// ── Helpers ────────────────────────────────────────────────────────────────

// An error whose message is written for the user
class UpdateError extends Error {}

function friendlyError(err) {
  if (err instanceof UpdateError) return err.message;
  if (err && err.code === 'ENOSPC') return 'There is not enough disk space to download the update.';
  if (err && /^(EACCES|EPERM|EBUSY)$/.test(err.code)) return 'Windows blocked access to the update file. Please try again.';
  return 'Could not reach GitHub. Check your internet connection and try again.';
}

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function isVerified(file, release) {
  try {
    const { size } = await fs.promises.stat(file);
    return size === release.size && (await sha256File(file)) === release.sha256;
  } catch (e) {
    return false;
  }
}

// --updated skips the wizard questions; the scope flag keeps the existing per-user/all-users
// choice. If the app sits in a custom folder we can't tell, so the installer asks.
function installerArgs(exePath = process.execPath, env = process.env) {
  const inside = (dir) => dir && exePath.toLowerCase().startsWith(dir.toLowerCase() + path.sep);
  const args = ['--updated'];
  if (inside(env.LOCALAPPDATA)) args.push('/currentuser');
  else if (inside(env.ProgramFiles) || inside(env['ProgramFiles(x86)'])) args.push('/allusers');
  return args;
}

// ── Updater ────────────────────────────────────────────────────────────────

function createUpdater({ getWindow, currentVersion }) {
  const dir = path.join(app.getPath('userData'), 'updates');
  let state = { status: 'idle' };
  let release = null;      // the release being offered
  let aborter = null;      // aborts the running download
  let installing = false;

  const installerPath = () => path.join(dir, `Setup-${release.version}.exe`);
  const liveWindow = () => {
    const win = getWindow();
    return win && !win.isDestroyed() ? win : null;
  };

  function snapshot() {
    return {
      ...state,
      current: currentVersion,
      latest: release && {
        version: release.version, size: release.size, date: release.date, notes: release.notes
      }
    };
  }

  function setState(status, extra = {}) {
    state = { status, ...extra };
    const win = liveWindow();
    if (!win) return;
    win.webContents.send('update:state', snapshot());
    const busy = status === 'downloading' && state.total;
    win.setProgressBar(busy ? state.received / state.total : -1);
  }

  // Remove installers we no longer need, and leftovers of interrupted downloads
  async function cleanUp(keep) {
    const names = await fs.promises.readdir(dir).catch(() => []);
    for (const name of names) {
      const file = path.join(dir, name);
      if (file === keep) continue;
      try {
        // A fresh .part may belong to another running copy of the app
        if (name.endsWith('.part') && Date.now() - (await fs.promises.stat(file)).mtimeMs < DAY_MS) continue;
        await fs.promises.unlink(file);
      } catch (e) { /* in use — try again next time */ }
    }
  }

  async function check({ silent = false } = {}) {
    if (['checking', 'downloading', 'verifying', 'ready'].includes(state.status) || installing) return;
    const before = state;
    setState('checking');
    try {
      const res = await net.fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-cache',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
      });
      if (res.status === 403 || res.status === 429) {
        throw new UpdateError('GitHub is limiting requests from this network. Please try again in an hour.');
      }
      if (!res.ok) throw new UpdateError(`GitHub answered with an error (${res.status}). Please try again later.`);

      const latest = pickLatest(await res.json());
      const isNewer = latest && compareVersions(latest.parts, parseVersion(currentVersion)) > 0;
      release = isNewer ? latest : null;
      setState(isNewer ? 'available' : 'current');
      cleanUp(isNewer ? installerPath() : null);
    } catch (err) {
      console.error('Update check failed:', err);
      // A background check must not bother the user, nor hide an update already found
      if (silent) setState(before.status, before);
      else setState('error', { message: friendlyError(err), retry: 'check' });
    }
  }

  async function download() {
    const canStart = state.status === 'available' || (state.status === 'error' && state.retry === 'download');
    if (!canStart || !release) return;
    if (!release.sha256) {
      setState('error', { message: 'This release has no checksum, so it cannot be verified. Please download it from GitHub.', retry: 'check' });
      return;
    }

    const target = installerPath();
    const part = `${target}.${process.pid}.part`;
    const total = release.size;
    aborter = new AbortController();
    const { signal } = aborter;
    let stallTimer;
    const resetStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => aborter && aborter.abort(new UpdateError('The download stopped responding. Please try again.')), STALL_TIMEOUT_MS);
    };

    setState('downloading', { received: 0, total });
    try {
      await fs.promises.mkdir(dir, { recursive: true });

      // Downloaded earlier but not installed yet? Use that copy.
      if (!(await isVerified(target, release))) {
        signal.throwIfAborted();
        resetStall();
        const res = await net.fetch(release.url, { signal, cache: 'no-store' });
        if (!res.ok || !res.body) throw new UpdateError(`The download failed (${res.status}). Please try again later.`);

        const hash = createHash('sha256');
        let received = 0;
        let lastSent = 0;
        const meter = new Transform({
          transform(chunk, _enc, done) {
            resetStall();
            received += chunk.length;
            if (received > total) return done(new UpdateError('The downloaded file does not match the release. Please try again.'));
            hash.update(chunk);
            if (Date.now() - lastSent > 200) {
              lastSent = Date.now();
              setState('downloading', { received, total });
            }
            done(null, chunk);
          }
        });
        await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(part), { signal });
        clearTimeout(stallTimer);

        setState('verifying');
        if (received !== total || hash.digest('hex') !== release.sha256) {
          throw new UpdateError('The downloaded file is damaged or incomplete. Please try again.');
        }
        await fs.promises.rename(part, target);
      }
      setState('ready');
    } catch (err) {
      await fs.promises.unlink(part).catch(() => {});
      const reason = signal.aborted ? signal.reason : err;
      if (reason === 'cancelled') {
        setState('available');
      } else {
        console.error('Update download failed:', err);
        setState('error', { message: friendlyError(reason), retry: 'download' });
      }
    } finally {
      clearTimeout(stallTimer);
      aborter = null;
    }
  }

  function cancel() {
    if (state.status === 'downloading' && aborter) aborter.abort('cancelled');
  }

  async function install() {
    const win = liveWindow();
    if (state.status !== 'ready' || installing || !win) return;
    installing = true;
    try {
      if (!app.isPackaged) {
        await dialog.showMessageBox(win, {
          type: 'info',
          message: 'Updates can only be installed from the installed app',
          detail: `You are running a development copy. The verified installer is here:\n${installerPath()}`
        });
        return;
      }

      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['Restart and update', 'Later'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        title: 'Install update',
        message: `Install version ${release.version} now?`,
        detail: 'The app will close while the update is installed. Save any record you are working on first — unsaved entries will be lost.'
      });
      if (response !== 0) return;

      // The file has been on disk since the download, so check it again before running it
      if (!(await isVerified(installerPath(), release))) {
        setState('error', { message: 'The update file was changed or removed. Please download it again.', retry: 'download' });
        return;
      }

      await new Promise((resolve, reject) => {
        const child = spawn(installerPath(), installerArgs(), { detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });

      // A page's "leave this page?" handler would silently cancel the quit; the user already agreed
      win.webContents.on('will-prevent-unload', (event) => event.preventDefault());
      app.quit();
    } catch (err) {
      console.error('Could not start the installer:', err);
      setState('error', { message: 'Windows did not allow the installer to start. Please try again, or download it from GitHub.', retry: 'download' });
    } finally {
      installing = false;
    }
  }

  // ── IPC: only the main window's top-level page may talk to the updater ──
  const actions = { check: () => check(), download, cancel, install, page: () => shell.openExternal(RELEASES_PAGE) };
  const trusted = (event) => {
    const win = liveWindow();
    return !!win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
  };
  ipcMain.handle('update:get', (event) => (trusted(event) ? snapshot() : null));
  ipcMain.on('update:do', (event, name) => {
    if (trusted(event) && Object.hasOwn(actions, name)) actions[name]();
  });

  return {
    // Checks quietly in the background; the header button lights up if something is found
    start() {
      setTimeout(() => check({ silent: true }), FIRST_CHECK_MS);
      setInterval(() => check({ silent: true }), CHECK_EVERY_MS);
    },
    // Help ▸ Check for Updates…
    open() {
      const win = liveWindow();
      if (win) win.webContents.send('update:open');
    }
  };
}

module.exports = { createUpdater, parseVersion, compareVersions, pickLatest, plainNotes, installerArgs };
