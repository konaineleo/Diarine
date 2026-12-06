// Shared server-side Supabase JWT verification helper for Vercel Serverless Functions.
// Verifies Bearer access tokens directly with Supabase Auth and never trusts client-supplied user IDs.

import { createClient } from '@supabase/supabase-js';

export interface AuthVerificationResult {
  ok: boolean;
  status: number;
  userId?: string;
  error?: string;
}

export type AuthorizeRequestFn = (params: {
  authorizationHeader?: string;
  entryId?: string;
}) => Promise<AuthVerificationResult>;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function extractBearerToken(
  authorizationHeader?: string,
): string | null {
  if (!authorizationHeader) return null;
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

export async function verifySupabaseJwtAuth(params: {
  authorizationHeader?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  missingTokenMessage?: string;
  entryId?: string;
  permissionDeniedMessage?: string;
  fetchImpl?: typeof fetch;
}): Promise<AuthVerificationResult> {
  const token = extractBearerToken(params.authorizationHeader);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: params.missingTokenMessage || 'Please sign in to continue.',
    };
  }

  const supabaseUrl = params.supabaseUrl?.trim();
  const supabaseAnonKey = params.supabaseAnonKey?.trim();
  if (!supabaseUrl || !supabaseAnonKey) {
    return {
      ok: false,
      status: 503,
      error: 'Authentication verification is not configured on the server.',
    };
  }

  const trimmedEntryId = params.entryId?.trim();
  if (trimmedEntryId && !UUID_REGEX.test(trimmedEntryId)) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid diary entry identifier.',
    };
  }

  try {
    const client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
        ...(params.fetchImpl ? { fetch: params.fetchImpl } : {}),
      },
    });

    const {
      data: { user },
      error: authError,
    } = await client.auth.getUser(token);

    if (authError || !user) {
      return {
        ok: false,
        status: 401,
        error: 'Your session is invalid or expired. Please sign in again.',
      };
    }

    if (trimmedEntryId) {
      const { data: entryRow, error: entryError } = await client
        .from('diary_entries')
        .select('id, user_id')
        .eq('id', trimmedEntryId)
        .eq('user_id', user.id)
        .maybeSingle();

      if (entryError) {
        return {
          ok: false,
          status: 500,
          error: 'Could not verify diary entry ownership right now.',
        };
      }

      if (!entryRow) {
        return {
          ok: false,
          status: 403,
          error:
            params.permissionDeniedMessage ||
            'You do not have permission to access this diary entry.',
        };
      }
    }

    return {
      ok: true,
      status: 200,
      userId: user.id,
    };
  } catch {
    return {
      ok: false,
      status: 500,
      error: 'Authentication check failed. Please try again.',
    };
  }
}
