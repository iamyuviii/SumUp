import express from "express";
import axios from "axios";
import dotenv from "dotenv";
import cors from "cors";
import multer from "multer";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { embedText, embedBatch } from "./vector.js";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(cors());

// Serve the frontend
app.use(express.static(path.join(__dirname, "client")));

const upload = multer({ storage: multer.memoryStorage() });
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MODEL = "llama-3.3-70b-versatile";

// ─── In-memory document store ─────────────────────────────────────────────────
let docState = {
  chunks: [],
  embeddings: [],
  fullText: "",
  filename: null,
  pageCount: 0,
  chunkCount: 0,
  uploadedAt: null,
};

// ─── Utilities ────────────────────────────────────────────────────────────────

function cleanText(text) {
  return text.replace(/\s+/g, " ").replace(/\n+/g, "\n").trim();
}

/**
 * Overlapping sliding-window chunker.
 * chunkSize = chars per chunk, overlap = chars shared between adjacent chunks.
 * Much better recall than splitting on "." alone.
 */
function chunkText(text, chunkSize = 1500, overlap = 200) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end).trim());
    if (end === text.length) break;
    start += chunkSize - overlap;
  }
  return chunks.filter((c) => c.length > 50); // drop tiny tail chunks
}

function cosineSimilarity(a, b) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function keywordScore(chunk, query) {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const chunkLower = chunk.toLowerCase();
  return words.filter((word) => chunkLower.includes(word)).length / Math.max(words.length, 1);
}

async function hybridSearch(query, topK = 8) {
  const queryEmbedding = await embedText(query);
  const scored = docState.chunks.map((chunk, i) => {
    const semantic = cosineSimilarity(queryEmbedding, docState.embeddings[i]);
    const keyword = keywordScore(chunk, query);
    const score = semantic * 0.7 + keyword * 0.3;
    return { chunk, score };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((item) => item.chunk);
}

async function extractPdfText(buffer) {
  const uint8Array = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({ data: uint8Array });
  const pdfDoc = await loadingTask.promise;
  let fullText = "";
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const page = await pdfDoc.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items.map((item) => item.str).join(" ");
    fullText += pageText + "\n";
  }
  return { fullText: cleanText(fullText), pageCount: pdfDoc.numPages };
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// GET doc info
app.get("/doc-info", (req, res) => {
  if (!docState.filename) {
    return res.json({ loaded: false });
  }
  res.json({
    loaded: true,
    filename: docState.filename,
    pageCount: docState.pageCount,
    chunkCount: docState.chunkCount,
    uploadedAt: docState.uploadedAt,
  });
});

// Upload & process PDF — embeds all chunks in parallel
app.post("/upload-pdf", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });

  try {
    console.log(`📄 Processing: ${req.file.originalname}`);
    const { fullText, pageCount } = await extractPdfText(req.file.buffer);
    const chunks = chunkText(fullText);

    console.log(`🔢 Embedding ${chunks.length} chunks in parallel...`);
    const embeddings = await embedBatch(chunks); // ← parallel, much faster

    docState = {
      chunks,
      embeddings,
      fullText,
      filename: req.file.originalname,
      pageCount,
      chunkCount: chunks.length,
      uploadedAt: new Date().toISOString(),
    };

    console.log(`✅ Done — ${chunks.length} chunks from ${pageCount} pages`);
    res.json({
      message: "PDF processed",
      filename: req.file.originalname,
      pageCount,
      chunkCount: chunks.length,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to process PDF" });
  }
});

// Ask a question — SSE streaming response
app.post("/ask", async (req, res) => {
  const { question } = req.body;
  if (!question) return res.status(400).json({ error: "No question provided" });
  if (docState.chunks.length === 0)
    return res.status(400).json({ error: "No PDF uploaded yet." });

  try {
    const relevantChunks = await hybridSearch(question);
    const context = relevantChunks.join("\n\n---\n\n");

    // Set up SSE
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    const response = await axios.post(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        model: MODEL,
        stream: true,
        temperature: 0.4,
        messages: [
          {
            role: "system",
            content: `You are a helpful academic assistant. Answer questions based strictly on the provided document context. Be thorough and precise. If the answer is not in the context, say "This information is not available in the document."`,
          },
          {
            role: "user",
            content: `Document Context:\n${context}\n\nQuestion: ${question}`,
          },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json",
        },
        responseType: "stream",
      }
    );

    response.data.on("data", (chunk) => {
      const lines = chunk.toString().split("\n").filter((l) => l.trim());
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const data = line.slice(6);
          if (data === "[DONE]") {
            res.write("data: [DONE]\n\n");
            return;
          }
          try {
            const parsed = JSON.parse(data);
            const token = parsed.choices?.[0]?.delta?.content;
            if (token) {
              res.write(`data: ${JSON.stringify({ token })}\n\n`);
            }
          } catch {
            // skip malformed chunks
          }
        }
      }
    });

    response.data.on("end", () => {
      res.write("data: [DONE]\n\n");
      res.end();
    });

    response.data.on("error", (err) => {
      console.error("Stream error:", err);
      res.end();
    });
  } catch (err) {
    console.error(err.response?.data || err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: "Failed to answer question" });
    } else {
      res.end();
    }
  }
});

// Multi-query: array of questions, returns all answers
app.post("/multi-ask", async (req, res) => {
  const { questions } = req.body;
  if (!questions?.length) return res.status(400).json({ error: "No questions provided" });
  if (docState.chunks.length === 0) return res.status(400).json({ error: "No PDF uploaded yet." });

  try {
    const results = await Promise.all(
      questions.map(async (question) => {
        const relevantChunks = await hybridSearch(question, 6);
        const context = relevantChunks.join("\n\n---\n\n");

        const response = await axios.post(
          "https://api.groq.com/openai/v1/chat/completions",
          {
            model: MODEL,
            temperature: 0.4,
            messages: [
              {
                role: "system",
                content: `You are a helpful academic assistant. Answer concisely based on the provided document context only.`,
              },
              {
                role: "user",
                content: `Document Context:\n${context}\n\nQuestion: ${question}`,
              },
            ],
          },
          {
            headers: {
              Authorization: `Bearer ${GROQ_API_KEY}`,
              "Content-Type": "application/json",
            },
          }
        );
        return {
          question,
          answer: response.data.choices[0].message.content,
        };
      })
    );
    res.json({ results });
  } catch (err) {
    console.error(err.response?.data || err.message);
    res.status(500).json({ error: "Multi-query failed" });
  }
});

// Summarize — uses cached text, no re-parse
app.get("/summarize", async (req, res) => {
  if (!docState.fullText) return res.status(400).json({ error: "No PDF uploaded yet." });

  // Set up SSE streaming for summary too
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  try {
    // Use first ~8000 chars for summary (covers ~5-6 pages)
    const excerpt = docState.fullText.slice(0, 8000);

    const response = await axios.post(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        model: MODEL,
        stream: true,
        temperature: 0.3,
        messages: [
          {
            role: "system",
            content: `You are an academic summarization assistant. Create a clear, structured summary with: 1) Main topic/purpose, 2) Key concepts covered, 3) Important findings or conclusions. Use bullet points where helpful.`,
          },
          {
            role: "user",
            content: `Please summarize this document:\n\n${excerpt}`,
          },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json",
        },
        responseType: "stream",
      }
    );

    response.data.on("data", (chunk) => {
      const lines = chunk.toString().split("\n").filter((l) => l.trim());
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const data = line.slice(6);
          if (data === "[DONE]") {
            res.write("data: [DONE]\n\n");
            return;
          }
          try {
            const parsed = JSON.parse(data);
            const token = parsed.choices?.[0]?.delta?.content;
            if (token) res.write(`data: ${JSON.stringify({ token })}\n\n`);
          } catch {
            // skip
          }
        }
      }
    });

    response.data.on("end", () => {
      res.write("data: [DONE]\n\n");
      res.end();
    });
  } catch (err) {
    console.error(err.response?.data || err.message);
    res.end();
  }
});

app.listen(5000, () => console.log("🚀 Server running on http://localhost:5000"));