# PopcornClub Browser Companion (Chrome Extension)

A Manifest V3 Chrome extension that connects to a PopcornClub server and overlays **Collected**, **Watched**, and **Requested** badges on movies and TV shows across:

- **`https://best-movies.info/`** (home page carousels, sliders, movie/show grids, and detail pages)
- **IMDb** (`https://www.imdb.com/`)
- **TMDB** (`https://www.themoviedb.org/`)

## Features

- **Multi-Status Badges**: Displays all applicable statuses (`Collected`, `Watched`, `Requested`) on each matched item.
- **Direct Links to PopcornClub**: Clicking any badge opens the corresponding Movie (`/movies/:tmdbId`) or TV Show (`/shows/:tmdbId`) in your PopcornClub server.
- **Multi-Strategy Matching**:
  1. **TMDB ID & Media Type** (`movie` / `tv`)
  2. **IMDb ID** (`tt...` — with automatic background `/api/extension/resolve-imdb` lookup for uncached IMDb IDs)
  3. **TMDB Poster & Backdrop Filename** (matches poster-only carousel items using TMDB image paths)
  4. **Normalized Title + Release Year** (strips release/quality tags, handles `best-movies.info` carousels and cards)
- **Auto-Sync & Backward Compatibility**: Syncs periodically via `chrome.alarms` using `/api/extension/status` and falls back to `/api/media/movies`, `/api/media/shows`, and `/api/requests` if connected to an older PopcornClub server.

## Installation (Unpacked Developer Mode)

1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the `chrome-extension` folder inside this repository (`/Users/elliotsmith/Dev/totalnerd/PopcornClub/chrome-extension`).
4. Click the **PopcornClub Companion** icon in your Chrome toolbar, enter your PopcornClub Server URL (e.g. `http://localhost:8082` or your production domain) along with your username and password, and click **Connect & Sync Library**.
