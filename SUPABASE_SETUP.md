# Accounts and sync: one-time setup

MusicRank works without any of this. Until `config.js` has a Supabase URL, there is no Sign in button and nothing changes.
Everything below uses free plans only. **Never add a payment card and never click Upgrade.** The Supabase Free plan does not bill
(the docs say "you will not be charged while using the Free Plan"); going over a quota restricts the project instead of charging.

## What is safe to put in the repo
| Value | Public? |
|---|---|
| Supabase project URL, `anon` / publishable key | Yes. Meant for browsers. Row level security is the protection. |
| Turnstile **site** key | Yes |
| Supabase `service_role` / secret key, DB password, Turnstile **secret** key, Google client secret | **No. Never commit these.** They are pasted into dashboards only. |

## 1. Create the Supabase project (free)
1. Go to https://supabase.com, sign in with GitHub, create a new organization on the **Free** plan, then a new project. Pick the region nearest you. Save the database password in a password manager. The app never uses it.
2. **SQL editor** > new query > paste all of `supabase/schema.sql` > Run. This creates the table, row level security (each user can only touch their own rows), storage caps, and the delete-my-account function.
3. **Project settings > API**: copy the Project URL and the `anon` (publishable) key. Do not copy `service_role`.

## 2. Auth settings (Authentication section)
- **URL configuration**: Site URL `https://sgranquist13.github.io/musicrank/`. Add the same to Redirect URLs, plus `http://localhost:8000/**` if you test locally.
- **Sign in / Providers**: keep Email on with **Confirm email** on. Make sure **Allow anonymous sign-ins** is off, and leave Phone off. Set the minimum password length to 8 or more.
- **Google**: in https://console.cloud.google.com create a project > APIs & Services > OAuth consent screen (External) > Credentials > Create OAuth client ID > Web application.
  - Authorized JavaScript origin: `https://sgranquist13.github.io`
  - Authorized redirect URI: `https://<your-project-ref>.supabase.co/auth/v1/callback` (Supabase shows the exact URL in the Google provider panel)
  - Paste the client ID and secret into Supabase > Authentication > Providers > Google.
- **Rate limits**: lower sign-ups and sign-ins per hour to something modest (for example 5 to 10 of each per hour per IP).

## 3. Cloudflare Turnstile (free bot check on sign-in and sign-up)
1. Free Cloudflare account > Turnstile > Add widget. Hostnames: `sgranquist13.github.io` and `localhost`. Mode: Managed.
2. Copy the **Site key** into `config.js` (`turnstileSiteKey`).
3. Supabase > Authentication > **Bot and Abuse Protection** > enable CAPTCHA > provider Turnstile > paste the **Secret key** there.
Turnstile is free with unlimited challenges, and it works on github.io because it does not need your site to be proxied by Cloudflare.

## 4. Turn it on
Edit `config.js`: set `supabaseUrl`, `supabaseAnonKey` and `turnstileSiteKey`, then commit and push to `main`. A Sign in button appears.

## How sync behaves
- Ratings stay in this browser first (works offline). When signed in, each artist is saved as one row and pulled back on your other devices on sign-in, when you return to the tab, and about every 90 seconds.
- First sign-in uploads whatever is already on that device. Sample ("demo") artists are never uploaded.
- If you edit the same artist on two devices before they sync, the two copies are merged. No rating is lost, and the device you are on wins a disagreement.
- Not synced yet: preferences, and removing an artist's ratings entirely (a removal on one device does not propagate).
- Delete my account (in the account dialog) removes the account and all cloud rows. Ratings on the device stay.

## About the Cloudflare "checking your browser" page
That full-site challenge needs the site to be served through Cloudflare, which needs a domain you own. `github.io` addresses can't be put behind it. If you later buy a domain (about $10 a year), point it at GitHub Pages through Cloudflare's free plan and turn on Bot Fight Mode. It isn't needed to protect accounts: Turnstile and Supabase rate limits cover that.

## Public profiles and finding people (opt-in)
`supabase/schema.sql` also creates the public profile tables and functions, so one run of the file covers sync and profiles. Re-running it is safe.
- **Nothing is public by default.** A signed-in user opens **My profile**, picks a handle, and presses Publish. That copies a snapshot (album, grade, optional notes) into their `profiles` row. Make private and remove wipes the snapshot.
- **Strangers cannot read tables.** `anon` has no access to `profiles`. People search, discovery and profile pages go through `public_profile`, `search_profiles` and `discover_profiles`, which return public rows only, cap results (20 / 24 per call, offset capped), and strip notes unless the owner ticked "include notes".
- **Rate limits** live in the database (`rate_gate`, counted per caller IP per minute: 60 profile opens, 30 searches, 30 discovery pages, 5 reports). They sit on top of Supabase's own API limits and Turnstile on sign-in. Everything stays on the free plan; the counter table is pruned as it goes.
- **Validation** is enforced in a trigger (only the exact snapshot shape, grades S to F, length caps, at most 1,500 albums, 10 seconds between publishes), not just in the page. Cover images are rebuilt from a compact Apple artwork path, so a profile can never make a visitor's browser load someone else's URL.
- **Reports**: the Report button writes to `public.reports`. You read them in Supabase > Table editor. There is no moderation UI yet; to remove a profile, delete its row (or the user) in the dashboard.
- With `config.js` empty the People and My profile links and routes stay hidden. Share-by-link (the URL-encoded one) always works without an account.
