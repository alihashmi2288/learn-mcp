function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderLoginPage(queryString: string): string {
  const jsQuery = JSON.stringify(queryString).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Stockroom — Sign In</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; width: 100%; max-width: 400px; box-shadow: 0 20px 40px rgba(0,0,0,.4); }
    h1 { font-size: 1.25rem; margin: 0 0 6px; }
    p { color: #94a3b8; font-size: 0.9rem; margin: 0 0 20px; }
    label { display: block; font-size: 0.85rem; margin-bottom: 6px; color: #cbd5e1; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; margin-bottom: 14px; font-size: 0.95rem; }
    button { width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #3b82f6; color: white; font-weight: 600; font-size: 0.95rem; cursor: pointer; }
    button.secondary { background: #334155; margin-top: 8px; }
    .err { color: #f87171; font-size: 0.85rem; margin-top: 10px; min-height: 1.2em; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Stockroom MCP Sign-In</h1>
    <p>Sign in or create an account to connect your company workspace.</p>
    <form id="authForm">
      <label for="name">Name (for new accounts)</label>
      <input id="name" name="name" type="text" placeholder="Ali Hashmi" />
      <label for="email">Work Email</label>
      <input id="email" name="email" type="email" required placeholder="ali@company.com" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required minlength="8" placeholder="At least 8 characters" />
      <button type="submit" id="signInBtn">Sign In</button>
      <button type="button" id="signUpBtn" class="secondary">Create Account &amp; Sign In</button>
      <div class="err" id="err"></div>
    </form>
  </div>
  <script>
    const query = window.location.search.slice(1) || ${jsQuery};
    const errEl = document.getElementById("err");
    async function submitAuth(mode) {
      errEl.textContent = "";
      const email = document.getElementById("email").value.trim();
      const password = document.getElementById("password").value;
      const name = document.getElementById("name").value.trim() || email.split("@")[0];
      const endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
      const payload = mode === "signup"
        ? { name, email, password, ...(query ? { oauth_query: query } : {}) }
        : { email, password, ...(query ? { oauth_query: query } : {}) };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload),
        credentials: "include"
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.message || data.error_description || "Authentication failed (" + res.status + ")";
        return;
      }
      const nextUrl = data.url || data.redirectURI;
      if (nextUrl) {
        window.location.href = nextUrl;
        return;
      }
      const params = new URLSearchParams(query);
      params.delete("sig"); params.delete("exp"); params.delete("oiat"); params.delete("oqp"); params.delete("ba_pl");
      if (params.has("client_id")) {
        window.location.href = "/api/auth/oauth2/authorize?" + params.toString();
      } else {
        window.location.href = "/consent" + (query ? "?" + query : "");
      }
    }
    document.getElementById("authForm").addEventListener("submit", (e) => { e.preventDefault(); submitAuth("signin"); });
    document.getElementById("signUpBtn").addEventListener("click", () => submitAuth("signup"));
  </script>
</body>
</html>`;
}

export function renderConsentPage(queryString: string): string {
  const jsQuery = JSON.stringify(queryString).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Stockroom — Authorize MCP Client</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; width: 100%; max-width: 420px; box-shadow: 0 20px 40px rgba(0,0,0,.4); }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    p { color: #cbd5e1; font-size: 0.92rem; line-height: 1.5; margin: 0 0 20px; }
    button { width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #10b981; color: #022c22; font-weight: 700; font-size: 0.95rem; cursor: pointer; }
    button.deny { background: #334155; color: #f8fafc; margin-top: 8px; font-weight: 500; }
    .err { color: #f87171; font-size: 0.85rem; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize Stockroom MCP</h1>
    <p>Allow this AI client to access your company's Stockroom account notes on your behalf?</p>
    <button id="allowBtn">Allow Access</button>
    <button id="denyBtn" class="deny">Deny</button>
    <div class="err" id="err"></div>
  </div>
  <script>
    const params = new URLSearchParams(window.location.search.slice(1) || ${jsQuery});
    const errEl = document.getElementById("err");
    async function decide(accept) {
      errEl.textContent = "";
      const oauthQuery = window.location.search.slice(1);
      const res = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ accept, oauth_query: oauthQuery })
      });
      const data = await res.json().catch(() => ({}));
      const nextUrl = data.url || data.redirectURI;
      if (nextUrl) {
        window.location.href = nextUrl;
      } else {
        errEl.textContent = data.message || data.error_description || "Consent request failed (" + res.status + ")";
      }
    }
    document.getElementById("allowBtn").addEventListener("click", () => decide(true));
    document.getElementById("denyBtn").addEventListener("click", () => decide(false));
  </script>
</body>
</html>`;
}
