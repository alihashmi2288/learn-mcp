import { ensureOrgSeeded } from "./db";
import { resolveTenantContext, type TenantContext, type TenantEnvelope } from "./tenant";
import { routeTenant } from "./tenant-router";

export const MAX_CSV_CHARS = 50_000;
export const MAX_CSV_ROWS = 500;
export const IMPORT_BATCH_SIZE = 50;

const VALID_STATUSES = new Set([
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
]);

export interface ImportRowPayload {
  rowNumber: number;
  customer_id: string;
  product_id: string;
  quantity: string;
  order_date?: string;
  status?: string;
}

export interface ImportBatchMessagePayload {
  importId: string;
  rows: ImportRowPayload[];
}

export type ImportQueueMessage = TenantEnvelope<ImportBatchMessagePayload>;

export class CsvValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvValidationError";
  }
}

function splitCsvLine(line: string): string[] {
  return line.split(",").map((cell) => cell.trim());
}

function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseImportCsv(csv: string): ImportRowPayload[] {
  if (csv.length > MAX_CSV_CHARS) {
    throw new CsvValidationError(
      `CSV exceeds the ${MAX_CSV_CHARS.toLocaleString()} character limit for inline tool calls. Split the file into smaller chunks (direct R2 pre-signed uploads will remove this limit once clients support MCP File Uploads).`
    );
  }

  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    throw new CsvValidationError(
      "CSV must include a header row (customer_id,product_id,quantity[,order_date,status]) and at least one data row."
    );
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const customerIdx = headers.indexOf("customer_id");
  const productIdx = headers.indexOf("product_id");
  const quantityIdx = headers.indexOf("quantity");
  const dateIdx = headers.indexOf("order_date");
  const statusIdx = headers.indexOf("status");

  if (customerIdx === -1 || productIdx === -1 || quantityIdx === -1) {
    throw new CsvValidationError(
      "CSV header must contain required columns: customer_id, product_id, quantity (optional: order_date, status)."
    );
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_CSV_ROWS) {
    throw new CsvValidationError(
      `CSV contains ${dataLines.length} rows, exceeding the maximum of ${MAX_CSV_ROWS} rows per import.`
    );
  }

  return dataLines.map((line, i) => {
    const cols = splitCsvLine(line);
    return {
      rowNumber: i + 1,
      customer_id: cols[customerIdx] ?? "",
      product_id: cols[productIdx] ?? "",
      quantity: cols[quantityIdx] ?? "",
      order_date: dateIdx >= 0 && cols[dateIdx] ? cols[dateIdx] : undefined,
      status: statusIdx >= 0 && cols[statusIdx] ? cols[statusIdx] : undefined,
    };
  });
}

async function resolveOrgRouting(
  env: Env,
  orgId: string
): Promise<Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding">> {
  const row = await env.AUTH_DB.prepare(
    `SELECT tier, hyperdrive_binding AS hyperdriveBinding FROM tenants WHERE org_id = ? LIMIT 1`
  )
    .bind(orgId)
    .first<{ tier: "shared" | "dedicated"; hyperdriveBinding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE" }>();

  return {
    orgId,
    tier: row?.tier ?? "shared",
    hyperdriveBinding: row?.hyperdriveBinding ?? "HYPERDRIVE",
  };
}

export async function processImportBatch(
  env: Env,
  batch: MessageBatch<ImportQueueMessage>
): Promise<void> {
  if (batch.queue.endsWith("-dlq")) {
    await processImportDlqBatch(env, batch);
    return;
  }

  for (const msg of batch.messages) {
    const envelope = msg.body;
    const { orgId, userId, payload } = envelope;
    const { importId, rows } = payload;

    try {
      // Re-check authority at run time: user must still be a member of orgId
      const liveCtx = await resolveTenantContext(env.AUTH_DB, userId, orgId);
      if (!liveCtx) {
        const orgRouting = await resolveOrgRouting(env, orgId);
        await routeTenant(env, orgRouting, async (client) => {
          await client.query(
            `UPDATE imports
             SET status = 'refused',
                 refused_reason = 'User is no longer an active member of this company.',
                 updated_at = NOW()
             WHERE org_id = $1 AND import_id = $2`,
            [orgId, importId]
          );
        });
        msg.ack();
        continue;
      }

      await routeTenant(env, liveCtx, async (client) => {
        await ensureOrgSeeded(client, orgId);

        const impRes = await client.query<{ status: string }>(
          `SELECT status FROM imports WHERE org_id = $1 AND import_id = $2`,
          [orgId, importId]
        );
        if (impRes.rowCount === 0 || impRes.rows[0].status === "refused") {
          return;
        }

        const subRes = await client.query<{ status: string }>(
          `SELECT status FROM company_subscriptions WHERE org_id = $1`,
          [orgId]
        );
        if (subRes.rows[0]?.status === "canceled") {
          await client.query(
            `UPDATE imports
             SET status = 'refused',
                 refused_reason = 'Subscription canceled: import stopped at runtime plan check.',
                 updated_at = NOW()
             WHERE org_id = $1 AND import_id = $2`,
            [orgId, importId]
          );
          return;
        }

        let processedDelta = 0;
        let failedDelta = 0;

        for (const row of rows) {
          let errorReason: string | null = null;
          const qty = Number(row.quantity);
          const effectiveDate = row.order_date ?? new Date().toISOString().slice(0, 10);
          const effectiveStatus = row.status ?? "confirmed";

          if (!row.customer_id) {
            errorReason = "Missing customer_id";
          } else if (!row.product_id) {
            errorReason = "Missing product_id";
          } else if (!Number.isInteger(qty) || qty < 1 || qty > 10000) {
            errorReason = `Invalid quantity '${row.quantity}' (must be integer 1-10000)`;
          } else if (row.order_date && !isValidCalendarDate(row.order_date)) {
            errorReason = `Invalid order_date '${row.order_date}' (must be valid YYYY-MM-DD)`;
          } else if (row.status && !VALID_STATUSES.has(row.status)) {
            errorReason = `Invalid status '${row.status}'`;
          }

          let unitPrice: string | null = null;
          if (!errorReason) {
            const custRes = await client.query(
              `SELECT 1 FROM customers WHERE org_id = $1 AND customer_id = $2`,
              [orgId, row.customer_id]
            );
            if (custRes.rowCount === 0) {
              errorReason = `Unknown customer_id '${row.customer_id}'`;
            } else {
              const prodRes = await client.query<{ current_price: string }>(
                `SELECT current_price::text FROM products WHERE org_id = $1 AND product_id = $2`,
                [orgId, row.product_id]
              );
              if (prodRes.rowCount === 0) {
                errorReason = `Unknown product_id '${row.product_id}'`;
              } else {
                unitPrice = prodRes.rows[0].current_price;
              }
            }
          }

          if (errorReason) {
            const failInsert = await client.query(
              `INSERT INTO import_rows (org_id, import_id, row_number, status, error_reason)
               VALUES ($1, $2, $3, 'failed', $4)
               ON CONFLICT (org_id, import_id, row_number) DO NOTHING
               RETURNING row_number`,
              [orgId, importId, row.rowNumber, errorReason]
            );
            if ((failInsert.rowCount ?? 0) > 0) {
              failedDelta++;
            }
            continue;
          }

          const orderId = `IMP-${importId.slice(0, 8)}-R${row.rowNumber}`;
          const rowInsert = await client.query(
            `INSERT INTO import_rows (org_id, import_id, row_number, status, order_id)
             VALUES ($1, $2, $3, 'inserted', $4)
             ON CONFLICT (org_id, import_id, row_number) DO NOTHING
             RETURNING row_number`,
            [orgId, importId, row.rowNumber, orderId]
          );

          if ((rowInsert.rowCount ?? 0) > 0) {
            await client.query(
              `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
               VALUES ($1, $2, $3, $4::date, $5)
               ON CONFLICT (org_id, order_id) DO NOTHING`,
              [orgId, orderId, row.customer_id, effectiveDate, effectiveStatus]
            );
            await client.query(
              `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
               VALUES ($1, $2, $3, $4, $5)`,
              [orgId, orderId, row.product_id, qty, unitPrice]
            );
            processedDelta++;
          }
        }

        await client.query(
          `UPDATE imports
           SET processed_rows = processed_rows + $3,
               failed_rows = failed_rows + $4,
               status = CASE
                 WHEN status = 'refused' THEN 'refused'
                 WHEN processed_rows + $3 + failed_rows + $4 >= total_rows THEN
                   CASE WHEN failed_rows + $4 > 0 THEN 'completed_with_errors' ELSE 'completed' END
                 ELSE 'processing'
               END,
               updated_at = NOW()
           WHERE org_id = $1 AND import_id = $2`,
          [orgId, importId, processedDelta, failedDelta]
        );
      });

      msg.ack();
    } catch (err) {
      console.error(`Import batch error for ${importId}:`, err);
      msg.retry();
    }
  }
}

export async function processImportDlqBatch(
  env: Env,
  batch: MessageBatch<ImportQueueMessage>
): Promise<void> {
  for (const msg of batch.messages) {
    const { orgId, payload } = msg.body;
    const { importId, rows } = payload;

    try {
      const orgRouting = await resolveOrgRouting(env, orgId);
      await routeTenant(env, orgRouting, async (client) => {
        let failedDelta = 0;
        for (const row of rows) {
          const res = await client.query(
            `INSERT INTO import_rows (org_id, import_id, row_number, status, error_reason)
             VALUES ($1, $2, $3, 'failed', 'Message exhausted queue retries and moved to dead-letter queue.')
             ON CONFLICT (org_id, import_id, row_number) DO NOTHING
             RETURNING row_number`,
            [orgId, importId, row.rowNumber]
          );
          if ((res.rowCount ?? 0) > 0) {
            failedDelta++;
          }
        }

        if (failedDelta > 0) {
          await client.query(
            `UPDATE imports
             SET failed_rows = failed_rows + $3,
                 status = CASE
                   WHEN status = 'refused' THEN 'refused'
                   WHEN processed_rows + failed_rows + $3 >= total_rows THEN 'completed_with_errors'
                   ELSE 'processing'
                 END,
                 updated_at = NOW()
             WHERE org_id = $1 AND import_id = $2`,
            [orgId, importId, failedDelta]
          );
        }
      });
      msg.ack();
    } catch (err) {
      console.error(`DLQ batch error for ${importId}:`, err);
      msg.ack();
    }
  }
}
