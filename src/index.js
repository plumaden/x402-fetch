// x402 v2 payments for Plumaden from JavaScript agents.
//
// Standard x402 clients sign an Algorand payment of the right amount to the
// right address, but don't write Plumaden's binding into the note. Plumaden requires
// the note to name the resource being bought ("resource binding"), so a stock
// client's payment is refused with `missing_resource_binding`. This module is a
// drop-in fetch wrapper that pays exactly like a stock v2 client and writes
// that note. It has no Plumaden-specific network calls: everything it needs
// comes from the 402's PAYMENT-REQUIRED header.

import algosdk from "algosdk";

export const X402_VERSION = 2;
export const NOTE_PREFIX = "x402-payment-v2:";
export const NATIVE_ASSET = "0";

const PAYMENT_REQUIRED_HEADER = "PAYMENT-REQUIRED";
const PAYMENT_SIGNATURE_HEADER = "PAYMENT-SIGNATURE";
const PAYMENT_RESPONSE_HEADER = "PAYMENT-RESPONSE";
const LEGACY_RESPONSE_HEADER = "X-Payment-Response";

/** Raised instead of paying whenever a payment would break the caller's limits. */
export class PaymentRefusedError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PaymentRefusedError";
    this.code = code;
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
  const paymentRequired = base64ToJson(headerValue);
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
  return `algorand:${hash}`;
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
  const offered = paymentRequired.accepts.filter(
    (entry) => entry.scheme === "exact" && entry.network === network,
  );
  if (offered.length === 0) {
    throw new PaymentRefusedError(
      "network_mismatch",
      `No "exact" payment option on ${network}; offered: ` +
        paymentRequired.accepts.map((entry) => `${entry.scheme}@${entry.network}`).join(", "),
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

/**
 * Sign a payment for one option and build the PAYMENT-SIGNATURE header value.
 *
 * @param {object} args
 * @param {object} args.paymentRequired decoded PAYMENT-REQUIRED
 * @param {object} args.requirement the chosen `accepts` entry
 * @param {{addr: unknown, sk: Uint8Array}} args.account signer
 * @param {object} args.suggestedParams algod suggested params (v3 shape)
 * @returns {{header: string, txId: string}}
 */
export function createPaymentSignature({ paymentRequired, requirement, account, suggestedParams }) {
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

/**
 * Wrap fetch so an x402 402 from Plumaden is paid (within caps) and retried.
 *
 * Signs at most one transaction per call. The paid retry carries an
 * Idempotency-Key; if it fails on the network, the identical signed request
 * is re-sent once, which the server settles at most once.
 *
 * @param {object} options
 * @param {{addr: unknown, sk: Uint8Array}} options.account buyer account
 * @param {{getTransactionParams: () => {do: () => Promise<object>}}} options.algod algod client
 * @param {Record<string, bigint|number|string>} options.maxAmount per-payment cap in base
 *   units, keyed by asset id ("0" = ALGO). Assets without a cap are never paid.
 * @param {string[]} [options.preferAssets] asset ids to prefer, in order
 * @param {string[]} [options.trustedPayTo] if set, refuse any other recipient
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
    });
    onPayment?.({ txId, requirement });

    const headers = new Headers(request.headers);
    headers.set(PAYMENT_SIGNATURE_HEADER, header);
    if (!headers.has("Idempotency-Key")) headers.set("Idempotency-Key", randomKey());
    const paid = new Request(request, { headers });

    let response;
    try {
      response = await baseFetch(paid.clone());
    } catch {
      try {
        response = await baseFetch(paid.clone()); // same signed txn + key: settles at most once
      } catch (error) {
        // The payment may have settled. Surface the txId so the caller can check
        // the chain or retry later with the same signed request, never re-sign.
        error.txId = txId;
        error.paymentSignature = header;
        throw error;
      }
    }
    response.txId = txId;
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
  };
}
