// Stratos AI — Edge Function: stratos-mcp
//
// Conector de IA: un servidor MCP (Model Context Protocol) para que Claude,
// ChatGPT u otro asistente compatible lean el CRM del usuario y le recomienden
// qué hacer. Guía de operación: docs/operacion/CONECTOR-IA.md
//
// Seguridad, en una línea: aquí no hay service_role. Cada petición se ejecuta
// con el token del usuario que autorizó el conector (OAuth 2.1 de Supabase
// Auth), así que RLS decide qué ve, igual que en la app.
//
// Despliegue: verify_jwt = false. La función valida el token ella misma porque
// tiene que contestar 401 + WWW-Authenticate para que el asistente inicie el
// login; el gateway con verify_jwt devolvería un 401 sin esa cabecera.

import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.104.1';
import { handleRpc } from './protocol.mjs';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const DIRECT_URL = `${SUPABASE_URL}/functions/v1/stratos-mcp`;
// Dirección con marca: Vercel reenvía app.stratoscapitalgroup.com/mcp a esta
// función añadiendo ?h=app (vercel.json). Solo cambia qué URL anunciamos.
const BRANDED_URL = (Deno.env.get('STRATOS_MCP_PUBLIC_URL') || 'https://app.stratoscapitalgroup.com/mcp').replace(/\/+$/, '');
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const FULL_ACCESS_ROLES = ['super_admin', 'admin', 'ceo', 'director'];
const MAX_BODY = 64 * 1024;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'authorization,content-type,accept,mcp-protocol-version,mcp-session-id,last-event-id',
  'Access-Control-Expose-Headers': 'www-authenticate,mcp-session-id',
  'Cache-Control': 'no-store',
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', ...headers } });

function publicUrls(url: URL) {
  const branded = url.searchParams.get('h') === 'app';
  const resource = branded ? BRANDED_URL : DIRECT_URL;
  const metadata = branded
    ? `${new URL(BRANDED_URL).origin}/.well-known/oauth-protected-resource${new URL(BRANDED_URL).pathname}`
    : `${DIRECT_URL}/.well-known/oauth-protected-resource`;
  return { resource, metadata };
}

function unauthorized(url: URL) {
  const { metadata } = publicUrls(url);
  // Cabecera solo ASCII; el texto para personas va en el cuerpo.
  return json({ error: 'invalid_token', error_description: 'Inicia sesión en Stratos AI para conectar tu asistente.' }, 401, {
    'WWW-Authenticate': `Bearer realm="stratos-ai", error="invalid_token", error_description="Sign in to Stratos AI", resource_metadata="${metadata}"`,
  });
}

async function authenticate(req: Request) {
  const authorization = req.headers.get('authorization') || '';
  if (!/^Bearer [A-Za-z0-9._~+/-]+=*$/.test(authorization)) return { status: 401 as const };
  const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data: { user }, error } = await db.auth.getUser(authorization.slice(7));
  // La anon key también es un JWT válido para el gateway; aquí exigimos una persona.
  if (error || !user?.id || user.role !== 'authenticated') return { status: 401 as const };
  const { data: profile } = await db.from('profiles')
    .select('id,name,role,organization_id,active,view_all_leads,timezone')
    .eq('id', user.id).maybeSingle();
  if (!profile?.active || !profile.organization_id) return { status: 403 as const };
  const scope = FULL_ACCESS_ROLES.includes(profile.role) || profile.view_all_leads ? 'organizacion' : 'propios';
  return { status: 200 as const, db, profile: { ...profile, scope } };
}

Deno.serve(async req => {
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  // Descubrimiento OAuth (RFC 9728 / RFC 8414). Público por diseño: solo dice
  // dónde iniciar sesión, no expone datos.
  if (req.method === 'GET' && url.pathname.includes('/.well-known/oauth-protected-resource')) {
    const { resource } = publicUrls(url);
    return json({
      resource,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ['header'],
      resource_name: 'Stratos AI',
      resource_documentation: 'https://app.stratoscapitalgroup.com/manual',
    }, 200, { 'Cache-Control': 'public, max-age=300' });
  }
  if (req.method === 'GET' && url.pathname.includes('/.well-known/oauth-authorization-server')) {
    // Clientes antiguos buscan los metadatos del servidor de autorización en el
    // propio servidor MCP. Se los pasamos tal cual desde Supabase Auth.
    try {
      const upstream = await fetch(`${SUPABASE_URL}/.well-known/oauth-authorization-server/auth/v1`, { signal: AbortSignal.timeout(5000) });
      if (!upstream.ok) return json({ error: 'oauth_server_unavailable' }, 503);
      return json(await upstream.json(), 200, { 'Cache-Control': 'public, max-age=300' });
    } catch {
      return json({ error: 'oauth_server_unavailable' }, 503);
    }
  }

  if (req.method !== 'POST') {
    // Sin canal SSE iniciado por el servidor: el conector es petición/respuesta.
    return json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Método no permitido' } }, 405, { Allow: 'POST, OPTIONS' });
  }

  const auth = await authenticate(req);
  if (auth.status === 401) return unauthorized(url);
  if (auth.status === 403) return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Tu cuenta de Stratos AI no está activa.' } }, 403);

  let body: unknown;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Solicitud demasiado grande' } }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON no válido' } }, 400);
  }

  const reply = await handleRpc(body, {
    db: auth.db,
    profile: auth.profile,
    now: new Date(),
    // Sin datos personales en el log: quién (id), qué herramienta y cuánto tardó.
    log: (entry: Record<string, unknown>) => console.log(JSON.stringify({ mcp: 'tool', user: auth.profile.id, org: auth.profile.organization_id, ...entry })),
  });
  if (reply === null) return new Response(null, { status: 202, headers: cors });
  return json(reply);
});
