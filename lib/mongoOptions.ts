// Connection pool limits shared by every MongoDB connection (mongoose + MongoClient).
// On Vercel many function instances run at once and each keeps its own pools; Atlas
// refuses new connections at its cap with "SSL alert number 80". Small pools and
// closing idle sockets after a minute keep the total well under that cap.
export const MONGOOSE_OPTS = {
  maxPoolSize: 5,
  minPoolSize: 0,
  maxIdleTimeMS: 60_000,
};

export const MONGO_CLIENT_OPTS = {
  maxPoolSize: 10,
  minPoolSize: 0,
  maxIdleTimeMS: 60_000,
};
