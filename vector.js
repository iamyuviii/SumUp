import { pipeline } from "@xenova/transformers";

let embedder;

// Pre-warm on import so first query isn't cold
export async function getEmbedder() {
  if (!embedder) {
    console.log("⏳ Loading embedding model...");
    embedder = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
    console.log("✅ Embedding model ready.");
  }
  return embedder;
}

export async function embedText(text) {
  const model = await getEmbedder();
  const output = await model(text, { pooling: "mean", normalize: true });
  return Array.from(output.data);
}

// Batch embed: runs all in parallel for big speed wins on large PDFs
export async function embedBatch(texts) {
  const model = await getEmbedder();
  return Promise.all(
    texts.map(async (text) => {
      const output = await model(text, { pooling: "mean", normalize: true });
      return Array.from(output.data);
    })
  );
}

// Kick off model loading immediately at startup
getEmbedder().catch(console.error);