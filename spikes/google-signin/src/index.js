// Throwaway spike for #14: does Sign in with Google, returning by HTTP redirect,
// land back inside the iOS home-screen PWA with its login? Stores nothing server-side.
// The login cookie only records which account signed in, masked; it protects no data.

const YEAR = 400 * 24 * 3600;
const enc = new TextEncoder();

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const randomId = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function cookie(name, value, maxAge = YEAR) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function readCookies(req) {
  const out = {};
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k) out[k] = v.join("=");
  }
  return out;
}

async function hmacKey(env) {
  return crypto.subtle.importKey("raw", enc.encode(env.GOOGLE_CLIENT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function sign(env, obj) {
  const body = b64url(enc.encode(JSON.stringify(obj)));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(body)));
  return `${body}.${b64url(mac)}`;
}

async function verify(env, token) {
  const [body, mac] = String(token ?? "").split(".");
  if (!body || !mac) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(env), fromB64url(mac), enc.encode(body));
  return ok ? JSON.parse(new TextDecoder().decode(fromB64url(body))) : null;
}

function maskEmail(email) {
  const [user, domain] = String(email ?? "").split("@");
  return user ? `${user[0]}***@${domain}` : "(no email)";
}

async function subPrefix(sub) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(sub)));
  return [...digest.slice(0, 3)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function page(title, rows, { actions = "", headers = new Headers() } = {}) {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  const dl = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("");
  return new Response(
    `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="manifest" href="/manifest.webmanifest">
<style>
  :root { --bg: #f4f1e8; --fg: #222; --muted: #666; --accent: #3f6b3a; }
  @media (prefers-color-scheme: dark) { :root { --bg: #1b1d1a; --fg: #e8e8e2; --muted: #9a9a92; --accent: #8fbf7f; } }
  body { margin: 0; padding: max(16px, env(safe-area-inset-top)) 16px 16px; font: 16px/1.5 -apple-system, system-ui, sans-serif; background: var(--bg); color: var(--fg); }
  h1 { font-size: 18px; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; }
  dt { color: var(--muted); }
  dd { margin: 0; font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
  a.button { display: inline-block; padding: 10px 16px; border-radius: 8px; background: var(--accent); color: var(--bg); text-decoration: none; margin: 8px 8px 0 0; }
</style>
</head>
<body>
<h1>${esc(title)}</h1>
<dl>
<dt>display-mode standalone</dt><dd data-mm></dd>
<dt>navigator.standalone</dt><dd data-ns></dd>
<dt>表示した時刻</dt><dd data-now></dd>
${dl}
</dl>
${actions}
<script>
  document.querySelector("[data-mm]").textContent = String(matchMedia("(display-mode: standalone)").matches);
  document.querySelector("[data-ns]").textContent = String(navigator.standalone);
  document.querySelector("[data-now]").textContent = new Date().toLocaleTimeString();
</script>
</body>
</html>`,
    { headers },
  );
}

// Each cookie store gets its own id, so the PWA and the in-app browser sheet can be told apart.
function jarId(req, headers) {
  const existing = readCookies(req)["__Host-jar"];
  if (existing) return existing;
  const id = randomId().slice(0, 6);
  headers.append("Set-Cookie", cookie("__Host-jar", id));
  return `${id} (今つくった)`;
}

async function loginRows(env, req) {
  const login = await verify(env, readCookies(req)["__Host-login"]);
  if (!login) return [["ログイン", "なし"]];
  return [
    ["ログイン", esc(login.m)],
    ["sub (先頭)", esc(login.s)],
    ["cookie を付けた経路", esc(login.via)],
    ["ログインした時刻", esc(new Date(login.at).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo" }))],
  ];
}

const homeActions = `
<a class="button" href="/login">Google でログイン</a>
<a class="button" href="/logout">ログアウト</a>
<a class="button" href="/">再読み込み</a>`;

async function home(env, req) {
  const headers = new Headers();
  const jar = jarId(req, headers);
  return page("Google ログイン spike", [["cookie の入れ物", esc(jar)], ...(await loginRows(env, req))], { actions: homeActions, headers });
}

function login(env, req) {
  const state = randomId();
  const nonce = randomId();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: new URL("/callback", req.url).href,
    response_type: "code",
    scope: "openid email",
    state,
    nonce,
    prompt: "select_account",
  });
  const headers = new Headers({ Location: url.href, "Cache-Control": "no-store" });
  headers.append("Set-Cookie", cookie("__Host-oauth", `${state}.${nonce}`, 600));
  return new Response(null, { status: 302, headers });
}

async function callback(env, req) {
  const params = new URL(req.url).searchParams;
  const headers = new Headers();
  const jar = jarId(req, headers);
  const [savedState, savedNonce] = (readCookies(req)["__Host-oauth"] ?? "").split(".");
  const rows = [
    ["cookie の入れ物", esc(jar)],
    ["state cookie", savedState ? "あり" : "なし"],
    ["state 一致", String(savedState === params.get("state"))],
  ];

  if (params.get("error")) {
    rows.push(["Google のエラー", esc(params.get("error"))], ["説明", esc(params.get("error_description") ?? "")]);
    return page("Google から戻った (エラー)", rows, { actions: homeActions, headers });
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: params.get("code") ?? "",
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: new URL("/callback", req.url).href,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) {
    // Google's error body carries only a code and a description, never the secret.
    const body = await tokenRes.json().catch(() => ({}));
    rows.push(["token 交換", `失敗 ${tokenRes.status}`], ["error", esc(body.error)], ["説明", esc(body.error_description)]);
    return page("Google から戻った (token 交換失敗)", rows, { actions: homeActions, headers });
  }
  // Received straight from Google's token endpoint over TLS, so its signature is not re-checked (OIDC Core 3.1.3.7).
  const { id_token } = await tokenRes.json();
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(id_token.split(".")[1])));
  rows.push(["nonce 一致", String(Boolean(savedNonce) && claims.nonce === savedNonce)], ["email_verified", esc(claims.email_verified)]);

  const result = { m: maskEmail(claims.email), s: await subPrefix(claims.sub), at: Date.now() };
  // Set here even without a matching state, to see whether this response's cookie reaches the PWA at all.
  headers.append("Set-Cookie", cookie("__Host-login", await sign(env, { ...result, via: "callback" })));
  headers.append("Set-Cookie", cookie("__Host-oauth", "", 0));
  rows.push(["ログイン", esc(result.m)], ["sub (先頭)", esc(result.s)]);

  const adopt = `/adopt?t=${encodeURIComponent(await sign(env, { ...result, exp: Date.now() + 5 * 60 * 1000 }))}`;
  const actions = `
<a class="button" href="/">トップへ (callback の cookie を確認)</a>
<a class="button" href="${esc(adopt)}">アプリに戻る (cookie を付け直す)</a>`;
  return page("Google から戻った", rows, { actions, headers });
}

async function adopt(env, req) {
  const token = await verify(env, new URL(req.url).searchParams.get("t"));
  const headers = new Headers({ Location: "/", "Cache-Control": "no-store" });
  if (token && token.exp > Date.now()) {
    headers.append("Set-Cookie", cookie("__Host-login", await sign(env, { m: token.m, s: token.s, at: token.at, via: "adopt" })));
  }
  return new Response(null, { status: 302, headers });
}

const manifest = JSON.stringify({
  name: "koke spike",
  short_name: "koke spike",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#f4f1e8",
  theme_color: "#3f6b3a",
});

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    switch (pathname) {
      case "/":
        return home(env, req);
      case "/login":
        return login(env, req);
      case "/callback":
        return callback(env, req);
      case "/adopt":
        return adopt(env, req);
      case "/logout": {
        const headers = new Headers({ Location: "/", "Cache-Control": "no-store" });
        headers.append("Set-Cookie", cookie("__Host-login", "", 0));
        return new Response(null, { status: 302, headers });
      }
      case "/manifest.webmanifest":
        return new Response(manifest, { headers: { "Content-Type": "application/manifest+json" } });
      default:
        return new Response("Not Found", { status: 404 });
    }
  },
};
