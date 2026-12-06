# MusicRank

Listen through an artist's discography wherever you like, and rate every song S to F as it plays. MusicRank turns those song ratings into album ratings and rankings for you. It is a static site with no build step, no dependencies and no API keys.

## How it works

1. **Find an artist.** Start typing in the search box and suggestions appear as you type (use the arrow keys and Enter, or click one). Press Search to see every matching artist.
2. **Rate songs.** Open an album and tap S, A, B, C, D or F on each song. Every album links out to Spotify, Apple Music and YouTube Music so you can listen wherever you already do, and a 30-second preview is built in when one is available. On a phone, a bottom sheet lets you step through the tracklist with Prev and Next.
3. **Let the album ratings build themselves.** An album's rating is the average of your song ratings. If you disagree, pick a different grade for the album to override it, and tap your pick again to go back to the average.

Ratings only go on songs, so there are no tier boards to drag things around in. Everything else is derived.

## The four tabs

Each artist page has a summary (how many albums are fully rated and what to rate next) and four tabs:

- **Discography**: every release with artwork, newest first, split into Albums, EPs, Singles and Live & other.
- **Album ranking**: your albums ordered by their final rating, with a **Copy ranking as text** button.
- **Song ranking**: your rated songs grouped by grade, with a **Copy as tier list** button.
- **Over time**: a career-arc chart of each album's rating in release order, plus how your ranking has moved from day to day.

## Options

Two toggles on each artist page change what counts:

- **Include EPs & singles** adds EPs and singles to the review flow and the rankings. By default only studio albums count.
- **Prefer deluxe editions** uses the deluxe edition of an album (the one with the most tracks) instead of the standard one. Standard, deluxe, clean and explicit versions of the same album are grouped together either way.

## Data and storage

- Catalog data, artwork and previews come from the public [iTunes Search API](https://performance-partners.apple.com/search-api), called with JSONP, so no key is needed.
- Your ratings and settings are saved in your browser's `localStorage`. Catalog responses are cached there too, so artists you've opened load quickly. Nothing is sent to a server, and clearing your site data clears your ratings.

## Running locally

The app is plain `index.html`, `app.js` and `style.css`. Serve the folder with any static server, for example:

```sh
python3 -m http.server
```

Then open http://localhost:8000.

## Hosting on GitHub Pages

In the repo, go to **Settings → Pages → Build and deployment → Deploy from a branch**, then choose `main` and `/ (root)`. The site will be at `https://<user>.github.io/musicrank/`. The empty `.nojekyll` file tells Pages to serve the files as they are.

## Tests

```sh
node --test
```

Needs Node 18+ and no install step. `test/load-app.js` runs `app.js` in a sandbox with stub browser globals.

## Accounts and sync (optional)
Sign in with email or Google to keep ratings in sync across devices. Local-first: the app still works offline and signed out. Setup steps and the free-plan security notes are in [SUPABASE_SETUP.md](SUPABASE_SETUP.md); the database schema is `supabase/schema.sql`.

### Notes, hiding, people
- **Notes**: a private note on any album (album page). They are backed up, merged and synced with your ratings, and only published if you tick it.
- **Hide album**: from the gallery focus view or an album page. A hidden album leaves the gallery, rankings, stats, compare, shared and published profiles; the artist page keeps a Hidden tab to bring it back.
- **Taste match**: open a shared profile (link or account handle) and see how your grades line up on the albums you both rated.
- **People** (needs accounts): publish a profile with a handle, search handles, browse new public collections. See SUPABASE_SETUP.md.
