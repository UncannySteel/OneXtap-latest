// Deno entry of the `embed` Edge Function. All the logic is in handler.js,
// which the tests run under Node; this file only wires the runtime: the
// gte-small session and the project's secret keys.
import { createEmbedHandler } from './handler.js';

const session = new Supabase.ai.Session('gte-small');

const keys = [
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  ...Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')),
].filter((k) => typeof k === 'string' && k.length > 0);

Deno.serve(createEmbedHandler({
  embedOne: (text) => session.run(text, { mean_pool: true, normalize: true }),
  keys,
}));
