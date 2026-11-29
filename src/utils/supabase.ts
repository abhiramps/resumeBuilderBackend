import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { config } from '../config';

const statelessAuthOptions = {
    auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
    },
};

// Read-only stateless client for JWT verification (getUser).
export const supabase = createClient(
    config.supabase.url,
    config.supabase.key,
    statelessAuthOptions
);

// Stateless admin client for privileged operations (signOut, deleteUser).
export const supabaseAdmin = createClient(
    config.supabase.url,
    config.supabase.serviceKey,
    statelessAuthOptions
);

// Per-request stateless client for user-scoped auth mutations (signUp, signIn,
// refreshSession, resetPassword) so no session state is shared across warm
// Lambda invocations.
export const createStatelessSupabaseClient = (): SupabaseClient =>
    createClient(config.supabase.url, config.supabase.key, statelessAuthOptions);
