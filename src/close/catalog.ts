import { BROKERAGE_CASES } from "./brokerage";
import { DONATION_CASES } from "./donations";
import { PAYROLL_CASES } from "./payroll";
import type { CloseCase } from "./types";

export const CLOSE_CASES: CloseCase[] = [...BROKERAGE_CASES, ...PAYROLL_CASES, ...DONATION_CASES];
