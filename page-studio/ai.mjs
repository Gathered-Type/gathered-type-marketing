// Drafts Khmer landing-page copy from staff notes with Claude via OpenRouter.
// Staff review and edit the draft before publishing.
export const DEFAULT_MODEL = "anthropic/claude-sonnet-5.5";
const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

class Invalid extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
export function request(input) {
  if (!input || typeof input !== "object") throw new Invalid("Send the book details as JSON.");
  const r = {
    title: text(input.title, 200),
    englishTitle: text(input.englishTitle, 200),
    author: text(input.author, 200),
    about: text(input.about, 3000),
    audience: text(input.audience, 600),
    formats: {
      paperback: input.formats?.paperback === true,
      pdf: input.formats?.pdf === true,
      audio: ["km", "en"].includes(input.formats?.audio) ? input.formats.audio : null,
    },
  };
  if (!r.title) throw new Invalid("Add the book's Khmer title first.");
  if (r.about.length < 40)
    throw new Invalid("Write a few sentences about the book first (at least a couple of lines), so the AI has something true to work from.");
  return r;
}

// JSON schema for the reply (OpenRouter structured outputs).
const schema = {
  type: "object",
  additionalProperties: false,
  required: ["tagline", "summary", "introHeading", "intro", "themes", "audience", "closing"],
  properties: {
    tagline: { type: "string", description: "Short Khmer phrase under the title, 3 to 8 words" },
    summary: { type: "string", description: "1 or 2 Khmer sentences describing the book" },
    introHeading: { type: "string", description: "Short Khmer heading for the introduction, 2 to 5 words" },
    intro: { type: "string", description: "Khmer introduction paragraph, 2 to 4 sentences" },
    themes: {
      type: "array",
      minItems: 3,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "text"],
        properties: {
          title: { type: "string", description: "Khmer topic title, 2 to 6 words" },
          text: { type: "string", description: "One Khmer sentence explaining the topic" },
        },
      },
    },
    audience: { type: "string", description: "1 or 2 Khmer sentences on who the book is for" },
    closing: { type: "string", description: "One Khmer sentence inviting the reader to start" },
  },
};

export function messages(r, examples = []) {
  const shown = examples.slice(0, 4).map((b) => ({
    title: b.title,
    tagline: b.headline !== b.title ? b.headline : "",
    summary: b.summary,
    introHeading: b.introHeading,
    intro: b.intro,
    themes: (b.themes || []).map(([title, t]) => ({ title, text: t })),
    audience: b.audience,
    closing: b.closing,
  }));
  const formats = [
    r.formats.paperback && "printed paperback from the publisher’s shop",
    r.formats.pdf && "free Khmer PDF (readers give an email or phone number to download it)",
    r.formats.audio && `audiobook in ${r.formats.audio === "km" ? "Khmer" : "English"}`,
  ].filter(Boolean);
  const system = `You write landing-page text for an independent publisher of Khmer books.
Write natural, clear, warm modern Khmer for a general audience: simple words, short sentences, no slang, no hype.
Match the tone, length and structure of the example pages exactly.
Rules:
- Use ONLY facts from the staff notes and book details. Never invent page counts, dates, prices, quotes, endorsements, reviews, sales figures, awards or claims about the author.
- If the notes are thin, stay general rather than adding details.
- Khmer only, except names and English titles where they appear in the details.
- Do not mention prices or formats in the summary; the page shows them separately.
- Use citations only when the notes provide them.
Return JSON matching the schema.`;
  const user = `Example Gathered Type pages (style reference only, do not copy their content):
${JSON.stringify(shown, null, 1)}

The new book:
- Khmer title: ${r.title}
- English title: ${r.englishTitle || "(none)"}
- Author: ${r.author || "(not given)"}
- Formats: ${formats.join("; ") || "(not given)"}
${r.audience ? `- Who it is for (staff notes): ${r.audience}\n` : ""}
Staff notes about the book (may be in English or Khmer):
${r.about}

Write the page text for this book in Khmer.`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

const KHMER = /[ក-៿]/;
export function check(reply) {
  const out = {
    tagline: text(reply?.tagline, 120),
    summary: text(reply?.summary, 600),
    introHeading: text(reply?.introHeading, 120),
    intro: text(reply?.intro, 1500),
    themes: Array.isArray(reply?.themes)
      ? reply.themes.slice(0, 3).map((t) => [text(t?.title, 120), text(t?.text, 400)])
      : [],
    audience: text(reply?.audience, 600),
    closing: text(reply?.closing, 400),
  };
  const all = [out.tagline, out.summary, out.introHeading, out.intro, out.audience, out.closing, ...out.themes.flat()];
  if (out.themes.length !== 3 || all.some((v) => !v) || !all.every((v) => KHMER.test(v)))
    throw new Invalid("The AI reply was incomplete. Please try again, or write the text yourself.", 502);
  return out;
}

export function createSuggester({
  key = process.env.OPENROUTER_API_KEY || "",
  model = process.env.OPENROUTER_MODEL || DEFAULT_MODEL,
  endpoint = process.env.OPENROUTER_ENDPOINT || ENDPOINT,
  examples = [],
  referer = "https://publication.example",
  title = "Gathered Type new book page wizard",
  perHour = 30,
} = {}) {
  const recent = [];
  return {
    enabled: Boolean(key),
    model,
    async suggest(input) {
      if (!key) throw new Invalid("AI drafting is not set up yet. Write the text yourself, or ask the site admin to add the OpenRouter key.", 503);
      const r = request(input);
      const now = Date.now();
      while (recent.length && now - recent[0] > 3600000) recent.shift();
      if (recent.length >= perHour) throw new Invalid("AI drafting has been used a lot in the last hour. Please try again later.", 429);
      recent.push(now);
      let response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            "HTTP-Referer": referer,
            "X-Title": /^[\x20-\x7e]*$/.test(title) ? title : encodeURIComponent(title),
          },
          body: JSON.stringify({
            model,
            messages: messages(r, examples),
            temperature: 0.5,
            max_tokens: 2500,
            response_format: { type: "json_schema", json_schema: { name: "book_page_text", strict: true, schema } },
          }),
          signal: AbortSignal.timeout(90000),
        });
      } catch {
        throw new Invalid("The AI service could not be reached. Please try again, or write the text yourself.", 502);
      }
      if (!response.ok) {
        await response.arrayBuffer().catch(() => {});
        throw new Invalid(
          response.status === 401 || response.status === 402
            ? "The AI service rejected the site's key or has no credit. Ask the site admin to check OpenRouter."
            : "The AI service is busy. Please try again in a minute, or write the text yourself.",
          502,
        );
      }
      const data = await response.json();
      let reply;
      try {
        const content = data.choices?.[0]?.message?.content || "";
        reply = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      } catch {
        throw new Invalid("The AI reply could not be read. Please try again, or write the text yourself.", 502);
      }
      return check(reply);
    },
  };
}
