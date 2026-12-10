# Rongon's PDF Studio

A fast, lightweight PDF reader for Windows with **tabs** and **split view**,
so you can read and work with many PDFs at the same time.

## Download

Go to **[Releases → Latest build](../../releases/tag/latest)** and download one of these:

| File | What it is |
|---|---|
| **Rongons-PDF-Studio-Setup.exe** | Installer (recommended). Adds the app to the Start menu and to "Open with" for PDF files. |
| **Rongons-PDF-Studio-Portable.exe** | One file. No install needed, just run it. |

Windows may show "Windows protected your PC" because the app is not code-signed.
Click **More info → Run anyway**.

## Features

- **Tabs**: open many PDFs; drag tabs to reorder; middle-click to close; reopen closed tabs.
- **Split view**: read two PDFs side by side (or top and bottom). Drag a tab to the
  right side to split, drag the divider to resize, double-click the divider to reset.
- **Drag & drop**: drop PDF files from Explorer onto the left or right side.
- **Fast**: small native app (Tauri + Microsoft Edge WebView2), PDFs open straight from
  disk, and tabs only load when you look at them.
- **Remembers everything**: your open tabs, split layout and the page you were on in each PDF.
- **Full PDF tools** (Mozilla pdf.js): search, zoom, thumbnails, outline, rotate,
  text selection, highlight / draw / text annotations, print, save.
- **Custom printing** (Ctrl+P or the Print button):
  - All pages, current page, or chosen pages (for example `1-5, 8, 11-13`); odd or even pages only.
  - **Manual two-sided printing** for printers without duplex: prints the fronts, shows simple steps
    to put the paper back, then prints the backs (reverse order and blank-back options).
  - Paper size (A4, A5, Letter, Legal), orientation, **1, 2 or 4 pages per sheet**, margins,
    fit / actual size / fill, auto-rotate, quality (150/200/300 dpi), colour or black & white.
  - Your highlights, drawings and filled forms are printed too. Settings are remembered.
- **Recent files** list, dark mode (follows Windows), full screen.
- Double-clicking a PDF in Explorer opens it as a new tab in the running app.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl + O | Open PDF |
| Ctrl + W | Close tab |
| Ctrl + Shift + T | Reopen closed tab |
| Ctrl + Tab / Ctrl + Shift + Tab | Next / previous tab |
| Ctrl + 1 … 9 | Go to tab |
| Ctrl + \ | Split view on / off |
| Ctrl + Shift + M | Move tab to the other side |
| F6 | Switch between left and right side |
| Ctrl + F | Find |
| Ctrl + P | Print (custom options) |
| F11 | Full screen |
| F1 | Show shortcuts |

## Build it yourself

Needs Node.js 20+, Rust (stable) and Windows.

    npm install
    npx tauri icon app-icon.png
    npx tauri build

The app is in `src-tauri/target/release/`.

Every push to `main` is built automatically by GitHub Actions and published to the
"latest" release.

## Credits

PDF rendering by [Mozilla pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0),
included in `src/pdfjs`. App shell built with [Tauri](https://tauri.app).
