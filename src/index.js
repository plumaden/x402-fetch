// x402 v2 payments for Plumaden from JavaScript agents.
//
// Standard x402 clients sign an Algorand payment of the right amount to the
// right address, but don't write Plumaden's binding into the note. This module is
// a drop-in fetch wrapper that pays exactly like a stock v2 client and writes a
// note that names the resource being bought ("resource binding"), so the payment
// can buy nothing else. It has no Plumaden-specific network calls: everything it
// needs comes from the 402's PAYMENT-REQUIRED header.

import algosdk from "algosdk";

export const X402_VERSION = 2;
export const NOTE_PREFIX = "x402-payment-v2:";
export const NATIVE_ASSET = "0";

const PAYMENT_REQUIRED_HEADER = "PAYMENT-REQUIRED";
const PAYMENT_SIGNATURE_HEADER = "PAYMENT-SIGNATURE";
const PAYMENT_RESPONSE_HEADER = "PAYMENT-RESPONSE";
const LEGACY_RESPONSE_HEADER = "X-Payment-Response";

// Algorand's all-zero address: a payment there is burned. Never pay it, whatever
// a challenge says (dev fixtures use it as a placeholder payout address).
export const ZERO_ADDRESS = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ";

// The highest fee, in microALGO, signed by default. Algorand's minimum is 1000;
// a higher suggested fee means congestion or a misbehaving algod.
export const DEFAULT_MAX_FEE = 10_000n;

// Algorand caps a transaction note at 1024 bytes.
const MAX_NOTE_BYTES = 1024;

// Server answers that mean "a payment may already be on-chain": never re-sign.
// Replay the same signed request (same Idempotency-Key) instead.
export const IN_DOUBT_CODES = Object.freeze([
  "payment_in_doubt",
  "purchase_in_flight",
  "idempotency_in_flight",
  "settlement_failed",
  "reconciliation_miss",
]);

const DIGITS = /^[0-9]+$/;

// Algorand's network id is its genesis hash, cut to the 32 characters CAIP-2 allows.
// Servers wrote the whole hash until the official x402 packages refused that.
const NETWORK_ID_HASH_LENGTH = 32;
const ALGORAND_NETWORK_ID = /^(algorand:[A-Za-z0-9+/]{32})(?:[A-Za-z0-9+/]{11}=)?$/;

/** Raised instead of paying whenever a payment would break the caller's limits. */
export class PaymentRefusedError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PaymentRefusedError";
    this.code = code;
  }
}

/**
 * A signed payment may have settled. Do not sign a replacement: pass this error
 * to `replayPayment` (same signed transaction, same Idempotency-Key, which the
 * server settles at most once), or look `txId` up on-chain.
 */
export class PaymentInDoubtError extends Error {
  constructor(message, { txId, paymentSignature, idempotencyKey, requirement, request, response, cause }) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "PaymentInDoubtError";
    this.txId = txId;
    this.paymentSignature = paymentSignature;
    this.idempotencyKey = idempotencyKey;
    this.requirement = requirement;
    this.request = request;
    this.response = response;
  }
}

function base64ToJson(value) {
  return JSON.parse(new TextDecoder().decode(algosdk.base64ToBytes(value)));
}

function jsonToBase64(value) {
  return algosdk.bytesToBase64(new TextEncoder().encode(JSON.stringify(value)));
}

/** Decode a PAYMENT-REQUIRED header into the v2 PaymentRequired object. */
export function decodePaymentRequired(headerValue) {
  let paymentRequired;
  try {
    paymentRequired = base64ToJson(headerValue);
  } catch {
    throw new PaymentRefusedError("unsupported_challenge", "PAYMENT-REQUIRED is not base64 JSON");
  }
  if (paymentRequired?.x402Version !== X402_VERSION || !Array.isArray(paymentRequired.accepts)) {
    throw new PaymentRefusedError(
      "unsupported_challenge",
      "PAYMENT-REQUIRED is not an x402 v2 PaymentRequired object",
    );
  }
  return paymentRequired;
}

/** Decode a PAYMENT-RESPONSE header (spec SettlementResponse). */
export function decodePaymentResponse(headerValue) {
  return base64ToJson(headerValue);
}

/** CAIP-2 network id for an algod genesis hash. */
export function networkForGenesisHash(genesisHash) {
  const hash = typeof genesisHash === "string" ? genesisHash : algosdk.bytesToBase64(genesisHash);
  return `algorand:${hash.slice(0, NETWORK_ID_HASH_LENGTH)}`;
}

/** Whether two network ids mean the same network, cut or whole. */
function sameNetwork(a, b) {
  const cut = (id) => ALGORAND_NETWORK_ID.exec(id)?.[1] ?? id;
  return cut(a) === cut(b);
}

/**
 * The transaction note Plumaden requires for this payment option:
 * `x402-payment-v2:` + `extra.resourceBinding`. Returns null when the option
 * carries no binding (a non-Plumaden x402 server).
 */
export function bindingNote(requirement) {
  const binding = requirement?.extra?.resourceBinding;
  if (typeof binding !== "string" || binding === "") return null;
  return new TextEncoder().encode(NOTE_PREFIX + binding);
}

/**
 * Pick the payment option to pay: the first entry of `preferAssets` offered on
 * the right network within its cap, otherwise the first affordable option.
 * Throws PaymentRefusedError when nothing fits the caps.
 */
export function selectRequirement(paymentRequired, { network, maxAmount, preferAssets = [] }) {
  // The challenge is untrusted input: an entry this client cannot read safely
  // is treated as not offered, so a malformed 402 becomes a refusal.
  const entries = paymentRequired.accepts.filter(wellFormed);
  if (entries.length === 0) {
    throw new PaymentRefusedError(
      "unsupported_challenge",
      "PAYMENT-REQUIRED offers no well-formed payment option",
    );
  }
  const offered = entries.filter(
    (entry) => entry.scheme === "exact" && sameNetwork(entry.network, network),
  );
  if (offered.length === 0) {
    throw new PaymentRefusedError(
      "network_mismatch",
      `No "exact" payment option on ${network}; offered: ` +
        entries.map((entry) => `${entry.scheme}@${entry.network}`).join(", "),
    );
  }
  const affordable = offered.filter((entry) => {
    const cap = maxAmount[String(entry.asset)];
    return cap !== undefined && BigInt(entry.amount) <= BigInt(cap);
  });
  if (affordable.length === 0) {
    throw new PaymentRefusedError(
      "over_cap",
      "Every payment option exceeds maxAmount (or its asset has no cap): " +
        offered.map((entry) => `${entry.amount} of asset ${entry.asset}`).join(", "),
    );
  }
  for (const asset of preferAssets) {
    const match = affordable.find((entry) => String(entry.asset) === String(asset));
    if (match) return match;
  }
  return affordable[0];
}

/** An `accepts` entry with the string fields, address and whole-number amounts we read. */
function wellFormed(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
  for (const key of ["scheme", "network", "payTo"]) {
    if (typeof entry[key] !== "string" || entry[key] === "") return false;
  }
  if (!algosdk.isValidAddress(entry.payTo)) return false;
  const { amount, asset } = entry;
  if (typeof amount !== "string" && typeof amount !== "number") return false;
  if (!DIGITS.test(String(amount)) || !DIGITS.test(String(asset))) return false;
  const { extra } = entry;
  if (extra !== undefined && extra !== null && (typeof extra !== "object" || Array.isArray(extra))) {
    return false;
  }
  const note = bindingNote(entry);
  return note === null || note.length <= MAX_NOTE_BYTES;
}

/**
 * Sign a payment for one option and build the PAYMENT-SIGNATURE header value.
 *
 * @param {object} args
 * @param {object} args.paymentRequired decoded PAYMENT-REQUIRED
 * @param {object} args.requirement the chosen `accepts` entry
 * @param {{addr: unknown, sk: Uint8Array}} args.account signer
 * @param {object} args.suggestedParams algod suggested params (v3 shape)
 * @param {bigint|number} [args.maxFee] highest fee to sign, in microALGO
 * @returns {{header: string, txId: string}}
 */
export function createPaymentSignature({
  paymentRequired,
  requirement,
  account,
  suggestedParams,
  maxFee = DEFAULT_MAX_FEE,
}) {
  if (requirement.payTo === ZERO_ADDRESS) {
    throw new PaymentRefusedError("zero_address", "Refusing to pay the zero address");
  }
  const note = bindingNote(requirement);
  const common = {
    sender: account.addr,
    receiver: requirement.payTo,
    amount: BigInt(requirement.amount),
    suggestedParams,
    ...(note ? { note } : {}),
  };
  const txn =
    String(requirement.asset) === NATIVE_ASSET
      ? algosdk.makePaymentTxnWithSuggestedParamsFromObject(common)
      : algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
          ...common,
          assetIndex: BigInt(requirement.asset),
        });
  if (txn.fee > BigInt(maxFee)) {
    throw new PaymentRefusedError(
      "fee_over_cap",
      `Refusing to sign: fee ${txn.fee} microALGO exceeds maxFee ${maxFee}`,
    );
  }
  const signed = txn.signTxn(account.sk);
  const body = {
    x402Version: X402_VERSION,
    scheme: requirement.scheme,
    network: requirement.network,
    ...(paymentRequired.resource ? { resource: paymentRequired.resource } : {}),
    accepted: requirement,
    payload: { paymentIndex: 0, paymentGroup: [algosdk.bytesToBase64(signed)] },
  };
  return { header: jsonToBase64(body), txId: txn.txID() };
}

function randomKey() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

async function errorCode(response) {
  if (response.status < 400) return null;
  try {
    const body = await response.clone().json();
    const code = body?.code ?? body?.errorCode;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/**
 * Send (or re-send) one signed payment. Throws PaymentInDoubtError when the
 * payment may have settled but the answer does not prove it either way.
 */
async function sendSigned(baseFetch, pending) {
  let response;
  try {
    response = await baseFetch(pending.request.clone());
  } catch {
    try {
      response = await baseFetch(pending.request.clone()); // same signed txn + key: settles at most once
    } catch (error) {
      throw new PaymentInDoubtError(`network error after signing: ${error?.message ?? error}`, {
        ...pending,
        cause: error,
      });
    }
  }
  const code = await errorCode(response);
  if (IN_DOUBT_CODES.includes(code) || response.status >= 500) {
    throw new PaymentInDoubtError(`server reported ${code ?? response.status}`, {
      ...pending,
      response,
    });
  }
  response.txId = pending.txId;
  response.paymentSignature = pending.paymentSignature;
  response.idempotencyKey = pending.idempotencyKey;
  const settlement = response.headers.get(PAYMENT_RESPONSE_HEADER);
  if (settlement) {
    try {
      response.paymentResponse = decodePaymentResponse(settlement);
    } catch {
      response.paymentResponse = undefined;
    }
  }
  const receipt = response.headers.get(LEGACY_RESPONSE_HEADER);
  if (receipt) {
    try {
      // Plumaden's receipt; accessToken re-opens the post later via X-Payment-Receipt.
      response.plumadenReceipt = JSON.parse(receipt);
    } catch {
      response.plumadenReceipt = undefined;
    }
  }
  return response;
}

/**
 * Re-send the exact signed request a PaymentInDoubtError carries. This is the
 * only safe answer to that error: nothing is signed, and the server settles a
 * given signed transaction and Idempotency-Key at most once.
 *
 * @param {PaymentInDoubtError} error
 * @param {{fetch?: typeof fetch}} [options]
 */
export async function replayPayment(error, { fetch: baseFetch = globalThis.fetch } = {}) {
  if (!(error instanceof PaymentInDoubtError) || !error.request) {
    throw new TypeError("replayPayment needs the PaymentInDoubtError of a paid request");
  }
  const { txId, paymentSignature, idempotencyKey, requirement, request } = error;
  return sendSigned(baseFetch, { txId, paymentSignature, idempotencyKey, requirement, request });
}

/**
 * Wrap fetch so an x402 402 from Plumaden is paid (within caps) and retried.
 *
 * Signs at most one transaction per call. The paid retry carries an
 * Idempotency-Key; if it fails on the network, the identical signed request
 * is re-sent once, which the server settles at most once. When the outcome is
 * still unknown (network failure, a 5xx, or an in-doubt answer such as
 * `payment_in_doubt`), PaymentInDoubtError is thrown: replay it with
 * `replayPayment`, never pay again.
 *
 * The challenge is only paid when it came from the origin that was requested,
 * and the signed payment is only sent there: a cross-origin redirect is refused.
 *
 * @param {object} options
 * @param {{addr: unknown, sk: Uint8Array}} options.account buyer account
 * @param {{getTransactionParams: () => {do: () => Promise<object>}}} options.algod algod client
 * @param {Record<string, bigint|number|string>} options.maxAmount per-payment cap in base
 *   units, keyed by asset id ("0" = ALGO). Assets without a cap are never paid.
 * @param {string[]} [options.preferAssets] asset ids to prefer, in order
 * @param {string[]} [options.trustedPayTo] if set, refuse any other recipient
 * @param {bigint|number} [options.maxFee] highest fee to sign, in microALGO (default 10000)
 * @param {typeof fetch} [options.fetch]
 * @param {(event: object) => void} [options.onPayment] called with {txId, requirement}
 */
export function wrapFetchWithPlumadenPayment(options) {
  const {
    account,
    algod,
    maxAmount,
    preferAssets = [],
    trustedPayTo,
    maxFee = DEFAULT_MAX_FEE,
    fetch: baseFetch = globalThis.fetch,
    onPayment,
  } = options ?? {};
  if (!account?.sk || !account?.addr) throw new TypeError("account {addr, sk} is required");
  if (!algod?.getTransactionParams) throw new TypeError("algod client is required");
  if (!maxAmount || Object.keys(maxAmount).length === 0) {
    throw new TypeError("maxAmount is required: a per-payment cap per asset id");
  }

  return async function fetchWithPayment(input, init = {}) {
    const request = new Request(input, init);
    const first = await baseFetch(request.clone());
    if (first.status !== 402) return first;

    const challenge = first.headers.get(PAYMENT_REQUIRED_HEADER);
    if (!challenge) return first; // not an x402 v2 challenge; leave it to the caller

    // fetch follows redirects, so the 402 may come from another site. Paying it
    // would pay whoever the redirect chose and hand them the signed payment.
    const target = first.url || request.url;
    if (originOf(target) !== originOf(request.url)) {
      throw new PaymentRefusedError(
        "cross_origin_challenge",
        `Refusing to pay a 402 from ${originOf(target)}: ${originOf(request.url)} was requested`,
      );
    }
    // Free the 402's connection before the paid request.
    await first.body?.cancel().catch(() => {});

    const paymentRequired = decodePaymentRequired(challenge);
    const suggestedParams = await algod.getTransactionParams().do();
    const network = networkForGenesisHash(suggestedParams.genesisHash);
    const requirement = selectRequirement(paymentRequired, { network, maxAmount, preferAssets });
    if (trustedPayTo && !trustedPayTo.includes(requirement.payTo)) {
      throw new PaymentRefusedError(
        "untrusted_pay_to",
        `Refusing to pay ${requirement.payTo}: not in trustedPayTo`,
      );
    }

    const { header, txId } = createPaymentSignature({
      paymentRequired,
      requirement,
      account,
      suggestedParams,
      maxFee,
    });
    onPayment?.({ txId, requirement });

    const headers = new Headers(request.headers);
    headers.set(PAYMENT_SIGNATURE_HEADER, header);
    if (!headers.has("Idempotency-Key")) headers.set("Idempotency-Key", randomKey());
    // Sent to the URL that issued the challenge, and never redirected: a
    // redirect would carry the signed payment to wherever it points.
    const paid = new Request(target, {
      method: request.method,
      headers,
      body: request.body,
      ...(request.body ? { duplex: "half" } : {}),
      credentials: request.credentials,
      signal: request.signal,
      redirect: "error",
    });

    return sendSigned(baseFetch, {
      txId,
      paymentSignature: header,
      idempotencyKey: headers.get("Idempotency-Key"),
      requirement,
      request: paid,
    });
  };
}
