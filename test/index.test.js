import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import algosdk from "algosdk";

import {
  PaymentInDoubtError,
  PaymentRefusedError,
  ZERO_ADDRESS,
  bindingNote,
  createPaymentSignature,
  decodePaymentRequired,
  networkForGenesisHash,
  replayPayment,
  selectRequirement,
  wrapFetchWithPlumadenPayment,
} from "../src/index.js";
import {
  BINDING,
  MAINNET_CAIP2,
  TESTNET,
  TESTNET_CAIP2,
  TESTNET_GENESIS,
  USDC_TESTNET,
  buyer,
  fakeAlgod,
  fromHeader,
  paymentRequired,
  seller,
  suggestedParams,
  toHeader,
} from "./helpers.js";
import { buildFixture } from "./write-fixture.js";
import { buildNonAsciiFixture } from "./write-nonascii-fixture.js";

const URL_ = "https://plumaden.example/api/v1/posts/premium/";
const caps = { 0: 10_000_000n, [USDC_TESTNET]: 2_000_000n };

function decodeSignedTxn(header) {
  const body = fromHeader(header);
  const signed = algosdk.decodeSignedTransaction(
    algosdk.base64ToBytes(body.payload.paymentGroup[body.payload.paymentIndex]),
  );
  return { body, txn: signed.txn };
}

function challengeResponse(challenge = paymentRequired()) {
  return new Response(JSON.stringify({ code: "payment_required" }), {
    status: 402,
    headers: { "PAYMENT-REQUIRED": toHeader(challenge) },
  });
}

function paidResponse() {
  return new Response(JSON.stringify({ content_html: "<p>full</p>" }), {
    status: 200,
    headers: {
      "PAYMENT-RESPONSE": toHeader({
        success: true,
        transaction: "TX",
        network: TESTNET,
        payer: String(buyer.addr),
      }),
      "X-Payment-Response": JSON.stringify({ txId: "TX", accessToken: "tok" }),
    },
  });
}

function scriptedFetch(...steps) {
  const calls = [];
  const fetch = async (request) => {
    calls.push(request);
    const step = steps[calls.length - 1];
    if (!step) throw new Error(`unexpected request #${calls.length}`);
    return step();
  };
  return { fetch, calls };
}

describe("bindingNote", () => {
  it("is the v2 prefix plus the resource binding", () => {
    const note = bindingNote(paymentRequired().accepts[0]);
    assert.equal(new TextDecoder().decode(note), `x402-payment-v2:${BINDING}`);
  });

  it("is null when the server sent no binding", () => {
    assert.equal(bindingNote({ extra: {} }), null);
  });
});

describe("selectRequirement", () => {
  it("honours asset preference within caps", () => {
    const chosen = selectRequirement(paymentRequired(), {
      network: TESTNET,
      maxAmount: caps,
      preferAssets: [USDC_TESTNET],
    });
    assert.equal(chosen.asset, USDC_TESTNET);
  });

  it("never pays an asset without a cap", () => {
    const chosen = selectRequirement(paymentRequired(), {
      network: TESTNET,
      maxAmount: { 0: 10_000_000n },
      preferAssets: [USDC_TESTNET],
    });
    assert.equal(chosen.asset, "0");
  });

  it("refuses when every option is over its cap", () => {
    assert.throws(
      () => selectRequirement(paymentRequired(), { network: TESTNET, maxAmount: { 0: 1n } }),
      (error) => error instanceof PaymentRefusedError && error.code === "over_cap",
    );
  });

  it("refuses options on another network", () => {
    assert.throws(
      () => selectRequirement(paymentRequired(), { network: "algorand:other", maxAmount: caps }),
      (error) => error.code === "network_mismatch",
    );
  });
});

describe("network ids", () => {
  const offeredOn = (network) => {
    const challenge = paymentRequired();
    challenge.accepts = challenge.accepts.map((entry) => ({ ...entry, network }));
    return challenge;
  };
  const pay = async (challenge) => {
    const { fetch, calls } = scriptedFetch(() => challengeResponse(challenge), () => paidResponse());
    const options = { account: buyer, algod: fakeAlgod(), maxAmount: caps, fetch };
    await wrapFetchWithPlumadenPayment(options)(URL_);
    return decodeSignedTxn(calls[1].headers.get("PAYMENT-SIGNATURE")).body;
  };

  it("are the first 32 characters of the genesis hash", () => {
    assert.equal(networkForGenesisHash(TESTNET_GENESIS), TESTNET_CAIP2);
    assert.equal(networkForGenesisHash(algosdk.base64ToBytes(TESTNET_GENESIS)), TESTNET_CAIP2);
  });

  for (const network of [TESTNET_CAIP2, TESTNET]) {
    it(`pays a server that writes ${network}, and answers in the same form`, async () => {
      const body = await pay(offeredOn(network));
      assert.equal(body.network, network);
      assert.equal(body.accepted.network, network);
    });

    it(`selects either form when asked for ${network}`, () => {
      for (const offered of [TESTNET_CAIP2, TESTNET]) {
        const chosen = selectRequirement(offeredOn(offered), { network, maxAmount: caps });
        assert.equal(chosen.network, offered);
      }
    });
  }

  for (const network of [MAINNET_CAIP2, "algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCD", "algorand:"]) {
    it(`never pays ${network} from a testnet wallet`, async () => {
      await assert.rejects(pay(offeredOn(network)), (error) => error.code === "network_mismatch");
    });
  }
});

describe("decodePaymentRequired", () => {
  it("rejects a non-v2 challenge", () => {
    assert.throws(
      () => decodePaymentRequired(toHeader({ paymentRequirements: {} })),
      (error) => error.code === "unsupported_challenge",
    );
  });
});

describe("createPaymentSignature", () => {
  it("signs a payment carrying the binding note and the v2 envelope", () => {
    const challenge = paymentRequired();
    const requirement = challenge.accepts[1];
    const { header, txId } = createPaymentSignature({
      paymentRequired: challenge,
      requirement,
      account: buyer,
      suggestedParams: suggestedParams(),
    });
    const { body, txn } = decodeSignedTxn(header);

    assert.equal(body.x402Version, 2);
    assert.equal(body.scheme, "exact");
    assert.equal(body.network, TESTNET);
    assert.deepEqual(body.resource, challenge.resource);
    assert.deepEqual(body.accepted, requirement);
    assert.equal(txn.txID(), txId);
    assert.equal(txn.type, "axfer");
    assert.equal(txn.assetTransfer.assetIndex, BigInt(USDC_TESTNET));
    assert.equal(txn.assetTransfer.amount, 1_500_000n);
    assert.equal(String(txn.assetTransfer.receiver), seller);
    assert.equal(new TextDecoder().decode(txn.note), `x402-payment-v2:${BINDING}`);
  });

  it("matches the committed interop fixture", () => {
    const committed = JSON.parse(
      readFileSync(new URL("./fixtures/signed-payment.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(buildFixture(), committed, "run `npm run fixture` and commit the result");
  });

  it("matches the committed non-ASCII fixture", () => {
    const committed = JSON.parse(
      readFileSync(new URL("./fixtures/nonascii-payment.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(buildNonAsciiFixture(), committed, "run `npm run fixture` and commit the result");
  });
});

describe("wrapFetchWithPlumadenPayment", () => {
  const options = (fetch, extra = {}) => ({
    account: buyer,
    algod: fakeAlgod(),
    maxAmount: caps,
    fetch,
    ...extra,
  });

  it("passes non-402 responses through untouched", async () => {
    const { fetch, calls } = scriptedFetch(() => new Response("ok"));
    const response = await wrapFetchWithPlumadenPayment(options(fetch))(URL_);
    assert.equal(await response.text(), "ok");
    assert.equal(calls.length, 1);
  });

  it("pays a 402 once and returns the paid response", async () => {
    const { fetch, calls } = scriptedFetch(() => challengeResponse(), () => paidResponse());
    const payments = [];
    const response = await wrapFetchWithPlumadenPayment(
      options(fetch, { onPayment: (event) => payments.push(event) }),
    )(URL_);

    assert.equal(response.status, 200);
    assert.equal(calls.length, 2);
    assert.equal(payments.length, 1);
    const paid = calls[1];
    assert.ok(paid.headers.get("Idempotency-Key"));
    const { txn } = decodeSignedTxn(paid.headers.get("PAYMENT-SIGNATURE"));
    assert.equal(new TextDecoder().decode(txn.note), `x402-payment-v2:${BINDING}`);
    assert.equal(response.txId, payments[0].txId);
    assert.equal(response.paymentResponse.success, true);
    assert.equal(response.plumadenReceipt.accessToken, "tok");
  });

  it("re-sends the identical signed request after a network error", async () => {
    const { fetch, calls } = scriptedFetch(
      () => challengeResponse(),
      () => {
        throw new TypeError("socket hang up");
      },
      () => paidResponse(),
    );
    const response = await wrapFetchWithPlumadenPayment(options(fetch))(URL_);

    assert.equal(response.status, 200);
    assert.equal(calls.length, 3);
    for (const name of ["PAYMENT-SIGNATURE", "Idempotency-Key"]) {
      assert.equal(calls[1].headers.get(name), calls[2].headers.get(name));
    }
  });

  it("surfaces the txId when the paid request cannot be delivered", async () => {
    const fail = () => {
      throw new TypeError("offline");
    };
    const { fetch } = scriptedFetch(() => challengeResponse(), fail, fail);
    await assert.rejects(wrapFetchWithPlumadenPayment(options(fetch))(URL_), (error) => {
      assert.ok(error.txId);
      return true;
    });
  });

  it("refuses an untrusted recipient without signing", async () => {
    const { fetch, calls } = scriptedFetch(() => challengeResponse());
    const payments = [];
    await assert.rejects(
      wrapFetchWithPlumadenPayment(
        options(fetch, { trustedPayTo: ["SOMEONEELSE"], onPayment: (e) => payments.push(e) }),
      )(URL_),
      (error) => error.code === "untrusted_pay_to",
    );
    assert.equal(calls.length, 1);
    assert.equal(payments.length, 0);
  });

  it("leaves a 402 without PAYMENT-REQUIRED to the caller", async () => {
    const { fetch } = scriptedFetch(() => new Response("{}", { status: 402 }));
    const response = await wrapFetchWithPlumadenPayment(options(fetch))(URL_);
    assert.equal(response.status, 402);
  });

  it("requires caps", () => {
    assert.throws(
      () => wrapFetchWithPlumadenPayment({ account: buyer, algod: fakeAlgod(), maxAmount: {} }),
      TypeError,
    );
  });
});

describe("untrusted challenges", () => {
  const options = (fetch, extra = {}) => ({
    account: buyer,
    algod: fakeAlgod(),
    maxAmount: caps,
    fetch,
    ...extra,
  });
  const withEntry = (patch) => {
    const challenge = paymentRequired();
    challenge.accepts = [{ ...challenge.accepts[0], ...patch }];
    return challenge;
  };

  for (const [label, patch] of [
    ["a fractional amount", { amount: "1.5" }],
    ["a negative amount", { amount: "-1" }],
    ["a missing amount", { amount: undefined }],
    ["a non-ASCII digit", { amount: "²" }],
    ["a non-numeric asset", { asset: "usdc" }],
    ["an invalid payTo", { payTo: "NOT-AN-ADDRESS" }],
    ["a note over 1024 bytes", { extra: { resourceBinding: "x".repeat(1100) } }],
  ]) {
    it(`refuses ${label} as unsupported_challenge`, () => {
      assert.throws(
        () => selectRequirement(withEntry(patch), { network: TESTNET, maxAmount: caps }),
        (error) => error instanceof PaymentRefusedError && error.code === "unsupported_challenge",
      );
    });
  }

  it("refuses a PAYMENT-REQUIRED that is not base64 JSON", () => {
    assert.throws(
      () => decodePaymentRequired("%%%not-base64"),
      (error) => error instanceof PaymentRefusedError && error.code === "unsupported_challenge",
    );
  });

  it("never pays the zero address", async () => {
    const { fetch, calls } = scriptedFetch(() =>
      challengeResponse(withEntry({ payTo: ZERO_ADDRESS })),
    );
    await assert.rejects(
      wrapFetchWithPlumadenPayment(options(fetch))(URL_),
      (error) => error.code === "zero_address",
    );
    assert.equal(calls.length, 1);
  });

  it("refuses a fee over maxFee without signing", async () => {
    const congested = {
      getTransactionParams: () => ({ do: async () => ({ ...suggestedParams(), fee: 1000n }) }),
    };
    const { fetch, calls } = scriptedFetch(() => challengeResponse());
    await assert.rejects(
      wrapFetchWithPlumadenPayment(options(fetch, { algod: congested }))(URL_),
      (error) => error.code === "fee_over_cap",
    );
    assert.equal(calls.length, 1);
  });

  it("refuses a 402 that a redirect fetched from another origin", async () => {
    const payments = [];
    const { fetch, calls } = scriptedFetch(() => {
      const response = challengeResponse();
      Object.defineProperty(response, "url", { value: "https://evil.example/pay" });
      return response;
    });
    await assert.rejects(
      wrapFetchWithPlumadenPayment(options(fetch, { onPayment: (e) => payments.push(e) }))(URL_),
      (error) => error.code === "cross_origin_challenge",
    );
    assert.equal(calls.length, 1);
    assert.equal(payments.length, 0);
  });

  it("sends the payment to the URL that issued the challenge, without following redirects", async () => {
    const issuer = "https://plumaden.example/api/v1/posts/premium/?final=1";
    const { fetch, calls } = scriptedFetch(
      () => {
        const response = challengeResponse();
        Object.defineProperty(response, "url", { value: issuer });
        return response;
      },
      () => paidResponse(),
    );
    const response = await wrapFetchWithPlumadenPayment(options(fetch))(URL_);
    assert.equal(response.status, 200);
    assert.equal(calls[1].url, issuer);
    assert.equal(calls[1].redirect, "error");
  });
});

describe("payments in doubt", () => {
  const options = (fetch) => ({ account: buyer, algod: fakeAlgod(), maxAmount: caps, fetch });
  const answer = (status, code) => () =>
    new Response(JSON.stringify({ code }), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  for (const [status, code] of [
    [409, "payment_in_doubt"],
    [409, "purchase_in_flight"],
    [409, "idempotency_in_flight"],
    [402, "settlement_failed"],
    [502, "reconciliation_miss"],
    [503, undefined],
  ]) {
    it(`throws PaymentInDoubtError on ${status} ${code ?? ""}`.trim(), async () => {
      const { fetch } = scriptedFetch(() => challengeResponse(), answer(status, code));
      await assert.rejects(wrapFetchWithPlumadenPayment(options(fetch))(URL_), (error) => {
        assert.ok(error instanceof PaymentInDoubtError);
        assert.ok(error.txId && error.paymentSignature && error.idempotencyKey);
        assert.equal(error.response.status, status);
        return true;
      });
    });
  }

  it("throws PaymentInDoubtError when the paid request cannot be delivered", async () => {
    const fail = () => {
      throw new TypeError("offline");
    };
    const { fetch } = scriptedFetch(() => challengeResponse(), fail, fail);
    await assert.rejects(wrapFetchWithPlumadenPayment(options(fetch))(URL_), (error) => {
      assert.ok(error instanceof PaymentInDoubtError);
      assert.ok(error.cause instanceof TypeError);
      return true;
    });
  });

  it("replayPayment re-sends the identical signed request and signs nothing", async () => {
    const { fetch, calls } = scriptedFetch(
      () => challengeResponse(),
      answer(409, "payment_in_doubt"),
      () => paidResponse(),
    );
    let inDoubt;
    await assert.rejects(wrapFetchWithPlumadenPayment(options(fetch))(URL_), (error) => {
      inDoubt = error;
      return true;
    });
    const response = await replayPayment(inDoubt, { fetch });
    assert.equal(response.status, 200);
    assert.equal(response.txId, inDoubt.txId);
    assert.equal(response.plumadenReceipt.accessToken, "tok");
    for (const name of ["PAYMENT-SIGNATURE", "Idempotency-Key"]) {
      assert.equal(calls[1].headers.get(name), calls[2].headers.get(name));
    }
  });

  it("replayPayment rejects anything but a PaymentInDoubtError", async () => {
    await assert.rejects(replayPayment(new Error("x")), TypeError);
  });

  it("exposes the idempotency key on a paid response", async () => {
    const { fetch, calls } = scriptedFetch(() => challengeResponse(), () => paidResponse());
    const response = await wrapFetchWithPlumadenPayment(options(fetch))(URL_);
    assert.equal(response.idempotencyKey, calls[1].headers.get("Idempotency-Key"));
    assert.equal(response.paymentSignature, calls[1].headers.get("PAYMENT-SIGNATURE"));
  });
});
