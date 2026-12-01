const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

// Your Azure app's Application (client) ID. See the setup notes for how to get it.
const CLIENT_ID = '0e2b2200-e87b-4704-be08-3d62c7292ed3';
const SCOPE = 'XboxLive.signin offline_access';
const USER_AGENT = 'PhantomLauncher/0.1.0';

const MS_BASE = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const accountFile = () => path.join(app.getPath('userData'), 'account.bin');

async function postForm(url, fields) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
    body: new URLSearchParams(fields),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

// Saved refresh token, encrypted with the OS keychain via Electron's safeStorage.
function saveRefreshToken(token) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is not available on this PC, so the sign-in cannot be saved.');
  }
  fs.mkdirSync(path.dirname(accountFile()), { recursive: true });
  fs.writeFileSync(accountFile(), safeStorage.encryptString(token));
}

function loadRefreshToken() {
  if (!fs.existsSync(accountFile())) return null;
  try {
    return safeStorage.decryptString(fs.readFileSync(accountFile()));
  } catch {
    return null;
  }
}

function signOut() {
  if (fs.existsSync(accountFile())) fs.unlinkSync(accountFile());
  clearSession();
}

// Step 1: device code sign-in. The user opens the URL and types the code.
async function startDeviceLogin(onCode) {
  const dc = await postForm(`${MS_BASE}/devicecode`, { client_id: CLIENT_ID, scope: SCOPE });
  if (!dc.ok) {
    const detail = dc.body.error_description || dc.body.error || 'no details from Microsoft';
    throw new Error(`Could not start Microsoft sign-in (HTTP ${dc.status}): ${detail}`);
  }
  onCode({ userCode: dc.body.user_code, verificationUri: dc.body.verification_uri });

  const deadline = Date.now() + dc.body.expires_in * 1000;
  let interval = (dc.body.interval || 5) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    const t = await postForm(`${MS_BASE}/token`, {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: CLIENT_ID,
      device_code: dc.body.device_code,
    });
    if (t.ok) {
      saveRefreshToken(t.body.refresh_token);
      return t.body.access_token;
    }
    if (t.body.error === 'slow_down') interval += 5000;
    else if (t.body.error !== 'authorization_pending') {
      throw new Error(t.body.error_description || 'Microsoft sign-in failed.');
    }
  }
  throw new Error('Sign-in timed out. Press Sign in to try again.');
}

// Step 2: get a fresh Microsoft token from the saved refresh token.
async function refreshMicrosoftToken() {
  const refresh = loadRefreshToken();
  if (!refresh) return null;
  const t = await postForm(`${MS_BASE}/token`, {
    grant_type: 'refresh_token',
    client_id: CLIENT_ID,
    refresh_token: refresh,
    scope: SCOPE,
  });
  if (!t.ok) {
    signOut();
    return null;
  }
  saveRefreshToken(t.body.refresh_token);
  return t.body.access_token;
}

// Steps 3-5: Xbox Live, XSTS, then Minecraft services.
async function minecraftLogin(msToken) {
  const xbl = await postJson('https://user.auth.xboxlive.com/user/authenticate', {
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msToken}` },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  if (!xbl.ok) throw new Error(`Xbox Live sign-in failed (HTTP ${xbl.status}).`);

  const xsts = await postJson('https://xsts.auth.xboxlive.com/xsts/authorize', {
    Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.body.Token] },
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
  });
  if (!xsts.ok) {
    if (xsts.body.XErr === 2148916233) {
      throw new Error('This Microsoft account has no Xbox profile. Create one at minecraft.net first.');
    }
    if (xsts.body.XErr === 2148916238) {
      throw new Error('This account is a child account and needs to be added to a family first.');
    }
    throw new Error(`Xbox authorization failed (XErr ${xsts.body.XErr || xsts.status}).`);
  }
  const uhs = xsts.body.DisplayClaims.xui[0].uhs;

  const mc = await postJson('https://api.minecraftservices.com/authentication/login_with_xbox', {
    identityToken: `XBL3.0 x=${uhs};${xsts.body.Token}`,
  });
  if (!mc.ok) throw new Error(`Minecraft login failed (HTTP ${mc.status}).`);

  const profileRes = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${mc.body.access_token}`, 'User-Agent': USER_AGENT },
  });
  if (profileRes.status === 404) {
    throw new Error("This Microsoft account doesn't own Minecraft Java Edition.");
  }
  if (!profileRes.ok) throw new Error(`Could not load your Minecraft profile (HTTP ${profileRes.status}).`);
  const profile = await profileRes.json();

  // The object shape minecraft-launcher-core expects as "authorization".
  const auth = {
    access_token: mc.body.access_token,
    client_token: crypto.randomUUID(),
    uuid: profile.id,
    name: profile.name,
    user_properties: {},
    meta: { type: 'msa' },
  };
  saveSession(auth, Date.now() + (mc.body.expires_in || 86400) * 1000);
  return auth;
}

// The Minecraft token lasts about a day. Phantom keeps it (encrypted, like the refresh token)
// so startup, Play and the skin view don't redo the five-step Microsoft and Xbox sign-in each time.
const sessionFile = () => path.join(app.getPath('userData'), 'session.bin');
const EXPIRY_MARGIN_MS = 10 * 60 * 1000; // renew 10 minutes early so a game never starts with a dying token
let session = null; // { auth, expiresAt }

function saveSession(auth, expiresAt) {
  session = { auth, expiresAt };
  try {
    if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(sessionFile(), safeStorage.encryptString(JSON.stringify(session)));
    }
  } catch (err) {
    console.error('Could not save the session:', err.message);
  }
}

function loadSession() {
  if (session) return session;
  try {
    if (fs.existsSync(sessionFile())) {
      session = JSON.parse(safeStorage.decryptString(fs.readFileSync(sessionFile())));
    }
  } catch {
    session = null;
  }
  return session;
}

function clearSession() {
  session = null;
  fs.rmSync(sessionFile(), { force: true });
}

// Several callers can ask at once at startup (account name, skin). They share one sign-in.
let pending = null;

// Returns a ready-to-use authorization object, or null if nobody is signed in.
async function getAuthorization() {
  const saved = loadSession();
  if (saved && saved.expiresAt - EXPIRY_MARGIN_MS > Date.now() && loadRefreshToken()) return saved.auth;
  if (!pending) {
    pending = (async () => {
      try {
        const msToken = await refreshMicrosoftToken();
        if (!msToken) {
          clearSession();
          return null;
        }
        return await minecraftLogin(msToken);
      } catch (err) {
        // No internet: keep using the last sign-in. Singleplayer works with it; servers check
        // the sign-in online and will refuse it until the connection is back.
        if (saved && isNetworkError(err)) return { ...saved.auth, offlineFallback: true };
        throw err;
      }
    })().finally(() => { pending = null; });
  }
  return pending;
}

// True when a request failed because there's no connection (not because it was refused).
function isNetworkError(err) {
  const code = (err && (err.code || (err.cause && err.cause.code))) || '';
  return ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)
    || (err instanceof TypeError && /fetch failed/i.test(err.message));
}

// Completes a full sign-in and returns the authorization object.
async function signIn(onCode) {
  const msToken = await startDeviceLogin(onCode);
  return minecraftLogin(msToken);
}

// Offline mode: no Microsoft account needed. Works for singleplayer only.
async function offlineAuth(name) {
  const { Authenticator } = require('minecraft-launcher-core');
  return Authenticator.getAuth(name);
}

// Uploads a skin PNG to the signed-in account. Needs Mojang approval to work.
async function uploadSkin(authorization, pngBuffer, variant) {
  const form = new FormData();
  form.append('variant', variant);
  form.append('file', new Blob([pngBuffer], { type: 'image/png' }), 'skin.png');
  const res = await fetch('https://api.minecraftservices.com/minecraft/profile/skins', {
    method: 'POST',
    headers: { Authorization: `Bearer ${authorization.access_token}`, 'User-Agent': USER_AGENT },
    body: form,
  });
  if (!res.ok) {
    throw new Error(`Skin upload failed (HTTP ${res.status}). Mojang approval may still be pending.`);
  }
}

module.exports = { getAuthorization, signIn, signOut, offlineAuth, uploadSkin };
