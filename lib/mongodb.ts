import { MongoClient } from "mongodb";
import { MONGO_CLIENT_OPTS } from "@/lib/mongoOptions";

const uri = process.env.MONGODB_URI as string;
// Several route modules share one warm serverless instance - a pool of up to 10
// sockets (idle ones closed after a minute) keeps all instances together under
// Atlas' connection cap. See lib/mongoOptions.ts.
const options = MONGO_CLIENT_OPTS;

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
