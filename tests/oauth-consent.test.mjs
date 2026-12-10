import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyRedirect, isConsentPath, readAuthorizationId } from '../src/lib/oauth-consent.js';

test('only known assistants and apps on this computer can be approved', () => {
  assert.deepEqual(classifyRedirect('https://claude.ai/api/mcp/auth_callback'), { kind: 'trusted', host: 'claude.ai', label: 'Claude' });
  assert.equal(classifyRedirect('https://claude.com/api/mcp/auth_callback').label, 'Claude');
  assert.equal(classifyRedirect('https://chatgpt.com/connector_platform_oauth_redirect').label, 'ChatGPT');
  assert.equal(classifyRedirect('http://localhost:53124/callback').kind, 'local');
  assert.equal(classifyRedirect('http://127.0.0.1:6274/oauth/callback').kind, 'local');
});

test('look-alike, insecure and malformed destinations are blocked', () => {
  for (const uri of [
    'https://claude.ai.evil.example/api/mcp/auth_callback',
    'https://evil.example/claude.ai',
    'https://claude.ai@evil.example/cb',
    'https://user:pw@claude.ai/cb',
    'http://claude.ai/api/mcp/auth_callback',
    'https://xn--clade-0ra.ai/cb',
    'myapp://callback',
    'javascript:alert(1)',
    '', null, undefined, 'not a url',
  ]) assert.equal(classifyRedirect(uri).kind, 'blocked', String(uri));
});

test('the authorization id is read strictly and the route matches only the consent page', () => {
  assert.equal(readAuthorizationId('?authorization_id=abc12345-DEF_678'), 'abc12345-DEF_678');
  assert.equal(readAuthorizationId('?authorization_id=<script>'), null);
  assert.equal(readAuthorizationId('?other=1'), null);
  assert.equal(readAuthorizationId(''), null);
  assert.equal(isConsentPath('/oauth/consent'), true);
  assert.equal(isConsentPath('/oauth/consent/'), true);
  assert.equal(isConsentPath('/grupo28/oauth/consent'), false);
  assert.equal(isConsentPath('/oauth/consentx'), false);
});

test('the consent page stays outside the tenant app and reuses the shared auth client', () => {
  const main = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(main, /const isApp = [^\n]*!isOAuthConsent/);
  const page = readFileSync(new URL('../src/landing/OAuthConsent.jsx', import.meta.url), 'utf8');
  assert.match(page, /from "\.\.\/lib\/supabase"/);
  assert.doesNotMatch(page, /createClient|signInWithPassword|localStorage|flowType/);
  // Nunca se aprueba sin pasar por la clasificación del destino.
  assert.ok(page.indexOf('origin.kind === "blocked"') < page.indexOf('decide(true)'));
});
