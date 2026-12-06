import { Keypair, Message, PublicKey, Transaction } from "@solana/web3.js";

/** Signing only; callers must first independently authorize the exact transaction and devnet context. */
type SigningRequest = {
  transaction: Transaction;
  wallet: string;
  isCurrent: () => boolean;
};
export type TransactionApprover = (transaction: Transaction, isCurrent: () => boolean) => Promise<Transaction> | Transaction;
/** Approves several transactions in one wallet prompt and returns them signed, in the same order. */
export type TransactionBatchApprover = (transactions: Transaction[], isCurrent: () => boolean) => Promise<Transaction[]> | Transaction[];

type BrowserSigner = {
  publicKey: { toBase58(): string } | null;
  signTransaction?(transaction: Transaction): Promise<Transaction>;
  signAllTransactions?(transactions: Transaction[]): Promise<Transaction[]>;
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
  if (!(signed instanceof Transaction)) throw new Error("Wallet returned something that is not a signed transaction.");
  if (!equal(signed.serializeMessage(), message)) throw new Error(describeWalletChange(Message.from(message), signed.compileMessage()));
  if (signed.signatures.length !== 1 || !signed.signatures[0]?.publicKey.equals(new PublicKey(request.wallet)) || !signed.verifySignatures()) throw new Error("Wallet returned a modified or invalid signed transaction.");
  return signed;
}

/**
 * Says what a wallet changed in a transaction it was asked to sign. Some wallets add their own instructions
 * (Phantom adds Lighthouse checks); the app only sends the exact transaction the server prepared, so the
 * holder is told what happened instead of a bare refusal.
 */
export function describeWalletChange(asked: Message, returned: Message): string {
  const programs = (message: Message) => message.instructions.map(instruction => message.accountKeys[instruction.programIdIndex]?.toBase58() ?? "unknown");
  const same = (a: Message, i: number, b: Message, j: number) => {
    const x = a.instructions[i]!, y = b.instructions[j]!;
    return programs(a)[i] === programs(b)[j] && x.data === y.data && x.accounts.length === y.accounts.length &&
      x.accounts.every((account, k) => a.accountKeys[account]?.equals(b.accountKeys[y.accounts[k]!]!));
  };
  const changes: string[] = [];
  if (asked.recentBlockhash !== returned.recentBlockhash) changes.push("replaced its expiry reference");
  if (!asked.accountKeys[0]?.equals(returned.accountKeys[0]!)) changes.push("changed who pays");
  const kept = asked.instructions.filter((_, i) => returned.instructions.some((__, j) => same(asked, i, returned, j))).length;
  if (kept < asked.instructions.length) changes.push(`changed ${asked.instructions.length - kept} of the app's instructions`);
  const extra = returned.instructions.flatMap((_, j) => asked.instructions.some((__, i) => same(asked, i, returned, j)) ? [] : [programs(returned)[j]!]);
  const added = extra.length - (asked.instructions.length - kept);
  if (added > 0) {
    const counts = new Map<string, number>();
    for (const program of extra) counts.set(program, (counts.get(program) ?? 0) + 1);
    changes.push(`added ${added} instruction${added === 1 ? "" : "s"} of its own (${[...counts].map(([program, count]) => `${program}${count > 1 ? ` ×${count}` : ""}`).join(", ")})`);
  }
  return `Wallet returned a modified or invalid signed transaction: it ${changes.length ? changes.join(", and ") : "re-ordered or re-encoded it"}. Nothing was sent.`;
}
export function signGuestLegacy(request: SigningRequest, secret: Uint8Array): Transaction {
  const { transaction, message } = prepare(request), signer = Keypair.fromSecretKey(secret);
  if (signer.publicKey.toBase58() !== request.wallet) throw new Error("Guest signer does not match wallet.");
  transaction.sign(signer);
  return verify(request, transaction, message);
}
export async function signBrowserLegacy(request: SigningRequest, provider: BrowserSigner): Promise<Transaction> {
  const { transaction, message } = prepare(request);
  if (provider.publicKey?.toBase58() !== request.wallet || typeof provider.signTransaction !== "function") throw new Error("Wallet transaction signer is unavailable.");
  const signed = await provider.signTransaction(transaction);
  if (provider.publicKey?.toBase58() !== request.wallet) throw new Error("Wallet changed during signing.");
  return verify(request, signed, message);
}
/** The guest key signs each transaction of a batch; there is no prompt to share. */
export function signGuestLegacyBatch(requests: readonly SigningRequest[], secret: Uint8Array): Transaction[] {
  return requests.map(request => signGuestLegacy(request, secret));
}
/** One wallet prompt for several transactions. Every one that comes back is held to the exact message that was sent. */
export async function signBrowserLegacyBatch(requests: readonly SigningRequest[], provider: BrowserSigner): Promise<Transaction[]> {
  const wallet = requests[0]?.wallet;
  if (!wallet || requests.some(request => request.wallet !== wallet)) throw new Error("One wallet has to sign every transaction of an approval.");
  const prepared = requests.map(prepare);
  if (provider.publicKey?.toBase58() !== wallet || typeof provider.signAllTransactions !== "function") throw new Error("This wallet cannot sign several transactions in one approval.");
  const signed = await provider.signAllTransactions(prepared.map(item => item.transaction));
  if (provider.publicKey?.toBase58() !== wallet) throw new Error("Wallet changed during signing.");
  if (!Array.isArray(signed) || signed.length !== requests.length) throw new Error("Wallet returned a different number of transactions than it was asked to sign.");
  return requests.map((request, index) => verify(request, signed[index]!, prepared[index]!.message));
}

/** Bind one wallet approval to several exact prepared legacy messages and one expiry. */
export async function authorizePreparedLegacyBatch(input: {
  wallet: string; expiresAtMs: number; signal: AbortSignal; isCurrent: () => boolean;
  items: ReadonlyArray<{ unsignedTransaction: string; verifyTerms: (transaction: Transaction) => void }>;
  signTransactions: TransactionBatchApprover;
}): Promise<string[]> {
  const isCurrent = () => input.isCurrent() && !input.signal.aborted && Date.now() < input.expiresAtMs;
  if (!isCurrent()) throw new Error("Wallet session or preparation expired.");
  if (input.items.length < 2) throw new Error("An approval for several buys needs at least two.");
  const requests = input.items.map(item => {
    const transaction = Transaction.from(Uint8Array.from(atob(item.unsignedTransaction), char => char.charCodeAt(0)));
    item.verifyTerms(transaction);
    return { transaction, wallet: input.wallet, isCurrent };
  });
  const prepared = requests.map(prepare);
  if (new Set(prepared.map(item => btoa(String.fromCharCode(...item.message)))).size !== prepared.length) throw new Error("Two buys of this approval are the same transaction.");
  const signed = await input.signTransactions(prepared.map(item => item.transaction), isCurrent);
  if (!Array.isArray(signed) || signed.length !== requests.length) throw new Error("Wallet returned a different number of transactions than it was asked to sign.");
  return requests.map((request, index) => btoa(String.fromCharCode(...verify(request, signed[index]!, prepared[index]!.message).serialize())));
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
