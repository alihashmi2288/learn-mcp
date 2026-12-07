export interface PolicyDocSeed {
  documentId: string;
  title: string;
  lines: string[];
}

export const PRODUCT_DESCRIPTIONS: Record<string, string> = {
  "prod-1": "Refined cooking oil 5 liter jerrycan for commercial kitchens, frying, and pantry staples.",
  "prod-2": "Aged basmati rice 10kg sack for wholesale grocers, restaurants, and grain distributors.",
  "prod-3": "Stone-milled wheat flour 20kg bag for bakeries, rotis, and staple food distributors.",
  "prod-4": "Loose-leaf green tea 500g pack for cafes, tea stalls, and beverage retailers.",
  "prod-5": "Refined white cane sugar 50kg sack for confectioners, bakeries, and bulk buyers.",
};

export const SHARED_POLICIES: PolicyDocSeed[] = [
  {
    documentId: "discounts.md",
    title: "Distributor Discount Policy",
    lines: [
      "Standard distributors may offer up to a 15% volume discount on orders above 50,000 PKR.",
      "New retail accounts qualify for a 10% introductory markdown on their first invoice only.",
      "Discounts above 15% require written approval from the regional sales manager.",
    ],
  },
  {
    documentId: "returns.md",
    title: "Returns and Refunds Policy",
    lines: [
      "Unopened dry goods may be returned within 14 days of delivery for a full refund.",
      "Opened food items or broken seals are non-refundable unless damaged in transit.",
      "Damaged shipments must be reported with photos within 48 hours of receipt for replacement.",
    ],
  },
  {
    documentId: "credit.md",
    title: "Credit and Payment Terms",
    lines: [
      "Approved accounts receive Net-30 payment terms up to a 250,000 PKR credit limit.",
      "Overdue invoices past 45 days trigger an automatic hold on new orders.",
    ],
  },
];

export const ENTERPRISE_POLICIES: PolicyDocSeed[] = [
  {
    documentId: "discounts.md",
    title: "Enterprise Discount Policy",
    lines: [
      "Enterprise accounts are capped at a maximum 5% discount without VP finance sign-off.",
      "New branch openings receive a 3% introductory rebate on their first bulk order.",
    ],
  },
  {
    documentId: "returns.md",
    title: "Enterprise Returns Policy",
    lines: [
      "Unopened pallets may be returned within 30 days with a 5% restocking fee.",
      "Opened or temperature-abused items cannot be returned or refunded.",
    ],
  },
  {
    documentId: "credit.md",
    title: "Enterprise Credit Terms",
    lines: [
      "Enterprise retail partners receive Net-60 invoice billing up to 2,000,000 PKR.",
    ],
  },
];
