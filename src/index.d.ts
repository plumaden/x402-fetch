export const X402_VERSION: 2;
export const NOTE_PREFIX: "x402-payment-v2:";
export const NATIVE_ASSET: "0";

export interface ResourceInfo {
  url: string;
  description?: string;
  mimeType?: string;
}

export interface PaymentRequirement {
  scheme: string;
  network: string;
  amount: string;
  payTo: string;
  asset: string;
  maxTimeoutSeconds?: number;
  extra?: { resourceBinding?: string; [key: string]: unknown };
}

export interface PaymentRequired {
  x402Version: 2;
  error?: string;
  resource?: ResourceInfo;
  accepts: PaymentRequirement[];
}

export interface SettlementResponse {
  success: boolean;
  transaction: string;
  network: string;
  payer: string;
  errorReason?: string;
}

export interface Account {
  addr: unknown;
  sk: Uint8Array;
}

export type AmountCaps = Record<string, bigint | number | string>;

export class PaymentRefusedError extends Error {
  code: "unsupported_challenge" | "network_mismatch" | "over_cap" | "untrusted_pay_to";
}

export function decodePaymentRequired(headerValue: string): PaymentRequired;
export function decodePaymentResponse(headerValue: string): SettlementResponse;
export function networkForGenesisHash(genesisHash: Uint8Array | string): string;
export function bindingNote(requirement: PaymentRequirement): Uint8Array | null;
export function selectRequirement(
  paymentRequired: PaymentRequired,
  options: { network: string; maxAmount: AmountCaps; preferAssets?: string[] },
): PaymentRequirement;
export function createPaymentSignature(args: {
  paymentRequired: PaymentRequired;
  requirement: PaymentRequirement;
  account: Account;
  suggestedParams: object;
}): { header: string; txId: string };

export interface PaidResponse extends Response {
  txId?: string;
  paymentResponse?: SettlementResponse;
  plumadenReceipt?: { txId?: string; accessToken?: string; [key: string]: unknown };
}

export function wrapFetchWithPlumadenPayment(options: {
  account: Account;
  algod: { getTransactionParams(): { do(): Promise<object> } };
  maxAmount: AmountCaps;
  preferAssets?: string[];
  trustedPayTo?: string[];
  fetch?: typeof fetch;
  onPayment?: (event: { txId: string; requirement: PaymentRequirement }) => void;
}): (input: RequestInfo | URL, init?: RequestInit) => Promise<PaidResponse>;
