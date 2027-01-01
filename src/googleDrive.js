const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { URL, URLSearchParams } = require('url');

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

function httpsRequest(method, urlStr, headers = {}, bodyBuffer = null, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const reqHeaders = { 'User-Agent': 'GameVault-Launcher/1.4', ...headers };
    if (bodyBuffer) {
      reqHeaders['Content-Length'] = Buffer.byteLength(bodyBuffer);
    }

    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method,
        headers: reqHeaders
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ status: res.statusCode, buffer: buf });
          } else {
            let detail = buf.toString('utf8');
            try {
              const j = JSON.parse(detail);
              detail = (j.error && (j.error.message || j.error_description || j.error)) || detail;
            } catch {}
            const err = new Error(`Google API (${res.statusCode}): ${detail}`);
            err.status = res.statusCode;
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Google Drive request timed out')));
    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Starts a local loopback OAuth 2.0 flow with PKCE and opens Google Sign-In in the user's browser.
 */
function signInWithGoogleDrive({ clientId, clientSecret, openUrlFn }) {
  return new Promise((resolve, reject) => {
    if (!clientId) {
      return reject(new Error('Please enter or import your Google OAuth Client ID first.'));
    }

    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());
    const stateToken = base64Url(crypto.randomBytes(16));

    let settled = false;
    let timeoutHandle = null;

    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url, 'http://127.0.0.1');
        if (reqUrl.pathname !== '/oauth2callback') {
          res.writeHead(404);
          res.end('Not found');
          return;
        }

        const error = reqUrl.searchParams.get('error');
        const code = reqUrl.searchParams.get('code');
        const returnedState = reqUrl.searchParams.get('state');

        if (error || !code || returnedState !== stateToken) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body style="font-family:Segoe UI,sans-serif;background:#1b2838;color:#fff;padding:40px;text-align:center;"><h2>Sign-in cancelled or failed</h2><p>You can close this tab and try again in GameVault.</p></body></html>');
          cleanup();
          if (!settled) {
            settled = true;
            reject(new Error(error || 'Google Sign-In was cancelled.'));
          }
          return;
        }

        const port = server.address().port;
        const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;

        const tokenParams = new URLSearchParams({
          client_id: clientId,
          code,
          code_verifier: codeVerifier,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri
        });
        if (clientSecret) {
          tokenParams.set('client_secret', clientSecret);
        }

        const tokenRes = await httpsRequest(
          'POST',
          'https://oauth2.googleapis.com/token',
          { 'Content-Type': 'application/x-www-form-urlencoded' },
          Buffer.from(tokenParams.toString(), 'utf8')
        );
        const tokens = JSON.parse(tokenRes.buffer.toString('utf8'));

        // Fetch user's Google account email
        let email = 'Google Drive Account';
        try {
          const aboutRes = await httpsRequest(
            'GET',
            'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)',
            { Authorization: `Bearer ${tokens.access_token}` }
          );
          const about = JSON.parse(aboutRes.buffer.toString('utf8'));
          if (about && about.user && about.user.emailAddress) {
            email = about.user.emailAddress;
          }
        } catch {}

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <html>
            <body style="font-family:Segoe UI,sans-serif;background:#1b2838;color:#edf2f7;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
              <div style="text-align:center;background:#16202d;padding:36px 44px;border-radius:10px;border:1px solid rgba(102,192,244,0.3);">
                <h2 style="color:#8ed629;margin-bottom:10px;">Google Drive Connected!</h2>
                <p style="color:#c7d5e0;">Signed in as <strong>${email}</strong>.</p>
                <p style="color:#8f98a0;font-size:13px;margin-top:12px;">You can close this browser tab and return to GameVault.</p>
              </div>
            </body>
          </html>
        `);

        cleanup();
        if (!settled) {
          settled = true;
          resolve({
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token || '',
            expiresAt: Date.now() + ((tokens.expires_in || 3600) - 60) * 1000,
            email
          });
        }
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Authentication error: ' + err.message);
        cleanup();
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });

    function cleanup() {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      try { server.close(); } catch {}
    }

    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
      const authParams = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: DRIVE_SCOPE,
        access_type: 'offline',
        prompt: 'consent',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state: stateToken
      });
      const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`;
      openUrlFn(authUrl);

      timeoutHandle = setTimeout(() => {
        cleanup();
        if (!settled) {
          settled = true;
          reject(new Error('Google Sign-In timed out after 3 minutes.'));
        }
      }, 180000);
    });

    server.on('error', (err) => {
      cleanup();
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function refreshGoogleAccessToken({ clientId, clientSecret, refreshToken }) {
  if (!refreshToken) throw new Error('Google Drive session expired. Please sign in again.');
  const params = new URLSearchParams({
    client_id: clientId,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  });
  if (clientSecret) params.set('client_secret', clientSecret);

  const res = await httpsRequest(
    'POST',
    'https://oauth2.googleapis.com/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    Buffer.from(params.toString(), 'utf8')
  );
  const data = JSON.parse(res.buffer.toString('utf8'));
  return {
    accessToken: data.access_token,
    expiresAt: Date.now() + ((data.expires_in || 3600) - 60) * 1000
  };
}

async function ensureGameVaultDriveFolder(accessToken) {
  const q = encodeURIComponent("name='GameVaultSaves' and mimeType='application/vnd.google-apps.folder' and trashed=false");
  const listRes = await httpsRequest(
    'GET',
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
    { Authorization: `Bearer ${accessToken}` }
  );
  const listData = JSON.parse(listRes.buffer.toString('utf8'));
  if (listData.files && listData.files.length > 0) {
    return listData.files[0].id;
  }

  const createBody = Buffer.from(
    JSON.stringify({
      name: 'GameVaultSaves',
      mimeType: 'application/vnd.google-apps.folder'
    }),
    'utf8'
  );
  const createRes = await httpsRequest(
    'POST',
    'https://www.googleapis.com/drive/v3/files?fields=id',
    {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    createBody
  );
  const created = JSON.parse(createRes.buffer.toString('utf8'));
  return created.id;
}

async function findDriveFileInFolder(accessToken, folderId, fileName) {
  const safeName = fileName.replace(/'/g, "\\'");
  const q = encodeURIComponent(`name='${safeName}' and '${folderId}' in parents and trashed=false`);
  const res = await httpsRequest(
    'GET',
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&spaces=drive`,
    { Authorization: `Bearer ${accessToken}` }
  );
  const data = JSON.parse(res.buffer.toString('utf8'));
  return data.files && data.files.length > 0 ? data.files[0] : null;
}

async function driveUploadOrUpdateFile(accessToken, folderId, fileName, buffer, mimeType = 'application/octet-stream') {
  const existing = await findDriveFileInFolder(accessToken, folderId, fileName);
  const boundary = 'gamevault_boundary_' + crypto.randomBytes(8).toString('hex');

  const metadata = existing
    ? { name: fileName }
    : { name: fileName, parents: [folderId] };

  const headerPart = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const footerPart = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const body = Buffer.concat([headerPart, buffer, footerPart]);

  const method = existing ? 'PATCH' : 'POST';
  const uploadUrl = existing
    ? `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=multipart&fields=id`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';

  const res = await httpsRequest(
    method,
    uploadUrl,
    {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`
    },
    body,
    60000
  );
  return JSON.parse(res.buffer.toString('utf8'));
}

async function driveDownloadFileByName(accessToken, folderId, fileName) {
  const existing = await findDriveFileInFolder(accessToken, folderId, fileName);
  if (!existing) return { exists: false, buffer: null };
  const res = await httpsRequest(
    'GET',
    `https://www.googleapis.com/drive/v3/files/${existing.id}?alt=media`,
    { Authorization: `Bearer ${accessToken}` },
    null,
    60000
  );
  return { exists: true, buffer: res.buffer };
}

module.exports = {
  signInWithGoogleDrive,
  refreshGoogleAccessToken,
  ensureGameVaultDriveFolder,
  driveUploadOrUpdateFile,
  driveDownloadFileByName
};
