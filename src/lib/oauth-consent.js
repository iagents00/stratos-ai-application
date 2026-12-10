// Reglas de la pantalla de autorización del conector de IA (/oauth/consent).
//
// Supabase Auth permite que un asistente se registre solo (registro dinámico de
// clientes). Eso es cómodo, pero significa que cualquiera puede registrar una
// "app" con el nombre que quiera. Lo único que no se puede falsificar es a dónde
// regresa el permiso (redirect_uri), así que la decisión se toma por ese dato:
// solo se puede aprobar si el permiso vuelve a un asistente conocido o a una
// app instalada en el propio equipo del usuario.

const TRUSTED_HOSTS = {
  'claude.ai': 'Claude',
  'claude.com': 'Claude',
  'chatgpt.com': 'ChatGPT',
  'platform.openai.com': 'ChatGPT',
};
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * @returns {{ kind: 'trusted'|'local'|'blocked', host: string, label: string|null }}
 */
export function classifyRedirect(redirectUri) {
  let url;
  try { url = new URL(String(redirectUri || '')); } catch { return { kind: 'blocked', host: '', label: null }; }
  const host = url.hostname.toLowerCase();
  if (url.username || url.password) return { kind: 'blocked', host, label: null };
  if (url.protocol === 'https:' && Object.hasOwn(TRUSTED_HOSTS, host)) return { kind: 'trusted', host, label: TRUSTED_HOSTS[host] };
  if ((url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(host)) return { kind: 'local', host, label: null };
  return { kind: 'blocked', host, label: null };
}

export function readAuthorizationId(search) {
  const value = new URLSearchParams(search || '').get('authorization_id') || '';
  return /^[A-Za-z0-9_-]{8,200}$/.test(value) ? value : null;
}

export const isConsentPath = pathname => /^\/oauth\/consent\/?$/.test(pathname || '');
