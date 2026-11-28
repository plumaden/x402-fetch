// Writes test/fixtures/signed-payment.json: a real signed PAYMENT-SIGNATURE from
// this package, which Plumaden's Python verifier test replays
// (plumaden/apps/api/tests/test_x402_js_client_interop.py).
import { writeFileSync } from "node:fs";

import { createPaymentSignature } from "../src/index.js";
import { buyer, paymentRequired, seller, suggestedParams, BINDING } from "./helpers.js";

export function buildFixture() {
  const challenge = paymentRequired();
  const requirement = challenge.accepts[0];
  const { header, txId } = createPaymentSignature({
    paymentRequired: challenge,
    requirement,
    account: buyer,
    suggestedParams: suggestedParams(),
  });
  return {
    header,
    txId,
    payTo: seller,
    payer: String(buyer.addr),
    amount: requirement.amount,
    asset: "ALGO",
    network: "testnet",
    resourceBinding: BINDING,
    resourceUrl: challenge.resource.url,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const target = new URL("./fixtures/signed-payment.json", import.meta.url);
  writeFileSync(target, `${JSON.stringify(buildFixture(), null, 2)}\n`);
  console.log(`wrote ${target.pathname}`);
}
