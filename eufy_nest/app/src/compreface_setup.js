"use strict";
/**
 * CompreFace, connected from the add-on's page - only if it's there (EufyNest's built-in face recognition is usually
 * enough; CompreFace needs 2-4 GB of memory).
 *
 * Its admin API (what CompreFace's own web page uses): POST /admin/oauth/token (the fixed client "CommonClientId", the
 * user's admin login as username/password, grant_type=password) -> a token; POST /admin/app {name} -> an application;
 * POST /admin/app/{id}/model {name, type: "RECOGNITION"} -> a recognition service and its API key. The admin login is
 * used for that one moment and never kept. Without it, the API key can be pasted instead.
 */
const CLIENT = "Basic Q29tbW9uQ2xpZW50SWQ6cGFzc3dvcmQ=";  // base64 "CommonClientId:password" - CompreFace's own public client

async function detect({ fetchFn = fetch, host = "127.0.0.1" } = {}) {
  for (const port of [8000, 8001]) {
    try {
      const r = await fetchFn(`http://${host}:${port}/api/v1/recognition/subjects`, { signal: AbortSignal.timeout(2500) });
      if (r.status === 401 || r.status === 400 || r.status === 200) return { found: true, url: `http://${host}:${port}` };
    } catch (_e) { /* not there */ }
  }
  return { found: false, url: null };
}

/** The admin login once -> {key}: an application "EufyNest" with a recognition service, made in CompreFace. */
async function connect(url, email, password, { fetchFn = fetch, name = "EufyNest" } = {}) {
  const base = String(url).replace(/\/+$/, "");
  const form = new URLSearchParams({ username: email, password, grant_type: "password" });
  const t = await fetchFn(`${base}/admin/oauth/token`, { method: "POST", headers: { Authorization: CLIENT, "content-type": "application/x-www-form-urlencoded" },
                                                      body: form.toString(), signal: AbortSignal.timeout(10000) });
  if (t.status !== 200) throw Object.assign(new Error("CompreFace didn't take that login"), { code: "login" });
  const token = (await t.json()).access_token;
  const auth = { Authorization: `Bearer ${token}`, "content-type": "application/json" };
  const a = await fetchFn(`${base}/admin/app`, { method: "POST", headers: auth, body: JSON.stringify({ name }), signal: AbortSignal.timeout(10000) });
  if (a.status >= 300) throw Object.assign(new Error("CompreFace didn't make the application"), { code: "app" });
  const app = await a.json();
  const m = await fetchFn(`${base}/admin/app/${app.id}/model`, { method: "POST", headers: auth, body: JSON.stringify({ name, type: "RECOGNITION" }),
                                                               signal: AbortSignal.timeout(10000) });
  if (m.status >= 300) throw Object.assign(new Error("CompreFace didn't make the recognition service"), { code: "model" });
  const model = await m.json();
  if (!model.apiKey) throw Object.assign(new Error("no key came back"), { code: "model" });
  return { key: model.apiKey, url: base };
}

module.exports = { detect, connect };
