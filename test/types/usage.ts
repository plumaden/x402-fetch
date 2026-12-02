// Compiled with `tsc --noEmit` in CI (`npm run typecheck`): checks that the
// public declarations in src/index.d.ts accept the documented usage.
import {
  DEFAULT_MAX_FEE,
  PaymentInDoubtError,
  PaymentRefusedError,
  type PaidResponse,
  replayPayment,
  wrapFetchWithPlumadenPayment,
} from "../../src/index.js";

declare const account: { addr: unknown; sk: Uint8Array };
declare const algod: { getTransactionParams(): { do(): Promise<object> } };

const fetchWithPayment = wrapFetchWithPlumadenPayment({
  account,
  algod,
  maxAmount: { "0": 5_000_000n },
  trustedPayTo: ["ADDR"],
  maxFee: DEFAULT_MAX_FEE,
  onPayment: ({ txId, requirement }) => console.log(txId, requirement.amount),
});

export async function buy(url: string): Promise<PaidResponse | undefined> {
  try {
    const response = await fetchWithPayment(url, { signal: AbortSignal.timeout(30_000) });
    const token: string | undefined = response.plumadenReceipt?.accessToken;
    void token;
    return response;
  } catch (error) {
    if (error instanceof PaymentInDoubtError) {
      const key: string = error.idempotencyKey;
      void key;
      return replayPayment(error);
    }
    if (error instanceof PaymentRefusedError && error.code === "over_cap") return undefined;
    throw error;
  }
}

export const refused = new PaymentRefusedError("over_cap", "too much");
