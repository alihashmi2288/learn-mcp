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
    button { width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #3b82f6; color: white; font-weight: 600; font-size: 0.95rem; cursor: pointer; transition: opacity .15s; }
    button.secondary { background: #334155; margin-top: 8px; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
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
    const rawQuery = ${jsQuery};
    const query = window.location.search.slice(1) || rawQuery;
    const errEl = document.getElementById("err");
    const signInBtn = document.getElementById("signInBtn");
    const signUpBtn = document.getElementById("signUpBtn");
    let isSubmitting = false;

    async function submitAuth(mode) {
      if (isSubmitting) return;
      isSubmitting = true;
      signInBtn.disabled = true;
      signUpBtn.disabled = true;
      if (mode === "signup") {
        signUpBtn.textContent = "Creating account...";
      } else {
        signInBtn.textContent = "Signing in...";
      }
      errEl.textContent = "";

      const resetButtons = () => {
        isSubmitting = false;
        signInBtn.disabled = false;
        signUpBtn.disabled = false;
        signInBtn.textContent = "Sign In";
        signUpBtn.textContent = "Create Account & Sign In";
      };

      try {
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
          errEl.textContent = data.message || data.error_description || data.error || ("Authentication failed (" + res.status + ")");
          resetButtons();
          return;
        }
        const nextUrl = data.url || data.redirectURI;
        if (nextUrl) {
          window.location.replace(nextUrl);
          return;
        }
        const params = new URLSearchParams(query);
        for (const key of ["sig", "exp", "ba_iat", "ba_param", "ba_pl", "oiat", "oqp"]) {
          params.delete(key);
        }
        if (params.has("client_id")) {
          window.location.replace("/api/auth/oauth2/authorize?" + params.toString());
        } else {
          window.location.replace("/consent" + (query ? "?" + query : ""));
        }
      } catch {
        errEl.textContent = "Network error while signing in. Please try again.";
        resetButtons();
      }
    }
    document.getElementById("authForm").addEventListener("submit", (e) => { e.preventDefault(); submitAuth("signin"); });
    signUpBtn.addEventListener("click", () => submitAuth("signup"));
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
    button { width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #10b981; color: #022c22; font-weight: 700; font-size: 0.95rem; cursor: pointer; transition: opacity .15s; }
    button.deny { background: #334155; color: #f8fafc; margin-top: 8px; font-weight: 500; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .err { color: #f87171; font-size: 0.85rem; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize Stockroom MCP</h1>
    <p>Allow this AI client to access your company's Stockroom account notes on your behalf?</p>
    <button type="button" id="allowBtn">Allow Access</button>
    <button type="button" id="denyBtn" class="deny">Deny</button>
    <div class="err" id="err"></div>
  </div>
  <script>
    const rawQuery = ${jsQuery};
    const errEl = document.getElementById("err");
    const allowBtn = document.getElementById("allowBtn");
    const denyBtn = document.getElementById("denyBtn");
    let isSubmitting = false;

    async function decide(accept) {
      if (isSubmitting) return;
      isSubmitting = true;
      allowBtn.disabled = true;
      denyBtn.disabled = true;
      if (accept) {
        allowBtn.textContent = "Authorizing...";
      } else {
        denyBtn.textContent = "Cancelling...";
      }
      errEl.textContent = "";

      const resetButtons = () => {
        isSubmitting = false;
        allowBtn.disabled = false;
        denyBtn.disabled = false;
        allowBtn.textContent = "Allow Access";
        denyBtn.textContent = "Deny";
      };

      try {
        const oauthQuery = window.location.search.slice(1) || rawQuery;
        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          credentials: "include",
          body: JSON.stringify({ accept, oauth_query: oauthQuery })
        });
        const data = await res.json().catch(() => ({}));
        const nextUrl = data.url || data.redirectURI;
        if (nextUrl) {
          window.location.replace(nextUrl);
          return;
        }
        errEl.textContent = data.message || data.error_description || data.error || ("Consent request failed (" + res.status + ")");
        resetButtons();
      } catch {
        errEl.textContent = "Network error while authorizing. Please try again.";
        resetButtons();
      }
    }
    allowBtn.addEventListener("click", () => decide(true));
    denyBtn.addEventListener("click", () => decide(false));
  </script>
</body>
</html>`;
}
