import type { ClaimPreview } from "@paritypilot/protocol";
import { walletClaimMessage, type WalletSettlementChallenge } from "@paritypilot/domain/wallet-settlement";
import { requestWalletPurpose, submitWalletTransaction } from "./basket-auth";
import { readChallengeMessage } from "./read-auth";
import { verifyPredictTransaction } from "./predict-transaction";
import { authorizePreparedLegacy, authorizePreparedSubmission, type TransactionApprover } from "./transaction-signing";

type Session = Omit<Parameters<typeof requestWalletPurpose>[0], "body">;
type Target = { group: string; market: string; legIndex: 0 | 1 | 2 };
type Prepared = { attemptId: string; preview: ClaimPreview; unsignedTransaction: string; transactionProof?: boolean };
type ClaimedAttempt = {
  id: string; wallet: string; group: string; market: string; legIndex: number; signature: string;
  state: "recorded" | "mismatch" | "failed" | "reconciled" | "expired_unsent"; finalizedSlot: string | null; collateralMicro: string; feeLamports: string;
};

function request(session: Session, body: Record<string, unknown>) {
  return requestWalletPurpose({ ...session, body }, {
    challengePath: "/wallet/claims/challenge", path: "/wallet/claims",
    message: (challenge: WalletSettlementChallenge, expected) => {
      readChallengeMessage(challenge, expected);
      return walletClaimMessage(challenge);
    },
  });
}

export async function prepareDevnetClaim(session: Session, target: Target): Promise<Prepared> {
  const result = await request(session, { action: "prepare", ...target }) as Prepared;
  const { preview } = result;
  if (preview.wallet !== session.wallet || preview.group !== target.group || preview.market !== target.market ||
      preview.legIndex !== target.legIndex || preview.expiresAtMs <= Date.now()) throw new Error("The claim preview is stale or belongs to a different wallet or market.");
  return result;
}

export async function authorizeDevnetClaim(session: Session, prepared: Prepared, isCurrent: () => boolean,
  signTransaction: TransactionApprover): Promise<ClaimedAttempt> {
  if (prepared.preview.wallet !== session.wallet) throw new Error("Claim belongs to a different wallet.");
  const sessionIsCurrent = () => isCurrent() && session.isCurrent?.() !== false;
  if (prepared.transactionProof) {
    const { preview } = prepared;
    const signedTransaction = await authorizePreparedLegacy({
      ...session, unsignedTransaction: prepared.unsignedTransaction, expiresAtMs: preview.expiresAtMs,
      isCurrent: sessionIsCurrent, signTransaction,
      verifyTerms: transaction => verifyPredictTransaction(transaction, { action: "claim", wallet: session.wallet,
        market: preview.market, yesMint: preview.yesMint, noMint: preview.noMint }),
    });
    return submitWalletTransaction({ ...session, isCurrent: sessionIsCurrent, body: {
      action: "submit", attemptId: prepared.attemptId, signedTransaction,
    } }, "/wallet/claims") as Promise<ClaimedAttempt>;
  }
  if (new URL(session.backend).protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(session.backend).hostname)) {
    throw new Error("Hosted claim preparation requires transaction verification.");
  }
  const { signedTransaction, ...authorization } = await authorizePreparedSubmission({
    ...session, unsignedTransaction: prepared.unsignedTransaction, expiresAtMs: prepared.preview.expiresAtMs,
    isCurrent: sessionIsCurrent, signTransaction,
  });
  return request({ ...session, ...authorization }, { action: "submit", attemptId: prepared.attemptId, signedTransaction }) as Promise<ClaimedAttempt>;
}

export function reconcileDevnetClaim(session: Session, attemptId: string): Promise<ClaimedAttempt> {
  return request(session, { action: "reconcile", attemptId }) as Promise<ClaimedAttempt>;
}

export function listDevnetClaims(session: Session, market: string): Promise<{ claims: ClaimedAttempt[]; truncated: boolean }> {
  return request(session, { action: "list", market }) as Promise<{ claims: ClaimedAttempt[]; truncated: boolean }>;
}
