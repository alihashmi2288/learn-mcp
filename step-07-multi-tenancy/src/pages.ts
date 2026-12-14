function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderLoginPage(queryString: string): string {
  const jsQuery = JSON.stringify(queryString).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Stockroom — Sign in</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; width: 100%; max-width: 400px; box-shadow: 0 20px 40px rgba(0,0,0,.4); }
    h1 { font-size: 1.35rem; margin: 0 0 6px; }
    p.sub { color: #94a3b8; font-size: 0.9rem; margin: 0 0 20px; }
    label { display: block; font-size: 0.85rem; color: #cbd5e1; margin-bottom: 6px; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; margin-bottom: 14px; font-size: 0.95rem; }
    button { width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #10b981; color: #022c22; font-weight: 700; font-size: 0.95rem; cursor: pointer; transition: opacity .15s; }
    button.secondary { background: #334155; color: #f8fafc; margin-top: 8px; font-weight: 500; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .err { color: #f87171; font-size: 0.85rem; margin-top: 10px; min-height: 18px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Sign in to Stockroom</h1>
    <p class="sub">Connect your Stockroom company account to your AI client.</p>
    <form id="authForm">
      <label for="name" id="nameLabel" style="display:none">Full name</label>
      <input id="name" type="text" placeholder="Ali Hashmi" style="display:none" />
      <label for="email">Work email</label>
      <input id="email" type="email" required placeholder="ali@company.com" />
      <label for="password">Password</label>
      <input id="password" type="password" required minlength="8" placeholder="••••••••" />
      <button type="submit" id="submitBtn">Sign in</button>
      <button type="button" class="secondary" id="toggleBtn">Need an account? Sign up</button>
      <div class="err" id="err"></div>
    </form>
  </div>
  <script>
    let isSignUp = false;
    let isSubmitting = false;
    const rawQuery = ${jsQuery};
    const form = document.getElementById("authForm");
    const nameInput = document.getElementById("name");
    const nameLabel = document.getElementById("nameLabel");
    const submitBtn = document.getElementById("submitBtn");
    const toggleBtn = document.getElementById("toggleBtn");
    const errEl = document.getElementById("err");

    toggleBtn.addEventListener("click", () => {
      if (isSubmitting) return;
      isSignUp = !isSignUp;
      nameInput.style.display = isSignUp ? "block" : "none";
      nameLabel.style.display = isSignUp ? "block" : "none";
      submitBtn.textContent = isSignUp ? "Create account" : "Sign in";
      toggleBtn.textContent = isSignUp ? "Already have an account? Sign in" : "Need an account? Sign up";
      errEl.textContent = "";
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (isSubmitting) return;
      isSubmitting = true;
      submitBtn.disabled = true;
      toggleBtn.disabled = true;
      submitBtn.textContent = isSignUp ? "Creating account..." : "Signing in...";
      errEl.textContent = "";

      const resetButtons = () => {
        isSubmitting = false;
        submitBtn.disabled = false;
        toggleBtn.disabled = false;
        submitBtn.textContent = isSignUp ? "Create account" : "Sign in";
      };

      try {
        const email = document.getElementById("email").value.trim();
        const password = document.getElementById("password").value;
        const name = nameInput.value.trim() || email.split("@")[0];
        const oauthQuery = window.location.search.slice(1) || rawQuery;
        const endpoint = isSignUp ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
        const payload = isSignUp
          ? { name, email, password, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) }
          : { email, password, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) };

        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          credentials: "include",
          body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errEl.textContent = data.message || data.error_description || data.error || "Authentication failed";
          resetButtons();
          return;
        }
        const nextUrl = data.url || data.redirectURI;
        if (nextUrl) {
          window.location.replace(nextUrl);
          return;
        }
        if (oauthQuery) {
          const clean = new URLSearchParams(oauthQuery);
          for (const key of ["sig", "exp", "ba_iat", "ba_param", "ba_pl", "oiat", "oqp"]) {
            clean.delete(key);
          }
          window.location.replace("/api/auth/oauth2/authorize?" + clean.toString());
        } else {
          window.location.replace("/accept-invite");
        }
      } catch {
        errEl.textContent = "Network error while signing in. Please try again.";
        resetButtons();
      }
    });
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
    p { color: #cbd5e1; font-size: 0.92rem; line-height: 1.5; margin: 0 0 16px; }
    label { display: block; font-size: 0.85rem; color: #cbd5e1; margin-bottom: 6px; }
    select { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; margin-bottom: 16px; font-size: 0.95rem; }
    button { width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #10b981; color: #022c22; font-weight: 700; font-size: 0.95rem; cursor: pointer; transition: opacity .15s; }
    button.deny { background: #334155; color: #f8fafc; margin-top: 8px; font-weight: 500; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .err { color: #f87171; font-size: 0.85rem; margin-top: 10px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize Stockroom MCP</h1>
    <p>Allow this AI client to access your company's Stockroom data on your behalf?</p>
    <div id="orgPickerWrap" style="display:none">
      <label for="orgSelect">Company for this connection</label>
      <select id="orgSelect"></select>
    </div>
    <button type="button" id="allowBtn">Allow Access</button>
    <button type="button" id="denyBtn" class="deny">Deny</button>
    <div class="err" id="err"></div>
  </div>
  <script>
    const rawQuery = ${jsQuery};
    const errEl = document.getElementById("err");
    const orgWrap = document.getElementById("orgPickerWrap");
    const orgSelect = document.getElementById("orgSelect");
    const allowBtn = document.getElementById("allowBtn");
    const denyBtn = document.getElementById("denyBtn");
    let isSubmitting = false;
    let orgCount = 0;

    const orgsReady = (async () => {
      try {
        const r = await fetch("/api/auth/organization/list", { credentials: "include" });
        if (r.ok) {
          const orgs = await r.json();
          if (Array.isArray(orgs) && orgs.length > 0) {
            orgCount = orgs.length;
            for (const o of orgs) {
              const opt = document.createElement("option");
              opt.value = o.id;
              opt.textContent = o.name;
              orgSelect.appendChild(opt);
            }
            if (orgs.length > 1) {
              orgWrap.style.display = "block";
            }
          }
        }
      } catch {
        // ignore; fallback uses default company
      }
    })();

    async function decide(accept) {
      if (isSubmitting) return;
      isSubmitting = true;
      allowBtn.disabled = true;
      denyBtn.disabled = true;
      orgSelect.disabled = true;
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
        orgSelect.disabled = false;
        allowBtn.textContent = "Allow Access";
        denyBtn.textContent = "Deny";
      };

      try {
        if (accept) {
          await orgsReady;
          if (orgCount > 1 && orgSelect.value) {
            await fetch("/api/auth/organization/set-active", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ organizationId: orgSelect.value })
            }).catch(() => {});
          }
        }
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

export function renderAcceptInvitePage(inviteId: string): string {
  const safeId = escapeHtml(inviteId);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Stockroom — Accept Invitation</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 28px; width: 100%; max-width: 420px; }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    p { color: #cbd5e1; font-size: 0.92rem; line-height: 1.5; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; margin: 12px 0; }
    button { width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #10b981; color: #022c22; font-weight: 700; cursor: pointer; }
    .msg { margin-top: 12px; font-size: 0.9rem; color: #34d399; }
    .err { margin-top: 12px; font-size: 0.9rem; color: #f87171; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Accept Company Invitation</h1>
    <p>Sign in first if needed, then accept your invitation. Your signed-in email must match the invitation email.</p>
    <input id="inviteId" type="text" value="${safeId}" placeholder="Invitation ID" />
    <button id="acceptBtn">Accept Invitation</button>
    <div id="status"></div>
  </div>
  <script>
    document.getElementById("acceptBtn").addEventListener("click", async () => {
      const id = document.getElementById("inviteId").value.trim();
      const statusEl = document.getElementById("status");
      statusEl.className = "";
      statusEl.textContent = "Accepting...";
      const res = await fetch("/api/auth/organization/accept-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ invitationId: id })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        statusEl.className = "msg";
        statusEl.textContent = "Invitation accepted! You can now reconnect your AI client and select this company.";
      } else {
        statusEl.className = "err";
        statusEl.textContent = data.message || data.error || ("Failed (" + res.status + ")");
      }
    });
  </script>
</body>
</html>`;
}
