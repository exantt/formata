# Formata — Автономный конвертер файлов

[English](README.md) | **Русский**

> 🌐 **Онлайн-версия (PWA для Android, iPhone, Mac и Windows):** https://exantt.github.io/formata/
>
> 💾 **Установщик для Windows (`.exe` / `.msi`):** https://github.com/exantt/formata/releases/latest

**Formata** — локальный десктопный и мобильный конвертер файлов без интернета, серверов и сторонних офисных пакетов. Построен на **Tauri v2 (Rust + React/TypeScript/Vite)** с расчётом на работу под **Windows** сейчас и лёгкую сборку под **Android** в дальнейшем.

## Возможности

- **100% оффлайн**: встроенные шрифты (`Unbounded`, `Golos Text`, `JetBrains Mono`), локальный PDF-рендерер (`pdfjs-dist` + `pdfmake` с кириллицей) и нативные Rust-кодеки изображений (`image` + `resvg`).
- **Переключение языка `RU | EN`**: компактный переключатель в верхнем меню с мгновенным обновлением интерфейса и сохранением выбора в `localStorage`.
- **Три режима сверху в окне**:
  - **Простой** — перетащили один файл, выбрали формат, нажали кнопку и сразу получили результат.
  - **Подробный** — пакетная очередь файлов, индивидуальный или общий формат для всей очереди, выбор папки сохранения, качество JPG/WEBP, масштаб SVG/PDF, объединение нескольких фото в один многостраничный PDF и история сессии.
  - **GitHub** — вставка ссылки на любой поддерживаемый файл из публичного репозитория (`github.com/.../blob/...`, `raw.githubusercontent.com/...`, `gist.githubusercontent.com/...`) с автоматическим подтягиванием и встраиванием скриншотов и картинок из репозитория при конвертации.
- **Гибридный выбор формата**: можно выбрать формат из сгруппированного выпадающего списка или сразу ввести название/алиас в поиске на русском или английском (`pdf`, `пдф`, `ворд`, `docx`, `жпег`, `webp`, `маркдаун`, `иконка` и т.д.).

## Поддерживаемые форматы

| Категория | Исходные форматы | Целевые форматы |
| --- | --- | --- |
| **Документы и текст** | `DOCX`, `PDF`, `MD`, `HTML`, `TXT`, `RTF` | `PDF`, `DOCX`, `MD`, `HTML`, `TXT`, `RTF` |
| **PDF → Изображения** | `PDF` | `PNG`, `JPG`, `WEBP` |
| **Изображения и вектор** | `JPG/JPEG`, `PNG`, `WEBP`, `BMP`, `ICO`, `SVG` | `PDF`, `PNG`, `JPG`, `WEBP`, `BMP`, `ICO` |

## Запуск и сборка (Windows)

```powershell
# Установка зависимостей
npm install

# Режим разработки (веб-интерфейс + окно Tauri)
npm run tauri dev

# Тесты (TypeScript + Rust)
npx vitest run
cargo test --manifest-path src-tauri/Cargo.toml

# Сборка приложения под Windows
npm run build
npx tauri build

# Повысить версию (+1 patch: 1.0.0 → 1.0.1) перед следующим релизом
npm run version:bump
```

## Браузерная PWA-версия (Android, iPhone, Mac, Windows)

Formata также собирается как полностью автономное **Progressive Web App (PWA)** — все конвертации (`DOCX`, `PDF`, `MD + LaTeX`, `HTML`, `TXT`, `RTF`, `JPG`, `PNG`, `WEBP`, `BMP`, `ICO`, `SVG → растр/PDF`) выполняются прямо в браузере устройства без отправки файлов на сервер. После первого открытия Service Worker кэширует приложение для работы без интернета.

```powershell
# Сборка браузерной PWA-версии (результат в папке dist/)
npm run build:web

# Локальный просмотр и доступ по Wi-Fi с телефона или Mac (порт 4173)
npm run preview:web
```

- **iPhone / iPad (Safari):** откройте URL в Safari → «Поделиться» → «На экран „Домой“».
- **Android (Chrome):** откройте URL в Chrome → нажмите кнопку «Установить» в шапке или меню браузера → «Добавить на гл. экран».
- **Mac / Windows:** откройте URL в Safari («Файл» → «Добавить в Dock») или Chrome/Edge («Установить приложение Formata»).
- Готовую статическую папку `dist/` можно выложить на любой статический хостинг (GitHub Pages, Cloudflare Pages, Netlify, локальный Nginx).

## Потенциал для Android (нативная сборка Tauri v2)

Архитектура подготовлена для мобильной сборки Tauri v2:
- Точка входа `#[cfg_attr(mobile, tauri::mobile_entry_point)]` в `src-tauri/src/lib.rs` и `crate-type = ["staticlib", "cdylib", "rlib"]` в `src-tauri/Cargo.toml`.
- Полностью чистые Rust-кодеки без зависимостей от внешних ОС-утилит (`soffice`, `pandoc`, `ffmpeg`).
- Адаптивный интерфейс, проверенный на мобильном разрешении `390×844`.

Команды для инициализации и сборки Android (при установленном Android SDK + NDK):

```powershell
rustup target add aarch64-linux-android armv7-linux-androideabi
npm run tauri android init
npm run tauri android dev
npm run tauri android build
```
