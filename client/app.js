const API = "http://localhost:5000";

// ── State ──────────────────────────────────────────────────────────────────────
let currentMode = "chat";
let isStreaming = false;

// ── DOM refs ───────────────────────────────────────────────────────────────────
const dropZone       = document.getElementById("dropZone");
const pdfInput       = document.getElementById("pdfInput");
const dropText       = document.getElementById("dropText");
const uploadProgress = document.getElementById("uploadProgress");
const progressBar    = document.getElementById("progressBar");
const progressLabel  = document.getElementById("progressLabel");

const docCard      = document.getElementById("docCard");
const docFilename  = document.getElementById("docFilename");
const statPages    = document.getElementById("statPages");
const statChunks   = document.getElementById("statChunks");
const btnSummarize = document.getElementById("btnSummarize");

const modeNav   = document.getElementById("modeNav");
const modeChat  = document.getElementById("modeChat");
const modeMulti = document.getElementById("modeMulti");

const emptyState = document.getElementById("emptyState");
const chatView   = document.getElementById("chatView");
const multiView  = document.getElementById("multiView");
const chatTitle  = document.getElementById("chatTitle");

const messages   = document.getElementById("messages");
const chatInput  = document.getElementById("chatInput");
const btnSend    = document.getElementById("btnSend");
const btnClearChat = document.getElementById("btnClearChat");

const multiQuestions = document.getElementById("multiQuestions");
const btnAddQ        = document.getElementById("btnAddQ");
const btnRunMulti    = document.getElementById("btnRunMulti");
const multiResults   = document.getElementById("multiResults");

// ── Markdown Parser ───────────────────────────────────────────────────────────
function parseMarkdown(text) {
  // Escape raw HTML first to prevent XSS
  const escape = (s) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

  const lines = text.split("\n");
  let html = "";
  let inUl = false, inOl = false;

  const closeList = () => {
    if (inUl) { html += "</ul>"; inUl = false; }
    if (inOl) { html += "</ol>"; inOl = false; }
  };

  const inlineFormat = (s) => {
    return escape(s)
      // **bold**
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      // *italic* or _italic_
      .replace(/\*(.+?)\*/g, "<em>$1</em>")
      .replace(/_(.+?)_/g, "<em>$1</em>")
      // `inline code`
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();

    // H1
    if (/^# (.+)/.test(line)) {
      closeList();
      html += `<h2>${inlineFormat(line.slice(2))}</h2>`;

    // H2
    } else if (/^## (.+)/.test(line)) {
      closeList();
      html += `<h3>${inlineFormat(line.slice(3))}</h3>`;

    // H3
    } else if (/^### (.+)/.test(line)) {
      closeList();
      html += `<h4>${inlineFormat(line.slice(4))}</h4>`;

    // Horizontal rule
    } else if (/^(-{3,}|\*{3,})$/.test(line)) {
      closeList();
      html += "<hr>";

    // Unordered list: -, *, •
    } else if (/^[-*•] (.+)/.test(line)) {
      if (inOl) { html += "</ol>"; inOl = false; }
      if (!inUl) { html += "<ul>"; inUl = true; }
      html += `<li>${inlineFormat(line.replace(/^[-*•] /, ""))}</li>`;

    // Numbered list: 1. 2. etc
    } else if (/^\d+[.)]\ (.+)/.test(line)) {
      if (inUl) { html += "</ul>"; inUl = false; }
      if (!inOl) { html += "<ol>"; inOl = true; }
      html += `<li>${inlineFormat(line.replace(/^\d+[.)] /, ""))}</li>`;

    // Blank line → close lists, add paragraph break
    } else if (line === "") {
      closeList();
      // Only add spacer if not at start/end
      if (html && !html.endsWith("<br>") && !html.endsWith("</ul>") && !html.endsWith("</ol>") && !html.endsWith("</h2>") && !html.endsWith("</h3>") && !html.endsWith("</h4>") && !html.endsWith("<hr>")) {
        html += "<br>";
      }

    // Normal paragraph line
    } else {
      closeList();
      html += `<p>${inlineFormat(line)}</p>`;
    }
  }

  closeList();
  return html;
}

// ── Toast ──────────────────────────────────────────────────────────────────────
function toast(msg, type = "info") {
  let container = document.querySelector(".toast-container");
  if (!container) {
    container = document.createElement("div");
    container.className = "toast-container";
    document.body.appendChild(container);
  }
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// ── Upload Logic ───────────────────────────────────────────────────────────────
function showProgress(label) {
  uploadProgress.hidden = false;
  progressBar.style.width = "0%";
  progressBar.classList.add("indeterminate");
  progressLabel.textContent = label;
}

function hideProgress() {
  uploadProgress.hidden = true;
  progressBar.classList.remove("indeterminate");
}

async function handleFile(file) {
  if (!file || file.type !== "application/pdf") {
    toast("Please upload a PDF file.", "error");
    return;
  }

  // Update UI
  dropText.textContent = file.name;
  showProgress("Extracting & embedding…");
  docCard.hidden = true;

  const formData = new FormData();
  formData.append("file", file);

  try {
    const res = await fetch(`${API}/upload-pdf`, {
      method: "POST",
      body: formData,
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || "Upload failed");
    }

    const data = await res.json();
    hideProgress();

    // Show doc card
    docFilename.textContent = data.filename;
    statPages.textContent   = data.pageCount;
    statChunks.textContent  = data.chunkCount;
    docCard.hidden = false;
    modeNav.hidden = false;

    // Show main panel
    emptyState.hidden = true;
    chatTitle.textContent  = `Ask about "${data.filename}"`;
    switchMode("chat");

    toast(`✅ ${data.filename} ready — ${data.chunkCount} chunks indexed`, "success");

    // Clear chat history for new document
    messages.innerHTML = "";

  } catch (err) {
    hideProgress();
    dropText.textContent = "Drop your PDF here";
    toast(err.message, "error");
  }
}

// Drag-and-drop
dropZone.addEventListener("click", () => pdfInput.click());
dropZone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") pdfInput.click(); });

pdfInput.addEventListener("change", (e) => {
  if (e.target.files[0]) handleFile(e.target.files[0]);
  pdfInput.value = "";
});

dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragging"); });
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragging"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragging");
  const file = e.dataTransfer.files[0];
  if (file) handleFile(file);
});

// ── Mode Switching ─────────────────────────────────────────────────────────────
function switchMode(mode) {
  currentMode = mode;
  chatView.hidden  = mode !== "chat";
  multiView.hidden = mode !== "multi";
  emptyState.hidden = true;

  modeChat.classList.toggle("active",  mode === "chat");
  modeMulti.classList.toggle("active", mode === "multi");
}

modeChat.addEventListener("click",  () => switchMode("chat"));
modeMulti.addEventListener("click", () => switchMode("multi"));

// ── Chat ───────────────────────────────────────────────────────────────────────
function addMessage(role, text = "") {
  const wrap = document.createElement("div");
  wrap.className = `message ${role}`;

  const avatar = document.createElement("div");
  avatar.className = "msg-avatar";
  avatar.textContent = role === "user" ? "🧑" : "🤖";

  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";

  if (role === "ai" && text === "") {
    // Typing indicator placeholder
    const ind = document.createElement("div");
    ind.className = "typing-indicator";
    ["","",""].forEach(() => {
      const dot = document.createElement("div");
      dot.className = "typing-dot";
      ind.appendChild(dot);
    });
    bubble.appendChild(ind);
  } else {
    bubble.textContent = text;
  }

  wrap.appendChild(avatar);
  wrap.appendChild(bubble);

  // Add copy button for AI messages
  if (role === "ai" && text) {
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    const copyBtn = document.createElement("button");
    copyBtn.className = "btn-copy";
    copyBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;
    copyBtn.addEventListener("click", () => {
      navigator.clipboard.writeText(bubble.textContent);
      copyBtn.textContent = "✓ Copied";
      setTimeout(() => { copyBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`; }, 2000);
    });
    actions.appendChild(copyBtn);
    wrap.appendChild(actions);
  }

  messages.appendChild(wrap);
  messages.scrollTop = messages.scrollHeight;
  return { wrap, bubble };
}

function streamIntoElement(bubble) {
  // Replace typing indicator with empty text + cursor
  bubble.innerHTML = "";
  const cursor = document.createElement("span");
  cursor.className = "streaming-cursor";
  bubble.appendChild(cursor);

  return {
    append(token) {
      // Insert before cursor
      const text = document.createTextNode(token);
      bubble.insertBefore(text, cursor);
      messages.scrollTop = messages.scrollHeight;
    },
    done(fullText) {
      // Render as formatted markdown
      bubble.innerHTML = parseMarkdown(fullText);

      // Add copy button (copies raw plain text)
      const actions = document.createElement("div");
      actions.className = "msg-actions";
      const copyBtn = document.createElement("button");
      copyBtn.className = "btn-copy";
      copyBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`;
      copyBtn.addEventListener("click", () => {
        navigator.clipboard.writeText(fullText);
        copyBtn.textContent = "✓ Copied";
        setTimeout(() => { copyBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy`; }, 2000);
      });
      actions.appendChild(copyBtn);
      bubble.parentElement.appendChild(actions);
    }
  };
}

async function sendQuestion() {
  const q = chatInput.value.trim();
  if (!q || isStreaming) return;

  isStreaming = true;
  btnSend.disabled = true;
  chatInput.value = "";
  chatInput.style.height = "auto";

  addMessage("user", q);
  const { bubble } = addMessage("ai", "");
  const streamer = streamIntoElement(bubble);

  let fullText = "";

  try {
    const res = await fetch(`${API}/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: q }),
    });

    if (!res.ok) {
      const err = await res.json();
      bubble.innerHTML = `<p>⚠️ ${err.error}</p>`;
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop(); // keep incomplete line

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") {
          streamer.done(fullText);
          return;
        }
        try {
          const parsed = JSON.parse(data);
          if (parsed.token) {
            fullText += parsed.token;
            streamer.append(parsed.token);
          }
        } catch {
          // skip
        }
      }
    }

    streamer.done(fullText);

  } catch (err) {
    bubble.innerHTML = `<p>⚠️ Connection error: ${err.message}</p>`;
  } finally {
    isStreaming = false;
    btnSend.disabled = false;
    chatInput.focus();
  }
}

btnSend.addEventListener("click", sendQuestion);

chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendQuestion();
  }
});

// Auto-resize textarea
chatInput.addEventListener("input", () => {
  chatInput.style.height = "auto";
  chatInput.style.height = Math.min(chatInput.scrollHeight, 160) + "px";
});

btnClearChat.addEventListener("click", () => {
  messages.innerHTML = "";
  toast("Chat cleared", "info");
});

// ── Summarize ──────────────────────────────────────────────────────────────────
btnSummarize.addEventListener("click", async () => {
  switchMode("chat");
  chatTitle.textContent = "Document Summary";

  // Show summary request as user message
  addMessage("user", "Please summarize this document.");
  const { bubble } = addMessage("ai", "");
  const streamer = streamIntoElement(bubble);
  let fullText = "";

  btnSummarize.disabled = true;

  try {
    const res = await fetch(`${API}/summarize`);

    if (!res.ok) {
      bubble.innerHTML = "<p>⚠️ Failed to generate summary.</p>";
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") { streamer.done(fullText); return; }
        try {
          const parsed = JSON.parse(data);
          if (parsed.token) { fullText += parsed.token; streamer.append(parsed.token); }
        } catch { /* skip */ }
      }
    }

    streamer.done(fullText);
  } catch (err) {
    bubble.innerHTML = `<p>⚠️ ${err.message}</p>`;
  } finally {
    btnSummarize.disabled = false;
  }
});

// ── Multi-Query ────────────────────────────────────────────────────────────────
function updateQNumbers() {
  document.querySelectorAll(".multi-q-row").forEach((row, i) => {
    row.querySelector(".q-num").textContent = i + 1;
    row.querySelector(".multi-q-input").setAttribute("aria-label", `Question ${i + 1}`);
    row.querySelector(".multi-q-input").placeholder = `Enter question ${i + 1}…`;
  });
}

function addQuestionRow() {
  const idx = document.querySelectorAll(".multi-q-row").length;
  const row = document.createElement("div");
  row.className = "multi-q-row";
  row.dataset.index = idx;
  row.innerHTML = `
    <span class="q-num">${idx + 1}</span>
    <input type="text" class="multi-q-input" placeholder="Enter question ${idx + 1}…" aria-label="Question ${idx + 1}" />
    <button class="btn-remove-q" title="Remove" aria-label="Remove question">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
    </button>`;
  row.querySelector(".btn-remove-q").addEventListener("click", () => { row.remove(); updateQNumbers(); });
  multiQuestions.appendChild(row);
  row.querySelector(".multi-q-input").focus();
}

// Attach remove listeners to initial rows
document.querySelectorAll(".btn-remove-q").forEach((btn) => {
  btn.addEventListener("click", () => { btn.closest(".multi-q-row").remove(); updateQNumbers(); });
});

btnAddQ.addEventListener("click", addQuestionRow);

btnRunMulti.addEventListener("click", async () => {
  const inputs = [...document.querySelectorAll(".multi-q-input")];
  const questions = inputs.map((inp) => inp.value.trim()).filter(Boolean);

  if (!questions.length) {
    toast("Add at least one question!", "error");
    return;
  }

  btnRunMulti.disabled = true;
  btnRunMulti.textContent = "Running…";
  multiResults.hidden = false;
  multiResults.innerHTML = "";

  // Show loading placeholders
  questions.forEach((q, i) => {
    const card = document.createElement("div");
    card.className = "multi-result-card";
    card.id = `result-card-${i}`;
    card.style.animationDelay = `${i * 0.05}s`;
    card.innerHTML = `
      <div class="result-q">
        <span class="result-q-badge">Q${i + 1}</span>
        <span class="result-q-text">${q}</span>
      </div>
      <div class="result-a loading" id="result-a-${i}">
        <div class="spinner"></div> Getting answer…
      </div>`;
    multiResults.appendChild(card);
  });

  try {
    const res = await fetch(`${API}/multi-ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questions }),
    });

    if (!res.ok) {
      const err = await res.json();
      toast(err.error, "error");
      return;
    }

    const data = await res.json();
    data.results.forEach((item, i) => {
      const ansEl = document.getElementById(`result-a-${i}`);
      ansEl.classList.remove("loading");
      ansEl.innerHTML = parseMarkdown(item.answer);
    });

    toast(`✅ ${questions.length} answers ready`, "success");

  } catch (err) {
    toast(err.message, "error");
  } finally {
    btnRunMulti.disabled = false;
    btnRunMulti.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg> Run All`;
  }
});

// ── Restore doc state on reload ────────────────────────────────────────────────
async function checkExistingDoc() {
  try {
    const res = await fetch(`${API}/doc-info`);
    const data = await res.json();
    if (data.loaded) {
      docFilename.textContent = data.filename;
      statPages.textContent   = data.pageCount;
      statChunks.textContent  = data.chunkCount;
      docCard.hidden  = false;
      modeNav.hidden  = false;
      dropText.textContent = data.filename;
      emptyState.hidden = true;
      switchMode("chat");
      chatTitle.textContent = `Ask about "${data.filename}"`;
      toast(`📄 ${data.filename} still loaded`, "info");
    }
  } catch {
    // server not up yet, ignore
  }
}

checkExistingDoc();
