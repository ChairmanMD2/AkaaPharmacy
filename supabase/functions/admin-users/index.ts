// Admin-only account management. Runs server-side with the service-role key (never exposed to the browser).
// Every request is authenticated with the caller's JWT, and the caller must be an ACTIVE ADMIN.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const ROLES = ['admin', 'pharmacist', 'cashier', 'inventory_officer', 'courier', 'rider', 'customer'];
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

function tempPassword(len = 12): string {
  let out = '';
  while (out.length < len) {
    const bytes = crypto.getRandomValues(new Uint8Array(len * 2));
    for (const b of bytes) {
      if (b < 224 && out.length < len) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return out;
}

const MAX_FAILS = 5, WINDOW_MS = 15 * 60_000;
/** Re-checks the administrator's own password for dangerous actions (counts failures, locks after 5 in 15 minutes). */
async function checkAdminPassword(admin: any, url: string, anonKey: string, email: string, password: string): Promise<string | null> {
  if (!password) return 'Enter your password to confirm this action.';
  const e = email.toLowerCase();
  const ¶»§q«^