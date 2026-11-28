# @plumaden/x402-fetch

A `fetch` wrapper that pays [Plumaden](https://qa.plumaden.io) premium content over
x402 v2 on Algorand.

Plumaden is in a public testnet preview at [qa.plumaden.io](https://qa.plumaden.io).
Payments there use Algorand testnet funds, which have no value, so it is the place
to try this package.

## Why not a stock x402 client?

Plumaden speaks standard x402 v2: every 402 carries a `PAYMENT-REQUIRED` header,
and it accepts `PAYMENT-SIGNATURE` payments on the `exact` scheme. It also
requires the transaction **note** to name the post being bought:

```
x402-payment-v2:<accepts[i].extra.resourceBinding>
```

That note ties a payment to one post, so it can't be claimed against another.
The x402 Algorand scheme has no field for a server-specified note, so stock
clients don't write it (at most a generic marker) and Plumaden refuses the
payment with `missing_resource_binding` or `invalid_resource_binding`. Nothing is charged in that case. This package pays
exactly like a stock client, but writes the note.

## Usage

```bash
npm install @plumaden/x402-fetch
```

Node 20 or later. `algosdk` 3.x is a dependency.

```js
import algosdk from "algosdk";
import { wrapFetchWithPlumadenPayment } from "@plumaden/x402-fetch";

const fetchWithPayment = wrapFetchWithPlumadenPayment({
  account: algosdk.mnemonicToSecretKey(process.env.ALGORAND_MNEMONIC),
  algod: new algosdk.Algodv2("", "https://testnet-api.algonode.cloud", ""),
  // Required per-payment caps in base units, keyed by asset id ("0" = ALGO).
  // An asset with no cap is never paid.
  maxAmount: { "0": 5_000_000n }, // 5 ALGO
  trustedPayTo: ["<Plumaden payTo address>"], // optional allowlist
});

const response = await fetchWithPayment("https://qa.plumaden.io/api/v1/posts/some-post/");
const post = await response.json();
response.paymentResponse; // spec SettlementResponse {success, transaction, network, payer}
response.plumadenReceipt?.accessToken; // send as X-Payment-Receipt to re-open the post later
```

On mainnet, point `algod` at a mainnet node and the URL at the live site. To pay
in USDC as well, cap it and prefer it:
`maxAmount: { "0": 5_000_000n, "31566704": 2_000_000n }` (5 ALGO, 2 USDC) with
`preferAssets: ["31566704"]`.

## Guarantees

- **At most one signature per call.** If the paid request fails on the network,
  the identical signed request (same `Idempotency-Key`) is re-sent once; the
  server settles it at most once. If that also fails, the thrown error carries
  `txId`. Check it before paying again.
- **Caps are enforced before signing.** Options over their cap, on another
  network than your algod, or to an untrusted `payTo` throw
  `PaymentRefusedError` without signing anything.
- **Pays its own fee.** The transaction is a single transaction; no fee-payer
  group is used.

Lower-level helpers (`decodePaymentRequired`, `selectRequirement`,
`bindingNote`, `createPaymentSignature`) are exported for agents that manage
their own HTTP.

## Development

```bash
npm ci
npm test          # node:test
npm run fixture   # rewrite test/fixtures/signed-payment.json after a signing change
```

The two files in `test/fixtures/` are payments signed by this package with a
throwaway, unfunded testnet key. Plumaden's server tests verify a copy of
`signed-payment.json` with the real verifier, and ports of this client (the
Python helper in [plumaden/research-agent](https://github.com/plumaden/research-agent))
must sign both byte-for-byte. A test here fails if either file drifts from what
the code produces; regenerate them with `npm run fixture` only after a deliberate
signing change, and say so in the changelog.

## Issues and security

Bug reports and questions are welcome in
[issues](https://github.com/plumaden/x402-fetch/issues). Pull requests are not
accepted yet.

Please report vulnerabilities privately, never in a public issue: see
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
