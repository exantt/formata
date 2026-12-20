# Formata — Offline File Converter

**English** | [Русский](README.ru.md)

> 🌐 **Online version (PWA for Android, iPhone, Mac & Windows):** https://exantt.github.io/formata/
>
> 💾 **Windows installer (`.exe` / `.msi`):** https://github.com/exantt/formata/releases/latest

**Formata** is a local desktop and mobile file converter that works without internet access, servers, or external office suites. Built with **Tauri v2 (Rust + React/TypeScript/Vite)**, targeting **Windows** desktop today and ready for **Android** native builds.

## Features

- **100% offline**: bundled self-hosted fonts (`Unbounded`, `Golos Text`, `JetBrains Mono`), local PDF rendering (`pdfjs-dist` + `pdfmake` with Cyrillic support), and native Rust image codecs (`image` + `resvg`).
- **Interface language switcher (`RU | EN`)**: compact toggle in the top menu bar with instant updates and persisted preference in `localStorage`.
- **Three top-bar modes**:
  - **Simple** — drop a single file, choose the target format, click convert, and get the result immediately.
  - **Detailed** — batch conversion queue, per-file or global target format, output folder selection, JPG/WEBP quality, SVG/PDF scale, merging multiple images into a single multi-page PDF, and session history.
  - **GitHub** — paste a link to any supported file from a public repository (`github.com/.../blob/...`, `raw.githubusercontent.com/...`, `gist.githubusercontent.com/...`) to automatically fetch and embed repository screenshots and images during conversion.
- **Hybrid format selector**: pick a format from the grouped dropdown or type a name/alias in English or Russian (`pdf`, `word`, `docx`, `photo`, `webp`, `icon`, `пдф`, `ворд`, `жпег`, `иконка`, etc.).

## Supported Formats

| Category | Source formats | Target formats |
| --- | --- | --- |
| **Documents & Text** | `DOCX`, `PDF`, `MD`, `HTML`, `TXT`, `RTF` | `PDF`, `DOCX`, `MD`, `HTML`, `TXT`, `RTF` |
| **PDF → Images** | `PDF` | `PNG`, `JPG`, `WEBP` |
| **Images & Vector** | `JPG/JPEG`, `PNG`, `WEBP`, `BMP`, `ICO`, `SVG` | `PDF`, `PNG`, `JPG`, `WEBP`, `BMP`, `ICO` |

## Development & Build (Windows)

```powershell
# Install dependencies
npm install

# Development mode (web UI + Tauri window)
npm run tauri dev

# Tests (TypeScript + Rust)
npx vitest run
cargo test --manifest-path src-tauri/Cargo.toml

# Build Windows desktop app
npm run build
npx tauri build

# Bump patch version (+1 patch: 1.0.0 → 1.0.1) before the next release
npm run version:bump
```

## Browser PWA Version (Android, iPhone, Mac, Windows)

Formata also builds as a fully offline **Progressive Web App (PWA)** — all conversions (`DOCX`, `PDF`, `MD + LaTeX`, `HTML`, `TXT`, `RTF`, `JPG`, `PNG`, `WEBP`, `BMP`, `ICO`, `SVG → raster/PDF`) run directly in the device browser without uploading files to any server. After the first visit, the Service Worker caches the app for offline use.

```powershell
# Build browser PWA (output in dist/)
npm run build:web

# Local preview and Wi-Fi access from phone or Mac (port 4173)
npm run preview:web
```

- **iPhone / iPad (Safari):** open the URL in Safari → **Share** → **Add to Home Screen**.
- **Android (Chrome):** open the URL in Chrome → tap **Install** in the top bar or browser menu → **Add to Home screen**.
- **Mac / Windows:** open the URL in Safari (**File** → **Add to Dock**) or Chrome/Edge (**Install Formata**).
- The generated static `dist/` folder can be deployed to any static host (GitHub Pages, Cloudflare Pages, Netlify, local Nginx).

## Android Support (Native Tauri v2 Build)

The architecture is prepared for mobile Tauri v2 builds:
- Entry point `#[cfg_attr(mobile, tauri::mobile_entry_point)]` in `src-tauri/src/lib.rs` and `crate-type = ["staticlib", "cdylib", "rlib"]` in `src-tauri/Cargo.toml`.
- Pure Rust codecs with no external OS dependencies (`soffice`, `pandoc`, `ffmpeg`).
- Responsive UI verified at mobile viewport `390×844`.

Commands to initialize and build Android (requires Android SDK + NDK):

```powershell
rustup target add aarch64-linux-android armv7-linux-androideabi
npm run tauri android init
npm run tauri android dev
npm run tauri android build
```
