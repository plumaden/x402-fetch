# Changelog

All notable changes to `@plumaden/x402-fetch`. The release workflow refuses to
publish a version with no entry here.

## 0.3.0 — 2026-12-25

**Needed for Plumaden servers from the end of 2026 on.**

- Pays servers that write Algorand's network id the way CAIP-2 and the official
  x402 packages do: `algorand:` and the first 32 characters of the genesis hash.
  0.2.0 only knows the whole hash, so it refuses to pay them (`network_mismatch`).
  Servers that still write the whole hash are paid as before.
- `networkForGenesisHash` returns the short form. `selectRequirement` takes
  either form as `network`.
- The README says when the official x402 client will do instead.

Signing is unchanged: the committed fixtures still match.

## 0.2.0 — 2026-12-05

Payment-safety fixes. Signing is unchanged: the committed fixtures still match.

- **Breaking:** an outcome that may have settled now throws
  `PaymentInDoubtError` (with `txId`, `paymentSignature`, `idempotencyKey`,
  `requirement`, and the server's `response` when there was one) instead of
  returning the response or rethrowing the network error. This covers 5xx
  answers and `payment_in_doubt`, `purchase_in_flight`,
  `idempotency_in_flight`, `settlement_failed` and `reconciliation_miss`.
  New `replayPayment(error)` re-sends exactly that signed request.
- A 402 reached through a cross-origin redirect is refused
  (`cross_origin_challenge`). The paid request goes to the URL that issued the
  challenge with `redirect: "error"`, so the signed payment is never forwarded.
- Malformed challenges (non-integer or negative amounts, a non-numeric asset,
  an invalid `payTo`, a note over 1024 bytes, bad base64 or JSON) are refused as
  `unsupported_challenge` instead of throwing raw errors.
- The zero address is never paid (`zero_address`), matching the Python port.
- New `maxFee` option (default 10,000 microALGO): a higher suggested fee is
  refused as `fee_over_cap`.
- Paid responses carry `paymentSignature` and `idempotencyKey`.
- The 402's body is released before the paid request.
- `index.d.ts`: declares the `PaymentRefusedError` constructor, the new error,
  codes and options; CI now type-checks the declarations.

## 0.1.0 — 2026-11-27

First public release.

- `wrapFetchWithPlumadenPayment`: a `fetch` wrapper that pays x402 v2
  `exact`-scheme challenges on Algorand and writes Plumaden's resource-binding
  note.
- Per-asset caps, network and `payTo` checks before anything is signed; at most
  one signature per call, with one idempotent retry.
- Lower-level helpers: `decodePaymentRequired`, `selectRequirement`,
  `bindingNote`, `createPaymentSignature`.
- Requires Node 20 or later.
