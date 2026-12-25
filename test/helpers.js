import algosdk from "algosdk";

export const TESTNET_GENESIS = "SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=";
// The whole hash, as servers wrote it until the end of 2026, and the id CAIP-2 allows.
export const TESTNET = `algorand:${TESTNET_GENESIS}`;
export const TESTNET_CAIP2 = "algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe";
export const MAINNET_CAIP2 = "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73k";
export const USDC_TESTNET = "10458941";
export const BINDING = "0123456789abcdef0123456789abcdef";

// Deterministic keys (ed25519 signatures are deterministic), so the fixture is stable.
export const buyer = algosdk.mnemonicToSecretKey(
  algosdk.mnemonicFromSeed(new Uint8Array(32).fill(7)),
);
export const seller = String(
  algosdk.mnemonicToSecretKey(algosdk.mnemonicFromSeed(new Uint8Array(32).fill(9))).addr,
);

export function suggestedParams() {
  return {
    fee: 0n,
    minFee: 1000n,
    flatFee: false,
    firstValid: 50_000_000n,
    lastValid: 50_001_000n,
    genesisID: "testnet-v1.0",
    genesisHash: algosdk.base64ToBytes(TESTNET_GENESIS),
  };
}

export function paymentRequired(overrides = {}) {
  return {
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: "https://plumaden.example/api/v1/posts/premium/",
      description: "Access to: Premium",
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: TESTNET,
        amount: "5000000",
        payTo: seller,
        asset: "0",
        maxTimeoutSeconds: 60,
        extra: { resourceBinding: BINDING },
      },
      {
        scheme: "exact",
        network: TESTNET,
        amount: "1500000",
        payTo: seller,
        asset: USDC_TESTNET,
        maxTimeoutSeconds: 60,
        extra: { resourceBinding: BINDING },
      },
    ],
    ...overrides,
  };
}

export function toHeader(value) {
  return algosdk.bytesToBase64(new TextEncoder().encode(JSON.stringify(value)));
}

export function fromHeader(value) {
  return JSON.parse(new TextDecoder().decode(algosdk.base64ToBytes(value)));
}

export function fakeAlgod() {
  return { getTransactionParams: () => ({ do: async () => suggestedParams() }) };
}
