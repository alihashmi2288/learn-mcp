# Stockroom Inventory Security & Threat Model

1. **Cross-Tenant Data Leak:** Mitigated by OAuth 2.1 token verification (`requireMcpAuth`), D1 membership lookup (`resolveTenantContext`), and Forced Postgres RLS (`USING` + `WITH CHECK`) with `stockroom_app` (`NOLOGIN NOBYPASSRLS`).
2. **Privilege Escalation (Staff Approving/Cancelling POs):** Mitigated by server-side `assertAdmin(authCtx)` in `approve_purchase_order` and `cancel_purchase_order`.
3. **Destructive Action Bypass:** Mitigated by HMAC-SHA256 `mintConfirmationChallenge` + `verifyConfirmationChallenge` bound to `(orgId, userId, action)` and `confirm_text='CANCEL'`.
4. **Prompt Injection via Supplier/PO Notes:** Mitigated by `frameUntrustedText()` in tool outputs and strict React text-node rendering (zero `dangerouslySetInnerHTML`) in all 4 widgets.
