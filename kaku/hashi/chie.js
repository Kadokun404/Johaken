export class LlmAdapter {
  #config;
  #memory;

  constructor({ config, aiMemory }) {
    this.#config = config;
    this.#memory = aiMemory;
  }

  get provider() {
    if (this.#config.llm.geminiKey) return "gemini";
    if (this.#config.llm.openAiKey) return "openai";
    return null;
  }

  async #gemini(history, prompt) {
    const { geminiKey, geminiModel, systemPrompt } = this.#config.llm;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const contents = [
      ...history.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.text }]
      })),
      { role: "user", parts: [{ text: prompt }] }
    ];

    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `gemini http ${res.status}`);
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim();
    if (!text) throw new Error("empty response from gemini.");
    return text;
  }

  async #openai(history, prompt) {
    const { openAiUrl, openAiKey, openAiModel, systemPrompt } = this.#config.llm;
    const res = await fetch(`${openAiUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${openAiKey}`
      },
      body: JSON.stringify({
        model: openAiModel,
        messages: [
          { role: "system", content: systemPrompt },
          ...history.map((m) => ({ role: m.role, content: m.text })),
          { role: "user", content: prompt }
        ]
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `llm http ${res.status}`);
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error("empty response from provider.");
    return text;
  }

  async ask(userId, prompt) {
    const active = this.provider;
    if (!active) {
      throw new Error("no ai key set. add GEMINI_API_KEY or AI_API_KEY in .env.");
    }
    const clean = String(prompt || "").trim();
    if (!clean) throw new Error("prompt cannot be empty.");

    const hist = this.#memory.history(userId);
    const reply = active === "gemini" ? await this.#gemini(hist, clean) : await this.#openai(hist, clean);
    await this.#memory.append(userId, clean, reply, 20);
    return { provider: active, reply };
  }

  clear(userId) {
    return this.#memory.clear(userId);
  }

  exportData(userId) {
    return this.#memory.exportData(userId);
  }

  importData(userId, payload) {
    return this.#memory.importData(userId, payload);
  }
}
