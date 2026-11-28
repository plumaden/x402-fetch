// Writes test/fixtures/nonascii-payment.json: a signed PAYMENT-SIGNATURE for a
// challenge whose resource description is non-ASCII (post titles often are).
// JSON.stringify writes raw UTF-8, so a port that escapes to \uXXXX signs a
// different header. Ports of this client (the Python helper in
// github.com/plumaden/research-agent) check against a copy of this file.
import { writeFileSync } from "node:fs";

import { createPaymentSignature } from "../src/index.js";
import { buyer, paymentRequired, suggestedParams } from "./helpers.js";

export const DESCRIPTION = "Access to: Café pricing — naïve “quotes” 日本";

export function buildNonAsciiFixture() {
  const challenge = paymentRequired();
  challenge.resource.description = DESCRIPTION;
  const { header, txId } = createPaymentSignature({
    paymentRequired: challenge,
    requirement: challenge.accepts[0],
    account: buyer,
    suggestedParams: suggestedParams(),
  });
  return { description: DESCRIPTION, header, txId };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const target = new URL("./fixtures/nonascii-payment.json", import.meta.url);
  writeFileSync(target, `${JSON.stringify(buildNonAsciiFixture(), null, 2)}\n`);
  console.log(`wrote ${target.pathname}`);
}
