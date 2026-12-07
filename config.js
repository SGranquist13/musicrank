// Public client settings for accounts + sync. Everything here is safe to commit: the anon key is meant to be
// public (row level security in supabase/schema.sql is what protects the data), and a Turnstile *site* key is public.
// NEVER put a service_role key, a database password or a Turnstile *secret* key in this repo.
// Leave supabaseUrl empty and the app runs exactly as before, with no sign-in button. See SUPABASE_SETUP.md.
window.MR_CONFIG = {
  supabaseUrl: 'https://gxxteedpgrjivyxvcumj.supabase.co',        // e.g. https://abcdxyz.supabase.co
  supabaseAnonKey: 'sb_publishable_YjGUT26lA1Zq7IhBHREi5w_fR5nEy1x',    // the "anon" / publishable key
  turnstileSiteKey: '0x4AAAAAAGjfgReWc86LW_hg',   // Cloudflare Turnstile site key (bot check on sign-in / sign-up)
  googleEnabled: false,   // set true only after Google is enabled in Supabase (see SUPABASE_SETUP.md); shows the Google button
};
