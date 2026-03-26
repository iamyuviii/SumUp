import express from "express";
import axios from "axios";
import dotenv from "dotenv";
import cors from "cors";
import multer from "multer";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {embedText } from './vector.js';
dotenv.config();

const app = express();
app.use(express.json());
app.use(cors());
const upload = multer({ storage: multer.memoryStorage() });
const GROQ_API_KEY = process.env.GROQ_API_KEY;

function cleanText(text) {
    return text
        .replace(/\s+/g, " ")
        .replace(/\n+/g, "\n")
        .trim();
}


function chunkText(text, chunkSize = 1200) {
  const sentences = text.split(".");
  const chunks = [];

  let current = "";

  for (let sentence of sentences) {
    if ((current + sentence).length > chunkSize) {
      chunks.push(current);
      current = sentence;
    } else {
      current += sentence + ".";
    }
  }

  if (current) chunks.push(current);

  return chunks;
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
  const words = query.toLowerCase().split(" ");
  return words.filter(word => chunk.toLowerCase().includes(word)).length;
}

async function hybridSearch(query) {
  const queryEmbedding = await embedText(query);

  const scored = storedChunks.map((chunk, i) => {
    const semantic = cosineSimilarity(queryEmbedding, storedEmbeddings[i]);
    const keyword = keywordScore(chunk, query);

    // combine both
    const score = semantic * 0.7 + keyword * 0.3;

    return { chunk, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(item => item.chunk);
}
let storedChunks = [];
let storedEmbeddings = [];

app.post("/ask", async (req, res) => {
  const { question } = req.body;

  if (!question) return res.status(400).json({ error: "No question provided" });
  if (storedChunks.length === 0) return res.status(400).json({ error: "No PDF uploaded yet. Please upload a PDF first." });

  try {
    const relevantChunks = await hybridSearch(question);
    const context = relevantChunks.join("\n");

    console.log("Selected chunks:", relevantChunks.length);

    const response = await axios.post(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        model: "llama-3.1-8b-instant",
        messages: [
          {
            role: "user",
            content: `Use the context below to answer the question.
If the answer is partially available, try to infer carefully.
If not found, say "Not in document".
Context:${context}
Question: ${question}`
          },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
        },
      }
    );

    res.json({
      answer: response.data.choices[0].message.content,
    });

  } catch (err) {
    console.error(err.response?.data || err.message);
    res.status(500).send("Error");
  }
});



app.post("/summarize", upload.single("file"), async (req, res) => {
    if (!req.file) return res.status(400).send("No file uploaded");

    try {
        const buffer = req.file.buffer;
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
        // console.log("Extracted length:", fullText.length);
        const cleaned = cleanText(fullText);


        // ⚠️ IMPORTANT: limit size (Groq token limit)
        const chunks = chunkText(cleaned);
        const firstChunks = chunks.slice(0, 3).join("\n");

        const response = await axios.post(
            "https://api.groq.com/openai/v1/chat/completions",
            {
                model: "llama-3.1-8b-instant", // switch to stable model
                messages: [
                    {
                        role: "user",
                        content: `Summarize this document:\n${firstChunks}`,
                    },
                ],
                temperature: 0.5,
            },
            {
                headers: {
                    Authorization: `Bearer ${GROQ_API_KEY}`,
                    "Content-Type": "application/json",
                },
            }
        );

        res.json({
            summary: response.data.choices[0].message.content,
        });

    } catch (err) {
        console.error(err.response?.data || err.message);
        res.status(500).send("Summarization failed");
    }
});


// In your route:
app.post("/upload-pdf", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).send("No file uploaded");

  try {
    const buffer = req.file.buffer;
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

    const cleaned = cleanText(fullText);
    const chunks = chunkText(cleaned);

    // 🔥 embed once
    storedChunks = chunks;
    storedEmbeddings = [];

    for (let chunk of chunks) {
      const embedding = await embedText(chunk);
      storedEmbeddings.push(embedding);
    }

    res.json({ message: "PDF processed and stored" });

  } catch (err) {
    console.error(err);
    res.status(500).send("Error");
  }
});


app.post("/chat", async (req, res) => {
    try {
        const { message } = req.body;

        const response = await axios.post(
            "https://api.groq.com/openai/v1/chat/completions",
            {
                model: "openai/gpt-oss-120b",
                messages: [{ role: "user", content: message }],
            },
            {
                headers: {
                    Authorization: `Bearer ${GROQ_API_KEY}`,
                    "Content-Type": "application/json",
                },
            }
        );

        res.json({
            reply: response.data.choices[0].message.content,
        });
    } catch (err) {
        console.error(err.response?.data || err.message);
        res.status(500).send("Error");
    }
});

app.listen(5000, () => console.log("Server running on port 5000"));