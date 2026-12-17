# Formata — Brand & Design System Guide

## Product Identity
**Formata** — полностью автономный кроссплатформенный конвертер файлов для Windows и Android. Строгий тактильный «тёплый графит + полированная медь» вдохновлён физическими инструментами и издательской типографикой.

## 4-Level Surface Depth
- `--surface-base`: `#141413` — основной холст приложения
- `--surface-recessed`: `#0E0E0D` — углублённые зоны перетаскивания, поля поиска и кодовые/служебные контейнеры
- `--surface-elevated`: `#1C1B19` — приподнятые карточки и панели настроек (верхний блик `inset 0 1px 0 rgba(255, 248, 238, 0.06)`)
- `--surface-floating`: `#242320` — выпадающие списки форматов, модальные окна, всплывающие подсказки

## Ink Tokens
- `--ink-primary`: `#F3EFE6` — основной текст (теплое слоново-белое чернило)
- `--ink-secondary`: `#A8A298` — вторичные подписи и метаданные
- `--ink-muted`: `#6E6961` — неактивные подписи и разделители

## Brand & Semantic Accents
- **Primary Accent (Burnished Copper)**: `#E06D3B` (hover: `#EC7E4E`, active: `#C95B2B`)
- **Document Category Accent (Warm Ochre)**: `#D99B38`
- **Image Category Accent (Sage Teal)**: `#49A089`
- **Success**: `#52B788`
- **Error**: `#E05A4F`
- **Borders**: `--border-subtle: rgba(243, 239, 230, 0.08)`, `--border-strong: rgba(243, 239, 230, 0.16)`

## Paired Self-Hosted Typography
Никаких внешних CDN — все шрифты встраиваются локально через `@fontsource/*`:
- **Display**: `Unbounded` (500, 600, 700), tight tracking `-0.03em` для заголовков
- **Body**: `Golos Text` (400, 500, 600), line-height `1.55–1.65`
- **Monospace**: `JetBrains Mono` (400, 500), `font-variant-numeric: tabular-nums` для расширений, размеров и прогресса

## Elevation & Motion Rules
- Многослойные тёплые тени (`--shadow-elevated`, `--shadow-floating`, `--shadow-accent`), без плоского `shadow-md`.
- Никакого `transition: all` / `transition-all` — анимируются только GPU-свойства (`transform`, `opacity`, `border-color`, `background-color`, `box-shadow`, `color`) с кривой `cubic-bezier(0.22, 1, 0.36, 1)`.
- Обязательные `:hover`, `:focus-visible` (`2px solid #E06D3B`, `outline-offset: 2px`) и `:active` (`transform: scale(0.975)`) для всех интерактивных элементов.
