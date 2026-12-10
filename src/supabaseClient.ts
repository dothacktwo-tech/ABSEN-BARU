import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const rawUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const rawAnonKey = (
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  ''
).trim();

const missingVars: string[] = [];
if (!rawUrl) {
  missingVars.push('VITE_SUPABASE_URL');
}
if (!rawAnonKey) {
  missingVars.push('VITE_SUPABASE_ANON_KEY');
}

let configError: string | null = null;
if (missingVars.length > 0) {
  configError = `Konfigurasi Supabase belum lengkap. Pastikan variabel ${missingVars.join(' dan ')} sudah diisi pada file .env sebelum menjalankan npm run build.`;
  console.error(`[SupabaseClient] ${configError}`);
} else {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      configError = 'VITE_SUPABASE_URL harus diawali dengan https://';
      console.error(`[SupabaseClient] ${configError}`);
    }
  } catch {
    configError = 'Format VITE_SUPABASE_URL tidak valid. Contoh: https://xxxx.supabase.co';
    console.error(`[SupabaseClient] ${configError}`);
  }
}

export const isSupabaseConfigured = configError === null;
export const supabaseConfigError = configError;

// Warm up DNS + TLS connection to Supabase origin as early as possible
if (isSupabaseConfigured && typeof document !== 'undefined') {
  try {
    const sbOrigin = new URL(rawUrl).origin;
    if (!document.querySelector(`link[rel="preconnect"][href="${sbOrigin}"]`)) {
      const preconnect = document.createElement('link');
      preconnect.rel = 'preconnect';
      preconnect.href = sbOrigin;
      preconnect.crossOrigin = 'anonymous';
      document.head.appendChild(preconnect);

      const dnsPrefetch = document.createElement('link');
      dnsPrefetch.rel = 'dns-prefetch';
      dnsPrefetch.href = sbOrigin;
      document.head.appendChild(dnsPrefetch);
    }
  } catch {
    // Ignore invalid URL
  }
}

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(rawUrl, rawAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: {
          'X-Client-Info': 'siabsen-rfid-web',
        },
      },
    })
  : null;

export function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error(
      supabaseConfigError ||
        'Koneksi Supabase belum terkonfigurasi. Periksa VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.'
    );
  }
  return supabase;
}

export function getSupabasePublicConfig(): {
  configured: boolean;
  projectUrl: string;
  projectRef: string;
  keyPrefix: string;
  keyFormat: 'publishable' | 'anon' | 'missing';
} {
  let projectRef = '';
  if (rawUrl) {
    try {
      const hostname = new URL(rawUrl).hostname;
      projectRef = hostname.split('.')[0] || '';
    } catch {
      projectRef = '';
    }
  }
  const keyFormat: 'publishable' | 'anon' | 'missing' = !rawAnonKey
    ? 'missing'
    : rawAnonKey.startsWith('sb_publishable_')
      ? 'publishable'
      : 'anon';

  return {
    configured: isSupabaseConfigured,
    projectUrl: rawUrl,
    projectRef,
    keyPrefix: rawAnonKey ? `${rawAnonKey.slice(0, 12)}••••••` : '',
    keyFormat,
  };
}
