const { app, BrowserWindow, Menu, ipcMain, dialog, shell, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { createUpdater } = require('./updater');

let mainWindow;
let splashWindow;
let updater;

// The "version" file is the one place to change the app version (see scripts/sync-version.js)
const APP_VERSION = readVersion();

function readVersion() {
  try {
    const text = fs.readFileSync(path.join(__dirname, 'version'), 'utf8').trim();
    if (/^\d+\.\d+\.\d+$/.test(text)) return text;
  } catch (e) { /* fall through */ }
  return app.getVersion();
}

const HOME_URL = 'https://v2.epmsystem.online';
const APP_BG = '#0a0e17';          // matches the site's dark theme — no white flash
const SPLASH_MIN_MS = 1400;        // keep the splash up long enough to not "blink"
const SPLASH_MAX_MS = 20000;       // never hold the user on the splash longer than this
let lastFailedURL = null;

// Startup splash with gear animation, shown while the main window loads in the background
function createSplash() {
  splashWindow = new BrowserWindow({
    width: 580,
    height: 320,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    show: false,
    center: true,
    icon: getResourcePath('icon.ico'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  splashWindow.loadFile(path.join(__dirname, 'ui', 'splash.html'), { query: { v: APP_VERSION } });
  splashWindow.once('ready-to-show', () => splashWindow && splashWindow.show());
  splashWindow.on('closed', () => { splashWindow = null; });
}

function setSplashStatus(text) {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(text)})`).catch(() => {});
  }
}

// Resolve paths that work in both dev and packaged (asar) mode
function getResourcePath(...parts) {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, ...parts);
  }
  return path.join(__dirname, ...parts);
}

// Register custom protocol to serve local assets (images) to remote pages
protocol.registerSchemesAsPrivileged([
  { scheme: 'app-asset', privileges: { bypassCSP: true, supportFetchAPI: true } }
]);

function createWindow() {
  // Handle app-asset:// protocol to serve local files from extraResources
  protocol.handle('app-asset', (request) => {
    const urlPath = decodeURIComponent(new URL(request.url).pathname);
    const filePath = getResourcePath(urlPath);
    return net.fetch(pathToFileURL(filePath).toString());
  });
  const startedAt = Date.now();
  createSplash();

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 560,
    show: false,
    backgroundColor: APP_BG,
    title: 'Preventive Maintenance',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,  // Required for preload script to use require()
      preload: path.join(__dirname, 'preload.js')
    },
    icon: getResourcePath('icon.ico')
  });

  // Reveal the main window (and close the splash) once the first page is ready
  let revealed = false;
  function revealMain() {
    if (revealed || mainWindow.isDestroyed()) return;
    revealed = true;
    const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - startedAt));
    setTimeout(() => {
      if (mainWindow.isDestroyed()) return;
      mainWindow.show();
      mainWindow.focus();
      if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
    }, wait);
  }
  setTimeout(revealMain, SPLASH_MAX_MS);

  mainWindow.webContents.once('did-start-loading', () => setSplashStatus('Connecting to server…'));
  mainWindow.webContents.once('dom-ready', () => {
    setSplashStatus('Preparing workspace…');
    revealMain();
  });

  // Load your web app URL
  mainWindow.loadURL(HOME_URL);

  // ── Gear loading overlay: tell the current page when a navigation starts/stops ──
  const sendLoader = (channel, payload) => {
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  };
  mainWindow.webContents.on('did-start-navigation', (details, legacyURL, legacyInPlace, legacyMainFrame) => {
    const url = details.url || legacyURL;
    const isMainFrame = details.isMainFrame ?? legacyMainFrame;
    const sameDoc = details.isSameDocument ?? legacyInPlace;
    if (!isMainFrame || sameDoc) return;
    let host = '';
    try { host = new URL(url).hostname; } catch (e) {}
    sendLoader('loader:show', { host });
  });
  // Covers cancelled navigations and file downloads, where no new page arrives
  mainWindow.webContents.on('did-stop-loading', () => sendLoader('loader:hide'));

  // Handle network errors (only for main frame, not sub-resources)
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // -3 (ERR_ABORTED) = navigation was superseded or turned into a download; not a real failure
    if (!isMainFrame || errorCode === -3) return;
    lastFailedURL = validatedURL || HOME_URL;
    setSplashStatus('Server unreachable');
    mainWindow.loadFile(path.join(__dirname, 'ui', 'offline.html'), {
      query: { desc: String(errorDescription || ''), code: String(errorCode) }
    }).catch(() => {});
    revealMain();
  });

  // Open dev tools only in development
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }

  // Custom menu
  const menu = Menu.buildFromTemplate([
    {
      label: 'Navigation',
      submenu: [
        { label: 'Back', accelerator: 'Alt+Left', click: () => { if (mainWindow.webContents.canGoBack()) mainWindow.webContents.goBack(); } },
        { label: 'Forward', accelerator: 'Alt+Right', click: () => { if (mainWindow.webContents.canGoForward()) mainWindow.webContents.goForward(); } },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => mainWindow.reload() },
        { type: 'separator' },
        { label: 'Home', accelerator: 'CmdOrCtrl+H', click: () => mainWindow.loadURL(HOME_URL) },
        { type: 'separator' },
        { label: 'Print', accelerator: 'CmdOrCtrl+P', click: () => printCurrentPage(mainWindow) }
      ]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Full Screen', accelerator: 'F11', click: () => mainWindow.setFullScreen(!mainWindow.isFullScreen()) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => { mainWindow.webContents.zoomLevel += 0.5; } },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => { mainWindow.webContents.zoomLevel -= 0.5; } },
        { label: 'Reset Zoom', accelerator: 'CmdOrCtrl+0', click: () => { mainWindow.webContents.zoomLevel = 0; } }
      ]
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Check for Updates…', click: () => updater.open() },
        { label: 'About', click: () => dialog.showMessageBox(mainWindow, { icon: getResourcePath('icon.ico'), title: 'About', message: 'Preventive Maintenance Desktop', detail: `Version ${APP_VERSION}\nElectron ${process.versions.electron}` }) },
        { type: 'separator' },
        { label: 'How to use EPM', accelerator: 'CmdOrCtrl+G', click: () => mainWindow.loadURL('https://serverx.ratfish-regulus.ts.net/how-to-use-epm-system/') },
        { type: 'separator' }
      ]
    },
    {
      label: 'Electrical Accomplishments',
      submenu: [
        { label: 'Open Reports', accelerator: 'CmdOrCtrl+R', click: () => mainWindow.loadURL('https://serverx.ratfish-regulus.ts.net') },
        { type: 'separator' }

      ]
    },
    {
      label: 'BOM/BOQ System',
      submenu: [
        { label: 'Login', accelerator: 'CmdOrCtrl+B', click: () => mainWindow.loadURL('https://bom.ratfish-regulus.ts.net/') },
        { type: 'separator' }

      ]
    },
    {
      label: 'Quit',
      click: () => app.quit(),
      accelerator: 'CmdOrCtrl+Q'
    }
  ]);
  Menu.setApplicationMenu(menu);

  // Prevent new windows — open preview/print popups as child windows, navigate links in main window
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName, features }) => {
    // If it has window features (popup-style) or is about:blank, it's likely a preview/print popup — allow it
    if (features || url === 'about:blank' || url === '') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: mainWindow,
          icon: getResourcePath('icon.ico'),
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
            preload: path.join(__dirname, 'preload.js')
          }
        }
      };
    }

    // For regular links (_blank), open in the same main window
    mainWindow.loadURL(url);
    return { action: 'deny' };
  });

  // Handle navigations — intercept PDF URLs so they render in the app
  mainWindow.webContents.on('will-navigate', async (event, url) => {
    try {
      if (typeof url === 'string' && url.match(/\.pdf(\?|$)/i)) {
        event.preventDefault();
        sendLoader('loader:show', { host: 'Opening PDF' });
        const tempPath = path.join(app.getPath('temp'), `epm-pdf-${Date.now()}.pdf`);
        const res = await net.fetch(url);
        if (!res || !res.ok) {
          throw new Error(`Network response ${res && res.status}`);
        }
        const arrayBuffer = await res.arrayBuffer();
        fs.writeFileSync(tempPath, Buffer.from(arrayBuffer));
        // Create a small HTML wrapper that embeds the PDF in an iframe.
        // This prevents any site background images or styles from covering the PDF.
        const wrapperPath = path.join(app.getPath('temp'), `epm-pdf-${Date.now()}.html`);
        const pdfUrl = pathToFileURL(tempPath).toString();
        const wrapperHtml = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="X-UA-Compatible" content="IE=edge" /><meta name="viewport" content="width=device-width,initial-scale=1" /><style>html,body,iframe{height:100%;width:100%;margin:0;background:#fff}body{background:#fff!important}iframe{border:0}</style></head><body><iframe src="${pdfUrl}" allowfullscreen></iframe></body></html>`;
        fs.writeFileSync(wrapperPath, wrapperHtml, 'utf8');
        await mainWindow.loadURL(pathToFileURL(wrapperPath).toString());
        return;
      }
    } catch (err) {
      sendLoader('loader:hide');
      console.error('Failed to display PDF inline:', err);
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        message: 'Opening PDF externally',
        detail: `Could not display PDF inside the app: ${err && err.message ? err.message : err}`
      }).then(() => {
        shell.openExternal(url);
      });
    }
    // otherwise allow normal navigation
  });

  // Fix print preview: use Electron's built-in print dialog (works for main + child windows)
  ipcMain.on('print-page', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      printCurrentPage(win);
    }
  });

  // Handle back navigation IPC from preload
  ipcMain.on('nav-back', () => { if (mainWindow.webContents.canGoBack()) mainWindow.webContents.goBack(); });
  ipcMain.on('nav-quit', () => app.quit());
  ipcMain.on('nav-retry', () => mainWindow.loadURL(lastFailedURL || HOME_URL));

  // Domains where we want to remove any background images
  const NO_BG_HOSTNAMES = new Set([
    'serverx.ratfish-regulus.ts.net'
  ]);

  // When a page finishes loading, remove background images for matching hosts.
  mainWindow.webContents.on('did-finish-load', async () => {
    try {
      const currentURL = mainWindow.webContents.getURL();
      const hostname = new URL(currentURL).hostname;
      if (NO_BG_HOSTNAMES.has(hostname)) {
        // Strong CSS override to remove background images but preserve background colors
        await mainWindow.webContents.insertCSS(`
          html, body, * {
            background-image: none !important;
          }
        `);

        // Also clear inline styles that may set background images
        await mainWindow.webContents.executeJavaScript(`
          try {
            Array.from(document.querySelectorAll('*')).forEach(el => {
              if (el && el.style) {
                el.style.backgroundImage = 'none';
              }
            });
            if (document.documentElement) document.documentElement.style.backgroundImage = 'none';
            if (document.body) document.body.style.backgroundImage = 'none';
          } catch (e) {}
        `, true);
      }
    } catch (e) {
      // ignore malformed URLs or other errors
    }
  });

  // Handle in-page navigation (single-page apps) as well
  mainWindow.webContents.on('did-navigate-in-page', (event, url) => {
    try {
      const hostname = new URL(url).hostname;
      if (NO_BG_HOSTNAMES.has(hostname)) {
        mainWindow.webContents.insertCSS(`
          html, body, * {
            background-image: none !important;
          }
        `).catch(() => {});
        mainWindow.webContents.executeJavaScript(`
          try {
            Array.from(document.querySelectorAll('*')).forEach(el => {
              if (el && el.style) {
                el.style.backgroundImage = 'none';
              }
            });
            if (document.documentElement) document.documentElement.style.backgroundImage = 'none';
            if (document.body) document.body.style.backgroundImage = 'none';
          } catch (e) {}
        `, true).catch(() => {});
      }
    } catch (e) {}
  });
}

// Print current page as A4 PDF capturing all content, then open for printing
async function printCurrentPage(win) {
  try {
    // Inject CSS to expand all content before printing
    await win.webContents.insertCSS(`
      @media print {
        * { overflow: visible !important; max-height: none !important; }
        html, body { height: auto !important; overflow: visible !important; }
      }
    `);

    const pdfData = await win.webContents.printToPDF({
      paperWidth: 8.27,       // A4 width in inches (210mm)
      paperHeight: 11.69,     // A4 height in inches (297mm)
      marginsType: 0,         // Default margins
      printBackground: true,  // Include background colors/images
      printSelectionOnly: false,
      landscape: false,
      generateTaggedPDF: false,
      preferCSSPageSize: true  // Respect @page CSS if present
    });

    // Save to temp file and open with default PDF viewer for printing
    const tempPath = path.join(app.getPath('temp'), `pm-print-${Date.now()}.pdf`);
    fs.writeFileSync(tempPath, pdfData);
    shell.openPath(tempPath);
  } catch (err) {
    dialog.showErrorBox('Print Error', `Failed to generate PDF: ${err.message}`);
  }
}

// App lifecycle
app.whenReady().then(() => {
  updater = createUpdater({ getWindow: () => mainWindow, currentVersion: APP_VERSION });
  createWindow();
  updater.start();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
