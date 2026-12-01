import type { ManualLegPreview } from "@paritypilot/protocol";
import { requestBasketTracking, submitWalletTransaction } from "./basket-auth";
import { verifyPredictTransaction } from "./predict-transaction";
import { authorizePreparedLegacy, authorizePreparedSubmission, type TransactionApprover } from "./transaction-signing";

type Session = Omit<Parameters<typeof requestBasketTracking>[0], "body">;
type PreparedLeg = {
  preview: ManualLegPreview & { id: string; version: number };
  attemptId: string;
  transactionProof?: boolean;
  unsignedTransaction: string;
};
type Submission = { signature: string; status: "submitted" | "reconcile_required" };

export async function prepareDevnetLeg(session: Session, id: string, version: number, leg: 0 | 1 | 2): Promise<PreparedLeg> {
  const result = await requestBasketTracking({ ...session, body: { action: "prepare_devnet_leg", id, version, leg } }) as PreparedLeg;
  if (result.preview.wallet !== session.wallet || result.preview.id !== id || result.preview.version !== version ||
      result.preview.legIndex !== leg || !result.preview.simulationOnly || result.preview.expiresAtMs <= Date.now()) {
    throw new Error("The prepared transaction is stale or belongs to a different basket or wallet.");
  }
  return result;
}

/** Call only after the wallet holder accepts the displayed preparation. */
export async function authorizeDevnetLeg(
  session: Session,
  prepared: PreparedLeg,
  isCurrent: () => boolean,
  signTransaction: TransactionApprover,
): Promise<Submission> {
  const { preview, attemptId } = prepared;
  if (preview.wallet !== session.wallet) throw new Error("Preparation belongs to a different wallet.");
  const sessionIsCurrent = () => isCurrent() && session.isCurrent?.() !== false;
  if (prepared.transactionProof) {
    const signedTransaction = await authorizePreparedLegacy({
      ...session, unsignedTransaction: prepared.unsignedTransaction, expiresAtMs: preview.expiresAtMs,
      isCurrent: sessionIsCurrent, signTransaction,
      verifyTerms: transaction => verifyPredictTransaction(transaction, { action: "buy", wallet: session.wallet,
        market: preview.marketAddress, authority: preview.creatorAuthority, mint: preview.outputMint,
        input: preview.inputMicro, minimum: preview.minimumOutputMicro }),
    });
    return submitWalletTransaction({ ...session, isCurrent: sessionIsCurrent, body: {
      action: "submit_devnet_leg", id: preview.id, attemptId, signedTransaction,
    } }, "/wallet/baskets") as Promise<Submission>;
  }
  if (new URL(session.backend).protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(session.backend).hostname)) {
    throw new Error("Hosted trade preparation requires transaction verification.");
  }
  const { signedTransaction, ...authorization } = await authorizePreparedSubmission({
    ...session, unsignedTransaction: prepared.unsignedTransaction, expiresAtMs: preview.expiresAtMs,
    isCurrent: sessionIsCurrent, signTransaction,
  });
  return requestBasketTracking({
    ...session, ...authorization, body: {
      action: "submit_devnet_leg", id: preview.id, attemptId,
      signedTransaction,
    },
  }) as Promise<Submission>;
}

type PreparedReduction = {
  attemptId: string;
  unsignedTransaction: string;
  preview: {
    id: string; wallet: string; version: number; legIndex: number; marketAddress: string; groupAddress: string;
    mint: string; creatorAuthority: string; quantityMicro: string; minimumOutputMicro: string; networkFeeLamports: string;
    estimatedMinimumResultMicro: string | null; expiresAtMs: number;
  };
};

export async function prepareReduction(session: Session, id: string, version: number, leg: 0 | 1 | 2) {
  const result = await requestBasketTracking({ ...session, body: { action: "prepare_reduction", id, version, leg } }) as PreparedReduction;
  if (result.preview.id !== id || result.preview.version !== version || result.preview.legIndex !== leg ||
      result.preview.wallet !== session.wallet || result.preview.expiresAtMs <= Date.now()) throw new Error("Recovery preview does not match this basket.");
  return result;
}

export async function authorizeReduction(session: Session, prepared: PreparedReduction, signTransaction: TransactionApprover) {
  const { preview, attemptId } = prepared;
  const isCurrent = () => session.isCurrent?.() !== false;
  const signedTransaction = await authorizePreparedLegacy({
    ...session, unsignedTransaction: prepared.unsignedTransaction, expiresAtMs: preview.expiresAtMs, isCurrent, signTransaction,
    verifyTerms: transaction => verifyPredictTransaction(transaction, { action: "reduce", wallet: session.wallet,
      market: preview.marketAddress, authority: preview.creatorAuthority, mint: preview.mint,
      input: preview.quantityMicro, minimum: preview.minimumOutputMicro }),
  });
  return submitWalletTransaction({ ...session, body: { action: "submit_devnet_leg", id: preview.id, attemptId, signedTransaction } }, "/wallet/baskets");
}
