import type { Account, Citation } from "../types";

/** The fictional client. Every company, vendor, and number in this repo is made up. */
export const CLIENT = "Tidewater Supply Co. (fictional)";

export const CHART: Account[] = [
  { code: "1010", name: "Operating Cash", type: "asset" },
  { code: "1250", name: "Processor Receivable - Paylane", type: "asset" },
  { code: "1300", name: "Prepaid Expenses", type: "asset" },
  { code: "2000", name: "Accounts Payable", type: "liability" },
  { code: "4000", name: "Sales Revenue", type: "revenue" },
  { code: "4090", name: "Sales Refunds", type: "revenue" },
  { code: "6100", name: "Insurance Expense", type: "expense" },
  { code: "6110", name: "Rent Expense", type: "expense" },
  { code: "6120", name: "Software Subscriptions", type: "expense" },
  { code: "6130", name: "Marketing and Advertising", type: "expense" },
  { code: "6140", name: "Professional Fees", type: "expense" },
  { code: "6150", name: "Equipment Maintenance", type: "expense" },
  { code: "6200", name: "Merchant Processing Fees", type: "expense" },
  { code: "6250", name: "Chargeback Losses", type: "expense" },
];

/** Vendor -> expense account, as written in the prepaid procedure. */
export const VENDOR_MAP: Record<string, string> = {
  "Northgate Mutual Insurance": "6100",
  "Calloway Properties LLC": "6110",
  "Brightledger Software": "6120",
  "Meridian Trade Shows": "6130",
  "Ironwood Equipment Services": "6150",
};

const OPENSTAX = "OpenStax, Principles of Accounting, Volume 1: Financial Accounting (Franklin, Graybeal, Cooper)";

export const CITE = {
  prepaidInsurance: {
    title: OPENSTAX,
    section: "4.2, Prepaid Expenses: $4,500 insurance policy covering six months",
    url: "https://openstax.org/books/principles-financial-accounting/pages/4-2-discuss-the-adjustment-process-and-illustrate-common-types-of-adjusting-entries",
  },
  prepaidRent: {
    title: OPENSTAX,
    section: "4.2, Prepaid Expenses: $8,000 paid in advance for four months of rent",
    url: "https://openstax.org/books/principles-financial-accounting/pages/4-2-discuss-the-adjustment-process-and-illustrate-common-types-of-adjusting-entries",
  },
  cardFee: {
    title: OPENSTAX,
    section: "9.1, Short-Term Revenue Recognition Examples: $300 canoe sale with a 5 percent card fee",
    url: "https://openstax.org/books/principles-financial-accounting/pages/9-1-explain-the-revenue-recognition-principle-and-how-it-relates-to-current-and-future-sales-and-purchase-transactions",
  },
  payoutTiming: {
    title: "Stripe documentation, Payout reconciliation report",
    section: "Payout effective date versus bank arrival date (July 31 / August 1 example)",
    url: "https://docs.stripe.com/reports/payout-reconciliation",
  },
} satisfies Record<string, Citation>;
