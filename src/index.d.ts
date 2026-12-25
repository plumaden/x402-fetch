export const X402_VERSION: 2;
export const NOTE_PREFIX: "x402-payment-v2:";
export const NATIVE_ASSET: "0";
export const ZERO_ADDRESS: string;
export const DEFAULT_MAX_FEE: bigint;
export const IN_DOUBT_CODES: readonly string[];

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

export type PaymentRefusedCode =
  | "unsupported_challenge"
  | "network_mismatch"
  | "over_cap"
  | "untrusted_pay_to"
  | "zero_address"
  | "fee_over_cap"
  | "cross_origin_challenge";

/** Thrown instead of paying. Nothing was signed, so nothing can have been charged. */
export class PaymentRefusedError extends Error {
  constructor(code: PaymentRefusedCode, message?: string);
  code: PaymentRefusedCode;
}

/**
 * A signed payment may have settled. Never sign a replacement: pass this error
 * to `replayPayment`, or look `txId` up on-chain.
 */
export class PaymentInDoubtError extends Error {
  constructor(
    message: string,
    details: {
      txId: string;
      paymentSignature: string;
      idempotencyKey: string;
      requirement?: PaymentRequirement;
      request?: Request;
      response?: Response;
      cause?: unknown;
    },
  );
  txId: string;
  paymentSignature: string;
  idempotencyKey: string;
  requirement?: PaymentRequirement;
  /** The signed request; `replayPayment` re-sends it. */
  request?: Request;
  /** The server's answer, when there was one (a 5xx or an in-doubt code). */
  response?: Response;
}

export function decodePaymentRequired(headerValue: string): PaymentRequired;
export function decodePaymentResponse(headerValue: string): SettlementResponse;
/** `algorand:` and the first 32 characters of the genesis hash, as CAIP-2 has it. */
export function networkForGenesisHash(genesisHash: Uint8Array | string): string;
export function bindingNote(requirement: PaymentRequirement): Uint8Array | null;
/** `network` may be the CAIP-2 id or, as older servers write it, the whole genesis hash. */
export function selectRequirement(
  paymentRequired: PaymentRequired,
  options: { network: string; maxAmount: AmountCaps; preferAssets?: string[] },
): PaymentRequirement;
export function createPaymentSignature(args: {
  paymentRequired: PaymentRequired;
  requirement: PaymentRequirement;
  account: Account;
  suggestedParams: object;
  maxFee?: bigint | number;
}): { header: string; txId: string };

export interface PaidResponse extends Response {
  txId?: string;
  paymentSignature?: string;
  idempotencyKey?: string;
  paymentResponse?: SettlementResponse;
  plumadenReceipt?: { txId?: string; accessToken?: string; [key: string]: unknown };
}

export function wrapFetchWithPlumadenPayment(options: {
  account: Account;
  algod: { getTransactionParams(): { do(): Promise<object> } };
  maxAmount: AmountCaps;
  preferAssets?: string[];
  trustedPayTo?: string[];
  maxFee?: bigint | number;
  fetch?: typeof fetch;
  onPayment?: (event: { txId: string; requirement: PaymentRequirement }) => void;
}): (input: RequestInfo | URL, init?: RequestInit) => Promise<PaidResponse>;

export function replayPayment(
  error: PaymentInDoubtError,
  options?: { fetch?: typeof fetch },
): Promise<PaidResponse>;
