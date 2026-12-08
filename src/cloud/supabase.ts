import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

/** Without the env vars (forks, local builds) the account UI is hidden and the app works as before. */
export const CLOUD_ENABLED = Boolean(url && key);

export const TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined)?.trim() || null;

let client: Promise<SupabaseClient<Database>> | null = null;

/** Loaded on demand so signed-out visitors don't download supabase-js. */
export function supabase(): Promise<SupabaseClient<Database>> {
  if (!CLOUD_ENABLED) return Promise.reject(new Error('Cloud saving is not configured'));
  client ??= import('@supabase/supabase-js').then(({ createClient }) =>
    // PKCE puts ?code= in the query string, so it never collides with our #p= / #P= hashes (implicit flow would).
    createClient<Database>(url!, key!, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: true,
        persistSession: true,
      },
    }),
  );
  return client;
}

/** Load the client at startup only when it matters: a returning session or an OAuth / magic-link redirect. */
export function shouldInitAtStartup(): boolean {
  if (!CLOUD_ENABLED || typeof location === 'undefined') return false;
  if (new URLSearchParams(location.search).has('code')) return true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) return true;
    }
  } catch {
    // Storage blocked or missing.
  }
  return false;
}
