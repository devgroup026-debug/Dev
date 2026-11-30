import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI as string;
const options = {
  // Several route modules can share one warm serverless instance - one pool
  // of up to 20 sockets is enough for the parallel chunked reads in
  // app/api/seller-orders while staying well under Atlas' connection cap.
  maxPoolSize: 20,
};

if (!process.env.MONGODB_URI) {
  throw new Error("Please add your Mongo URI to .env.local");
}

// Cached on globalThis in every environment (not just development): on
// Vercel a warm function instance reuses the same connected client across
// requests and across route modules bundled into that instance, instead of
// each module (or each hot reload) opening its own new connection + TLS
// handshake.
const globalWithMongo = globalThis as typeof globalThis & {
  _mongoClientPromise?: Promise<MongoClient>;
};

if (!globalWithMongo._mongoClientPromise) {
  globalWithMongo._mongoClientPromise = new MongoClient(uri, options).connect().catch((err) => {
    // Don't cache a failed connect - let the next request retry.
    globalWithMongo._mongoClientPromise = undefined;
    throw err;
  });
}

const clientPromise: Promise<MongoClient> = globalWithMongo._mongoClientPromise;

export default clientPromise;
