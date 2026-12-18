const API_KEY = "const API_KEY = "YOUR_OPENROUTER_KEY_HERE";";
const MODEL = "openrouter/free";

const SCHEMA = {
  type: "object",
  properties: {
    sentiment: { type: "string", enum: ["positive", "neutral", "negative"] },
    summary: { type: "string" }
  },
  required: ["sentiment", "summary"],
  additionalProperties: false
};

function validate(obj) {
  if (typeof obj.summary !== "string" || !obj.summary.trim()) return "summary must be a non-empty string";
  if (!["positive", "neutral", "negative"].includes(obj.sentiment)) return "sentiment must be positive, neutral, or negative";
  return null;
}

async function callOpenRouter(text, onChunk) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${API_KEY}`
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: "user", content: text }],
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "highlight_analysis",
            strict: true,
            schema: SCHEMA
          }
        },
        stream: true
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let accumulated = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) throw new Error(parsed.error.message || "OpenRouter error");
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            accumulated += delta;
            onChunk(accumulated);
          }
        } catch (e) { /* skip malformed SSE line */ }
      }
    }
    return accumulated;
  } finally {
    clearTimeout(timeout);
  }
}

async function callWithRetry(text) {
  const resultEl = document.getElementById("result");
  resultEl.textContent = "Calling OpenRouter...";

  let raw;
  try {
    raw = await callOpenRouter(text, (partial) => {
      resultEl.textContent = partial;
    });
  } catch (e) {
    resultEl.textContent = "Error: " + e.message;
    return;
  }

  if (!raw.trim()) {
    resultEl.textContent = "Error: empty response from OpenRouter";
    return;
  }

  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    resultEl.textContent = "Invalid JSON, retrying...";
    raw = await callOpenRouter(
      `${text}\n\nYour previous output was not valid JSON: ${e.message}. Return valid JSON matching the schema.`,
      (partial) => { resultEl.textContent = partial; }
    );
    obj = JSON.parse(raw);
  }

  const err = validate(obj);
  if (err) {
    resultEl.textContent = "Validation failed, retrying...";
    raw = await callOpenRouter(
      `${text}\n\nYour previous output was invalid: ${err}. Return valid JSON matching the schema.`,
      (partial) => { resultEl.textContent = partial; }
    );
    obj = JSON.parse(raw);
  }

  resultEl.textContent = JSON.stringify(obj, null, 2);
}

document.getElementById("save").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  chrome.scripting.executeScript(
    { target: { tabId: tab.id }, func: () => window.getSelection().toString().trim() },
    async (results) => {
      const text = results?.[0]?.result || "";
      if (!text) {
        alert("Select some text first");
        return;
      }
      const start = Date.now();
      await callWithRetry(text);
      const elapsed = Date.now() - start;
      const resultEl = document.getElementById("result");
      resultEl.textContent += `\n\nLatency: ${elapsed} ms`;
    }
  );
});
