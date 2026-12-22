/**
 * Error text for JSON responses, shared by the routers in server/routes/.
 */
import { formatSupabaseError } from '../supabase.js';

export function apiErrorMessage(error) {
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim();
  }
  return formatSupabaseError(error);
}
