// Runs `fn` inside a MongoDB transaction when the database supports it.
//
// Transactions need a replica set (MongoDB Atlas is one). A plain standalone
// MongoDB (e.g. a self-hosted server started with just `mongod`) refuses with
// "Transaction numbers are only allowed on a replica set member or mongos".
// That refusal comes on the FIRST command of the transaction, so nothing has
// been written yet - we then run the same work again without a transaction.
// The `session` passed to the queries stays valid either way.
// Structural type so both the mongodb and the mongoose ClientSession fit.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TxnSession = { withTransaction: (fn: () => Promise<any>) => Promise<any> };

let txnSupported: boolean | null = null;

export function isTxnUnsupported(e: unknown): boolean {
  const msg = String((e as { message?: string })?.message || "");
  return /Transaction numbers are only allowed|replica set member or mongos|does not support transactions/i.test(msg);
}

export async function runWithTxn(session: TxnSession, fn: () => Promise<void>): Promise<void> {
  if (txnSupported !== false) {
    try {
      await session.withTransaction(fn);
      txnSupported = true;
      return;
    } catch (e) {
      if (!isTxnUnsupported(e)) throw e;
      txnSupported = false;
      console.warn("[mongoTxn] This MongoDB has no replica set - running without a transaction.");
    }
  }
  await fn();
}
