# Changelog

All notable changes to `@plumaden/x402-fetch`. The release workflow refuses to
publish a version with no entry here.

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
