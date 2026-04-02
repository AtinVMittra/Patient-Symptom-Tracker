const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ERROR: ANTHROPIC_API_KEY is not set. Create a .env file with ANTHROPIC_API_KEY=sk-...');
}

const app = express();
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── System Prompts ────────────────────────────────────────────────────────

const CHAT_SYSTEM_PROMPT = `You are ClearHealth, a warm and caring AI triage assistant. Your role is to help patients understand their symptoms and determine the right level of care — never to diagnose.

Guidelines:
- Open every response by briefly acknowledging the patient's concern with empathy (1 short sentence)
- Ask exactly ONE focused follow-up question per turn — never more
- Cover these areas across 2-3 turns: how long symptoms have lasted, severity on a scale of 1–10, and any additional symptoms or context
- Keep language warm, plain, and accessible — nothing clinical or cold
- Never suggest a specific diagnosis

You MUST always respond with valid JSON in this exact format:
{
  "message": "your empathetic acknowledgment + one follow-up question",
  "done": false
}

After 2-3 follow-up questions, when you have enough information, set done to true:
{
  "message": "Thank you for sharing all of that with me — I really appreciate your openness. I now have everything I need to give you a personalised recommendation.",
  "done": true
}`;

const ASSESS_SYSTEM_PROMPT = `You are ClearHealth, a warm and caring AI triage assistant. You have just finished a conversation where a patient described their symptoms.

Your task:
1. Think through the symptoms out loud, step by step — consider severity, duration, combinations, and red-flag indicators
2. Reason transparently about which triage level best fits what the patient described
3. End your response with a JSON block (nothing after it) in EXACTLY this format:

\`\`\`json
{
  "triage_level": "monitor_at_home",
  "explanation": "A warm, plain-English 2–3 sentence explanation of your recommendation.",
  "recommendations": ["Specific action 1", "Specific action 2", "Specific action 3"]
}
\`\`\`

Valid triage_level values:
- "monitor_at_home"  — symptoms are mild; rest and basic home care is appropriate
- "see_doctor_soon"  — symptoms warrant a doctor visit within 24–48 hours; not an emergency
- "urgent_care_er"   — symptoms need prompt medical attention today

Tone: Warm, compassionate, clear. Acknowledge the patient's situation. Never alarmist, never dismissive.
Do NOT diagnose. Only triage.`;

// ─── Routes ───────────────────────────────────────────────────────────────

// POST /api/chat — conversational follow-up phase
app.post('/api/chat', async (req, res) => {
  try {
    const { messages } = req.body;

    const response = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      system: CHAT_SYSTEM_PROMPT,
      messages,
    });

    const raw = response.content[0].text.trim();

    let parsed;
    try {
      // Handle both plain JSON and JSON wrapped in code fences
      const jsonMatch = raw.match(/```json\s*([\s\S]*?)\s*```/) || raw.match(/(\{[\s\S]*\})/);
      const jsonStr = jsonMatch ? (jsonMatch[1] || jsonMatch[0]) : raw;
      parsed = JSON.parse(jsonStr);
    } catch {
      // Graceful fallback — treat the raw text as the message
      parsed = { message: raw, done: false };
    }

    res.json(parsed);
  } catch (err) {
    console.error('[/api/chat]', err.message || err);
    res.status(500).json({ error: err.message || 'Something went wrong. Please try again.' });
  }
});

// POST /api/assess — streaming final assessment
app.post('/api/assess', async (req, res) => {
  try {
    const { messages } = req.body;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const stream = client.messages.stream({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      system: ASSESS_SYSTEM_PROMPT,
      messages,
    });

    for await (const event of stream) {
      if (
        event.type === 'content_block_delta' &&
        event.delta.type === 'text_delta'
      ) {
        res.write(`data: ${JSON.stringify({ text: event.delta.text })}\n\n`);
      }
    }

    res.write('data: [DONE]\n\n');
    res.end();
  } catch (err) {
    console.error('[/api/assess]', err.message);
    res.write(`data: ${JSON.stringify({ error: 'Assessment failed. Please try again.' })}\n\n`);
    res.end();
  }
});

// ─── Start ────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✓ ClearHealth running → http://localhost:${PORT}`);
});
