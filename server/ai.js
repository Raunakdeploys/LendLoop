import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

const AI_MODEL = 'gemini-helium';
const AI_TIMEOUT_MS = 8000;

let sharedAi = null;
let sharedAudioAi = null;

function getClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!sharedAi) {
    sharedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAi;
}

// Dedicated v1beta client for gemini-3.5-transcribe (required by SDK 3.x/v1beta routing)
function getAudioClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!sharedAudioAi) {
    sharedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return sharedAudioAi;
}

const visionSchema = z.object({
  damaged: z.boolean(),
  confidence: z.number().min(0).max(1),
  observation: z.string().min(1).max(160),
  item_matches: z.boolean(),
});

const noteSchema = z.object({
  severity: z.enum(['none', 'minor', 'major']),
  category: z.enum(['cosmetic', 'functional', 'missing_part', 'other']),
});

function parseJsonDefensively(text) {
  if (!text || typeof text !== 'string') return null;
  let cleaned = text.trim();
  // Strip markdown code fences if present
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function runVisionCheck(ai, itemName, photoBuffer, mimeType) {
  const prompt = `You are inspecting a piece of shared equipment returned by a student. The item should be: "${itemName}". Look only at what is visible in the photo. Respond with JSON only, no other text: {"damaged": boolean, "confidence": number between 0 and 1, "observation": "at most 15 words", "item_matches": boolean}. "item_matches" is true if the photo plausibly shows this kind of item.`;

  const interaction = await ai.interactions.create({
    model: AI_MODEL,
    input: [
      {
        type: 'image',
        mime_type: mimeType || 'image/jpeg',
        data: photoBuffer.toString('base64'),
      },
      {
        type: 'text',
        text: prompt,
      },
    ],
    generation_config: {
      thinking_level: 'low',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          damaged: { type: 'boolean' },
          confidence: { type: 'number' },
          observation: { type: 'string' },
          item_matches: { type: 'boolean' },
        },
        required: ['damaged', 'confidence', 'observation', 'item_matches'],
      },
    },
    store: false,
  });

  const raw = parseJsonDefensively(interaction.output_text);
  const parsed = visionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Invalid vision response schema');
  }
  return parsed.data;
}

async function runNoteCheck(ai, noteText) {
  const prompt = `Classify this equipment return note. Respond with JSON only: {"severity": "none" | "minor" | "major", "category": "cosmetic" | "functional" | "missing_part" | "other"}. Note: "${noteText}"`;

  const interaction = await ai.interactions.create({
    model: AI_MODEL,
    input: prompt,
    generation_config: {
      thinking_level: 'minimal',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['none', 'minor', 'major'] },
          category: { type: 'string', enum: ['cosmetic', 'functional', 'missing_part', 'other'] },
        },
        required: ['severity', 'category'],
      },
    },
    store: false,
  });

  const raw = parseJsonDefensively(interaction.output_text);
  const parsed = noteSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Invalid note classification schema');
  }
  return parsed.data;
}

/**
 * Runs vision damage inspection and return note classification with an 8-second timeout.
 * Escalate-only rule: never blocks a return; failures are logged and return ai_status='FAILED'.
 */
export async function inspectReturn({ itemName, photoBuffer, photoMimeType, note }) {
  const ai = getClient();
  const hasPhoto = Boolean(photoBuffer && photoBuffer.length > 0);
  const trimmedNote = typeof note === 'string' ? note.trim() : '';

  if (!hasPhoto && !trimmedNote) {
    return { aiStatus: 'SKIPPED', verdict: null };
  }

  if (!ai) {
    return {
      aiStatus: 'FAILED',
      verdict: { error: 'GEMINI_API_KEY is not configured on the server.' },
    };
  }

  const runTasks = async () => {
    const [visionRes, noteRes] = await Promise.allSettled([
      hasPhoto ? runVisionCheck(ai, itemName, photoBuffer, photoMimeType) : Promise.resolve(null),
      trimmedNote ? runNoteCheck(ai, trimmedNote) : Promise.resolve(null),
    ]);

    const vision = visionRes.status === 'fulfilled' ? visionRes.value : null;
    const noteCheck = noteRes.status === 'fulfilled' ? noteRes.value : null;
    const errors = [];
    if (visionRes.status === 'rejected') {
      errors.push(`vision: ${visionRes.reason?.message || 'failed'}`);
    }
    if (noteRes.status === 'rejected') {
      errors.push(`note: ${noteRes.reason?.message || 'failed'}`);
    }

    const anyExpected = hasPhoto || Boolean(trimmedNote);
    const anySucceeded = Boolean(vision) || Boolean(noteCheck);

    if (anyExpected && !anySucceeded) {
      return {
        aiStatus: 'FAILED',
        verdict: { error: errors.join('; ') || 'AI inspection failed' },
      };
    }

    return {
      aiStatus: 'DONE',
      verdict: {
        model: AI_MODEL,
        vision,
        note: noteCheck,
        partialErrors: errors.length > 0 ? errors : undefined,
        checkedAt: Date.now(),
      },
    };
  };

  let timer;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('AI inspection timed out (8s)')), AI_TIMEOUT_MS);
    });
    return await Promise.race([runTasks(), timeoutPromise]);
  } catch (err) {
    console.error('[LENDLOOP AI] Inspection failed open:', err?.message || err);
    return {
      aiStatus: 'FAILED',
      verdict: { error: err?.message || 'timeout' },
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Transcribes a borrower's spoken return note (English, Hindi, Bengali, etc.)
 * via gemini-3.5-transcribe and classifies its severity via gemini-helium.
 */
export async function transcribeVoiceNote(audioBuffer, mimeType = 'audio/webm') {
  const audioAi = getAudioClient();
  if (!audioAi) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  // Strip codecs parameter (e.g. "audio/webm;codecs=opus" -> "audio/webm")
  const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim();

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.5-transcribe',
    input: [
      {
        type: 'audio',
        data: audioBuffer.toString('base64'),
        mime_type: cleanMime,
      },
      {
        type: 'text',
        text: 'Transcribe this short equipment return note accurately. Output only the plain transcript in English (translate briefly if spoken in Hindi or Bengali, preserving the exact condition issue).',
      },
    ],
    store: false,
  });

  const transcript = String(interaction.output_text || '').trim();
  if (!transcript) {
    throw new Error('No speech detected in the recording.');
  }

  let classification = null;
  const textAi = getClient();
  if (textAi) {
    try {
      classification = await runNoteCheck(textAi, transcript);
    } catch (err) {
      console.error('[LENDLOOP AI] Voice note classification skipped:', err?.message || err);
    }
  }

  return { transcript, classification };
}
