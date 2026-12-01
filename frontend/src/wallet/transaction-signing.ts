import { Keypair, PublicKey, Transaction } from "@solana/web3.js";

/** Signing only; callers must first independently authorize the exact transaction and devnet context. */
type SigningRequest = {
  transaction: Transaction;
  wallet: string;
  isCurrent: () => boolean;
};
export type TransactionApprover = (transaction: Transaction, isCurrent: () => boolean) => Promise<Transaction> | Transaction;

type PhantomSigner = {
  publicKey: { toBase58(): string } | null;
  signTransaction?(transaction: Transaction): Promise<Transaction>;
};
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);

function prepare(request: SigningRequest): { transaction: Transaction; message: Uint8Array } {
  if (!request.isCurrent()) throw new Error("Wallet session changed before signing.");
  const wallet = new PublicKey(request.wallet), message = request.transaction.compileMessage();
  if (!request.transaction.feePayer?.equals(wallet) || message.header.numRequiredSignatures !== 1 || !message.accountKeys[0]?.equals(wallet)) throw new Error("A single wallet fee payer is required.");
  if (request.transaction.signatures.some(signature => signature.signature !== null)) throw new Error("Transaction is already signed.");
  const bytes = request.transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
  return { transaction: Transaction.from(bytes), message: message.serialize() };
}
function verify(request: SigningRequest, signed: Transaction, message: Uint8Array): Transaction {
  if (!request.isCurrent()) throw new Error("Wallet session changed during signing.");
  if (!(signed instanceof Transaction) || !equal(signed.serializeMessage(), message) || signed.signatures.length !== 1 || !signed.signatures[0]?.publicKey.equals(new PublicKey(request.wallet)) || !signed.verifySignatures()) throw new Error("Wallet returned a modified or invalid signed transaction.");
  return signed;
}
export function signGuestLegacy(request: SigningRequest, secret: Uint8Array): Transaction {
  const { transaction, message } = prepare(request), signer = Keypair.fromSecretKey(secret);
  if (signer.publicKey.toBase58() !== request.wallet) throw new Error("Guest signer does not match wallet.");
  transaction.sign(signer);
  return verify(request, transaction, message);
}
export async function signPhantomLegacy(request: SigningRequest, provider: PhantomSigner): Promise<Transaction> {
  const { transaction, message } = prepare(request);
  if (provider.publicKey?.toBase58() !== request.wallet || typeof provider.signTransaction !== "function") throw new Error("Phantom transaction signer is unavailable.");
  const signed = await provider.signTransaction(transaction);
  if (provider.publicKey?.toBase58() !== request.wallet) throw new Error("Wallet changed during signing.");
  return verify(request, signed, message);
}

/** Bind a separate wallet approval to the exact prepared legacy message and expiry. */
export async function authorizePreparedLegacy(input: {
  wallet: string; unsignedTransaction: string; expiresAtMs: number; signal: AbortSignal; isCurrent: () => boolean;
  signTransaction: TransactionApprover;
  verifyTerms?: (transaction: Transaction) => void;
}) {
  const isCurrent = () => input.isCurrent() && !input.signal.aborted && Date.now() < input.expiresAtMs;
  if (!isCurrent()) throw new Error("Wallet session or preparation expired.");
  const transaction = Transaction.from(Uint8Array.from(atob(input.unsignedTransaction), char => char.charCodeAt(0)));
  input.verifyTerms?.(transaction);
  const request = { transaction, wallet: input.wallet, isCurrent };
  const prepared = prepare(request);
  const signed = verify(request, await input.signTransaction(prepared.transaction, isCurrent), prepared.message);
  return btoa(String.fromCharCode(...signed.serialize()));
}

/** Guard the submit challenge as well as the wallet's transaction prompt. */
export async function authorizePreparedSubmission(
  input: Parameters<typeof authorizePreparedLegacy>[0] & { sign: (message: string) => Promise<Uint8Array> },
) {
  const { expiresAtMs, isCurrent, signal } = input;
  const assertCanSubmit = () => {
    if (signal.aborted || !isCurrent() || Date.now() >= expiresAtMs) {
      throw new Error("Wallet session or preparation expired.");
    }
  };
  const signedTransaction = await authorizePreparedLegacy(input);
  const sign = async (message: string) => {
    assertCanSubmit();
    const signature = await input.sign(message);
    assertCanSubmit();
    return signature;
  };
  return { signedTransaction, isCurrent, sign };
}
