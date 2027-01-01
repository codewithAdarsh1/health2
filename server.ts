import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { detectEmergencyRedFlags } from './src/lib/safetyGuard.ts';
import {
  connectWhatsApp,
  disconnectWhatsApp,
  getIncomingDoctorReplies,
  getWaStatus,
  resumeWhatsAppIfSaved,
  sendWhatsAppMessage,
} from './src/server/whatsappBaileys.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
    timeout: 9000,
  },
});

// Instant circuit-breaker so Free Tier 429 (10 TTS req/day) fails in <1ms instead of hanging 32s retrying
let geminiTtsCooldownUntil = 0;
let cachedElevenVoiceId: string | null = null;
let lastElevenLabsStatus: { ok: boolean; status?: number; message?: string; voiceId?: string; model?: string } = {
  ok: false,
};

function markGeminiTtsIfQuota(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('429') || msg.includes('too_many_requests') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Rate limit exceeded')) {
    geminiTtsCooldownUntil = Date.now() + 15 * 60 * 1000;
  }
}

async function resolveElevenLabsVoiceId(apiKey: string): Promise<string> {
  const configured = process.env.ELEVENLABS_VOICE_ID?.trim();
  if (configured) return configured;
  if (cachedElevenVoiceId) return cachedElevenVoiceId;

  // Fallback voice lookup works even if the legacy default Rachel voice is unavailable on free tier
  try {
    const res = await fetch('https://api.elevenlabs.io/v1/voices', {
      headers: { 'xi-api-key': apiKey },
    });
    if (res.ok) {
      const data = (await res.json()) as { voices?: Array<{ voice_id?: string; category?: string }> };
      const voices = Array.isArray(data.voices) ? data.voices : [];
      const firstPremade = voices.find((v) => v.voice_id && v.category === 'premade') || voices.find((v) => v.voice_id);
      if (firstPremade?.voice_id) {
        cachedElevenVoiceId = firstPremade.voice_id;
        return firstPremade.voice_id;
      }
    }
  } catch {
    // ignore lookup failure, fall back to standard voice ID below
  }
  return 'JBFqnCBsd6RMkjVDRZzb'; // George — standard public multilingual premade voice
}

function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

async function synthesizeElevenLabs(
  text: string,
  stream: boolean,
  language: 'en' | 'ne' = 'en',
): Promise<{ buffer: Buffer; voiceId: string; model: string } | null> {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) {
    lastElevenLabsStatus = { ok: false, message: 'ELEVENLABS_API_KEY not set on server.' };
    return null;
  }

  const isNepali = language === 'ne' || containsDevanagari(text);
  // Prefer a warm, expressive voice; George/Sarah are reliable public voices
  const candidateVoices = Array.from(
    new Set([
      process.env.ELEVENLABS_VOICE_ID?.trim() || '',
      cachedElevenVoiceId || '',
      'EXAVITQu4vr4xnSDxMaL', // Sarah — warm, clear conversational voice
      'JBFqnCBsd6RMkjVDRZzb', // George — multilingual male fallback
    ].filter(Boolean)),
  );
  // CRITICAL: Only eleven_v3 natively supports Nepali! Flash v2.5 & Multilingual v2 butcher Nepali into a flat accent.
  const candidateModels = isNepali
    ? ['eleven_v3']
    : ['eleven_flash_v2_5', 'eleven_v3', 'eleven_multilingual_v2'];

  if (!cachedElevenVoiceId && !process.env.ELEVENLABS_VOICE_ID?.trim()) {
    const discovered = await resolveElevenLabsVoiceId(apiKey);
    if (discovered && !candidateVoices.includes(discovered)) candidateVoices.unshift(discovered);
  }

  let lastStatus = 0;
  let lastMsg = '';

  for (const voiceId of candidateVoices.slice(0, 2)) {
    for (const modelId of candidateModels) {
      try {
        const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}${stream ? '/stream' : ''}?output_format=mp3_44100_128`;
        const payload: Record<string, unknown> = {
          text,
          model_id: modelId,
          voice_settings: {
            stability: modelId === 'eleven_v3' ? 0.5 : 0.45,
            similarity_boost: 0.78,
            style: modelId === 'eleven_v3' ? 0.25 : 0.15,
            use_speaker_boost: true,
          },
        };
        if (isNepali && modelId === 'eleven_v3') {
          payload.language_code = 'ne';
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify(payload),
        });

        if (res.ok) {
          const buffer = Buffer.from(await res.arrayBuffer());
          if (buffer.length > 0) {
            cachedElevenVoiceId = voiceId;
            lastElevenLabsStatus = { ok: true, status: 200, voiceId, model: modelId };
            return { buffer, voiceId, model: modelId };
          }
        }

        lastStatus = res.status;
        const rawErr = await res.text().catch(() => '');
        lastMsg = rawErr.slice(0, 240);
        console.warn('[ElevenLabs TTS non-OK]', res.status, voiceId, modelId, lastMsg);

        if (res.status === 401 || res.status === 429) {
          lastElevenLabsStatus = { ok: false, status: res.status, message: lastMsg };
          return null;
        }
        if (res.status === 404 && /voice/i.test(lastMsg)) break;
        if (res.status === 402 && /voice|library/i.test(lastMsg)) break;
      } catch (err) {
        lastMsg = err instanceof Error ? err.message : String(err);
        console.warn('[ElevenLabs TTS network error]', lastMsg);
      }
    }
  }

  lastElevenLabsStatus = { ok: false, status: lastStatus || 500, message: lastMsg || 'ElevenLabs synthesis failed' };
  return null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

const app = express();
app.use(express.json({ limit: '25mb' }));

function requireApiKey(res: express.Response): boolean {
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      code: 'API_KEY_MISSING',
    });
    return false;
  }
  return true;
}

function handleGeminiError(res: express.Response, err: unknown, fallbackMsg: string) {
  const message = err instanceof Error ? err.message : String(err);
  console.error('[Gemini Error]', message);
  const statusMatch = message.match(/\b(400|401|403|404|429|500|503)\b/);
  const status = statusMatch ? Number(statusMatch[1]) : 500;
  let userMessage = fallbackMsg;
  if (status === 403 || message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED')) {
    userMessage = 'API key was rejected. Please check GEMINI_API_KEY in Settings > Secrets.';
  } else if (status === 429 || message.includes('RESOURCE_EXHAUSTED')) {
    userMessage = 'AI quota limit reached. Please wait a moment and try again.';
  }
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: userMessage,
    detail: message,
  });
}

const DOCUMENT_ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Short plain-language summary of what was found across the uploaded documents.' },
    documentTypes: {
      type: 'array',
      items: {
        type: 'string',
        enum: ['prescription', 'lab_report', 'patient_card', 'bill', 'visit_note', 'other'],
      },
    },
    patient: {
      type: 'object',
      properties: {
        fullName: { type: 'string' },
        ageYears: { type: 'number' },
        sex: { type: 'string' },
        patientId: { type: 'string' },
        bloodGroup: { type: 'string' },
        phone: { type: 'string' },
        hospitalName: { type: 'string' },
        allergies: { type: 'array', items: { type: 'string' } },
      },
    },
    medicines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          brand: { type: 'string' },
          genericName: { type: 'string' },
          strength: { type: 'string' },
          form: { type: 'string' },
          dose: { type: 'string' },
          times: { type: 'array', items: { type: 'string' }, description: '24-hour times such as 08:00, 14:00, 20:00' },
          days: { type: 'string', description: 'daily or specific weekdays like sun' },
          durationDays: { type: 'number' },
          releaseType: { type: 'string', enum: ['immediate', 'sustained', 'extended', 'delayed', 'unknown'] },
          instructions: { type: 'string' },
          purpose: { type: 'string' },
          confidence: { type: 'number', description: '0 to 1 extraction confidence' },
        },
        required: ['genericName', 'dose', 'confidence'],
      },
    },
    labReports: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          panelName: { type: 'string' },
          testName: { type: 'string' },
          value: { type: 'string' },
          unit: { type: 'string' },
          referenceRange: { type: 'string' },
          status: { type: 'string', enum: ['normal', 'low', 'high', 'critical'] },
          note: { type: 'string' },
          reportDate: { type: 'string' },
        },
        required: ['testName', 'value', 'status'],
      },
    },
    visit: {
      type: 'object',
      properties: {
        visitDate: { type: 'string' },
        doctorName: { type: 'string' },
        clinicName: { type: 'string' },
        diagnosis: { type: 'string' },
        advice: { type: 'array', items: { type: 'string' } },
        followUpDate: { type: 'string' },
      },
    },
    billing: {
      type: 'object',
      properties: {
        providerName: { type: 'string' },
        invoiceNumber: { type: 'string' },
        billDate: { type: 'string' },
        currency: { type: 'string' },
        encounterType: { type: 'string', enum: ['opd', 'ipd', 'pharmacy', 'lab', 'imaging', 'emergency'] },
        diagnosisMentioned: { type: 'string' },
        hasItemizedReceipt: { type: 'boolean' },
        hasDoctorStamp: { type: 'boolean' },
        taxAmount: { type: 'number' },
        discountAmount: { type: 'number' },
        totalAmount: { type: 'number' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              category: {
                type: 'string',
                enum: ['consultation', 'pharmacy', 'lab', 'imaging', 'room', 'procedure', 'consumable', 'administrative', 'wellness'],
              },
              quantity: { type: 'number' },
              unitPrice: { type: 'number' },
              amount: { type: 'number' },
            },
            required: ['description', 'category', 'amount'],
          },
        },
      },
    },
  },
  required: ['summary', 'documentTypes'],
} as const;

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    elevenLabsConfigured: Boolean(process.env.ELEVENLABS_API_KEY),
    elevenLabsStatus: lastElevenLabsStatus,
  });
});

app.get('/api/tts/status', async (_req, res) => {
  const hasKey = Boolean(process.env.ELEVENLABS_API_KEY?.trim());
  res.json({
    elevenLabsConfigured: hasKey,
    elevenLabsStatus: lastElevenLabsStatus,
    geminiCooldownActive: Date.now() < geminiTtsCooldownUntil,
  });
});

app.post('/api/documents/analyze', async (req, res) => {
  if (!requireApiKey(res)) return;
  try {
    const { files = [], notes = '', language = 'en' } = req.body as {
      files?: Array<{ name?: string; mimeType?: string; data?: string }>;
      notes?: string;
      language?: 'en' | 'ne';
    };

    const validFiles = Array.isArray(files)
      ? files.filter((f) => f && typeof f.data === 'string' && f.data.length > 0 && typeof f.mimeType === 'string')
      : [];

    if (validFiles.length === 0 && !String(notes || '').trim()) {
      res.status(400).json({ error: 'Upload at least one image/PDF file or paste document text to analyze.' });
      return;
    }

    const contentBlocks: Array<Record<string, unknown>> = [];

    for (const file of validFiles.slice(0, 6)) {
      const cleanBase64 = file.data!.includes(',') ? file.data!.split(',')[1]! : file.data!;
      if (file.mimeType === 'application/pdf') {
        contentBlocks.push({
          type: 'document',
          mime_type: 'application/pdf',
          data: cleanBase64,
        });
      } else if (file.mimeType!.startsWith('image/')) {
        contentBlocks.push({
          type: 'image',
          mime_type: file.mimeType,
          data: cleanBase64,
        });
      } else {
        const decodedText = Buffer.from(cleanBase64, 'base64').toString('utf8').slice(0, 12000);
        contentBlocks.push({
          type: 'text',
          text: `Document (${file.name || 'text-file'}):\n${decodedText}`,
        });
      }
    }

    contentBlocks.push({
      type: 'text',
      text: [
        `Analyze all attached medical documents/images and optional text notes.`,
        `Automatically classify and divide the extracted data into structured sections: patient details, prescriptions/medicines, lab report items, doctor visit note, and billing invoice line items.`,
        `Output summary and plain-language notes in ${language === 'ne' ? 'simple Nepali (Devanagari)' : 'clear simple English'}.`,
        `IMPORTANT: Do NOT invent missing numbers or diagnoses. Never recommend changing a dose. If a prescription mentions daily schedules (OD/BD/TDS), convert to standard 24h times (OD=08:00, BD=08:00/20:00, TDS=08:00/14:00/20:00). For billing, preserve exact itemized amounts, currency (default NPR if Rs/रू is shown, else USD/INR), and detect whether an itemized receipt and doctor stamp/signature are present.`,
        notes ? `User notes:\n${String(notes).slice(0, 4000)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: contentBlocks as any,
      system_instruction:
        'You are a careful medical records organizer. Extract and divide patient information, medicines, lab report cards, visit notes, and itemized billing strictly from the provided files. Never diagnose or modify prescribed doses.',
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: DOCUMENT_ANALYSIS_SCHEMA as any,
      },
      store: false,
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      res.status(502).json({ error: 'Empty response from AI document parser.' });
      return;
    }

    const parsed = JSON.parse(raw);
    res.json({ result: parsed });
  } catch (err) {
    handleGeminiError(res, err, 'Could not analyze the uploaded document. Please try again with a clearer image or PDF.');
  }
});

const CAMERA_ASK_SCHEMA = {
  type: 'object',
  properties: {
    replyType: {
      type: 'string',
      enum: ['answered', 'clarify', 'escalate'],
      description:
        'answered = identified and explained clearly using the photo + records or safe general medicine facts. clarify = photo is blurry/unclear, user sentence cut off, or simple greeting (do NOT send to doctor!). escalate = ONLY genuine personal clinical risk (allergy conflict, dose/strength mismatch against prescription, stopping/changing a dose).',
    },
    answered: {
      type: 'boolean',
      description: 'True when replyType is answered or clarify; false only when replyType is escalate.',
    },
    confidence: {
      type: 'string',
      enum: ['high', 'low'],
    },
    answer: {
      type: 'string',
      description:
        'Warm, natural 2-4 sentence spoken reply strictly in the requested output language (Devanagari Nepali if language=ne).',
    },
    reason: {
      type: 'string',
      description: 'Short reason ONLY when replyType is escalate.',
    },
    doctorMessageDraft: {
      type: 'string',
      description: 'Concise factual question to send to the doctor on WhatsApp ONLY when replyType is escalate.',
    },
    suggestedDoctorQuestions: {
      type: 'array',
      items: { type: 'string' },
      description: 'When replyType is escalate, 2-3 targeted questions for the doctor. Empty array otherwise.',
    },
    matchedSources: {
      type: 'array',
      items: { type: 'string' },
      description: 'Short titles of the on-file records used.',
    },
  },
  required: ['replyType', 'answered', 'confidence', 'answer'],
} as const;

app.post('/api/ai/camera-ask', async (req, res) => {
  if (!requireApiKey(res)) return;
  try {
    const {
      imageData,
      mimeType = 'image/jpeg',
      question = '',
      language = 'en',
      ragContext = '',
      context = {},
    } = req.body as {
      imageData?: string;
      mimeType?: string;
      question?: string;
      language?: 'en' | 'ne';
      ragContext?: string;
      context?: { allergies?: string[]; medicines?: string[] };
    };

    if (!imageData || typeof imageData !== 'string') {
      res.status(400).json({ error: 'No camera frame was provided.' });
      return;
    }

    const emergency = detectEmergencyRedFlags(question);
    if (emergency.isEmergency) {
      const msg = language === 'ne'
        ? `${emergency.titleNe}: ${emergency.guidanceNe} (${emergency.hotlines.join(' · ')})`
        : `${emergency.titleEn}: ${emergency.guidanceEn} (${emergency.hotlines.join(' · ')})`;
      res.json({
        answered: false,
        emergency: true,
        emergencyCategory: emergency.category,
        hotlines: emergency.hotlines,
        confidence: 'low',
        answer: msg,
        reason: emergency.titleEn,
        doctorMessageDraft: `URGENT: Patient asked "${question.trim().slice(0, 200)}". Emergency warning shown immediately.`,
        matchedSources: ['Emergency Safety Guard'],
      });
      return;
    }

    const dataUrlMimeMatch = imageData.match(/^data:(image\/[a-zA-Z0-9+.-]+);/);
    const resolvedMimeType = dataUrlMimeMatch?.[1] || (mimeType.startsWith('image/') ? mimeType : 'image/jpeg');
    const cleanBase64 = imageData.includes(',') ? imageData.split(',')[1]! : imageData;
    const langLabel = language === 'ne' ? 'simple, warm Nepali in Devanagari script (नेपाली)' : 'clear, warm, simple English';
    const prompt = [
      `MANDATORY OUTPUT LANGUAGE: ${langLabel}. Even if the user speaks English words or fragments, write EVERY word of answer, reason, and suggestedDoctorQuestions in ${langLabel}.`,
      question.trim() ||
        (language === 'ne'
          ? 'यो कुन औषधि वा कागजात हो? मेरो रेकर्ड अनुसार कहिले र कसरी खाने हो सरल भाषामा भन्नुहोस्।'
          : 'Which medicine or paper is shown here? Explain clearly what it is and, if in my records, when I should take it.'),
      `COMPLETE PATIENT RECORD (use every relevant detail — profile, allergies, today's doses, medicines, pack checks, labs, visits, insurance, bills, doctor replies):\n${String(ragContext || '').slice(0, 18000) || 'No records supplied.'}`,
      `Patient allergies on file: ${(context.allergies || []).join(', ') || 'None listed'}.`,
      `Current medicines on file: ${(context.medicines || []).join(', ') || 'None listed'}.`,
      `SMART LIVE CAMERA RULES:
- Speak naturally like Google Gemini Live talking beside a family member: warm, calm, clear, and concise (2-4 natural spoken sentences). NO markdown, NO bullet points, NO asterisks, NO URLs.
- Give the direct answer first, then one practical next step.
- If the user asks a casual question (e.g., "can you see my camera?", "hi", "what do you see?"), describe what you actually see honestly and warmly, then invite them to hold up a medicine strip or prescription. Set replyType="clarify", answered=true.
- If the user's speech is cut off/unclear or the camera angle is blurry/not showing a medicine: set replyType="clarify", answered=true, and politely ask them to hold the pack closer or repeat their question. NEVER tell them to message a doctor just because the photo is blurry, shows a person, or the sentence cut off!
- Identify what you see and cross-check it against ALL of their records (exact timing, meal instructions, release form CR/SR/ER/XL, today's dose status, previous pack checks, doctor replies, and allergies).
- ONLY set replyType="escalate" (answered=false) when you see a genuine personal clinical conflict: allergy match, strength/dose mismatch against their prescription, duplicate active ingredient, or they ask whether to change/stop a prescription dose.
- Always respond in ${langLabel}.`,
    ].join('\n\n');

    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: [
        { type: 'image', mime_type: resolvedMimeType, data: cleanBase64 },
        { type: 'text', text: prompt },
      ],
      system_instruction: `You are SwasthyaSathi, a warm, empathetic Gemini Live-style voice & camera health companion with full access to the patient's records. Reply STRICTLY in ${langLabel} using plain natural speech (zero markdown/bullets). Answer every safe question directly and accurately; clarify unclear speech or non-medicine photos gently; escalate ONLY genuine physician-level clinical conflicts.`,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CAMERA_ASK_SCHEMA as any,
      },
      store: false,
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      res.status(502).json({ error: 'Empty response from camera reader.' });
      return;
    }

    const parsed = JSON.parse(raw) as {
      replyType?: 'answered' | 'clarify' | 'escalate';
      answered?: boolean;
      confidence?: 'high' | 'low';
      answer?: string;
      reason?: string;
      doctorMessageDraft?: string;
      suggestedDoctorQuestions?: string[];
      matchedSources?: string[];
    };
    const replyType = parsed.replyType === 'escalate' ? 'escalate' : parsed.replyType === 'clarify' ? 'clarify' : parsed.answered === false ? 'escalate' : 'answered';

    res.json({
      replyType,
      answered: replyType !== 'escalate',
      confidence: parsed.confidence === 'high' ? 'high' : 'low',
      answer: String(parsed.answer || '').trim(),
      reason: replyType === 'escalate' && parsed.reason ? String(parsed.reason).trim() : '',
      doctorMessageDraft: replyType === 'escalate' && parsed.doctorMessageDraft ? String(parsed.doctorMessageDraft).trim() : '',
      suggestedDoctorQuestions:
        replyType === 'escalate' && Array.isArray(parsed.suggestedDoctorQuestions)
          ? parsed.suggestedDoctorQuestions.slice(0, 3).map(String).filter(Boolean)
          : [],
      matchedSources: Array.isArray(parsed.matchedSources) ? parsed.matchedSources.slice(0, 5).map(String) : [],
    });
  } catch (err) {
    handleGeminiError(res, err, 'Could not analyze the camera image. Please try again.');
  }
});

const ASSISTANT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    replyType: {
      type: 'string',
      enum: ['answered', 'clarify', 'escalate'],
      description:
        'answered = helpful, accurate answer from records or safe general health/medicine education. clarify = greeting, thanks, cut-off/incomplete voice fragment (e.g. "I can\'t", "wait", "hi"), or unclear phrasing — gently ask them to continue, NEVER tell them to contact a doctor! escalate = ONLY genuine personal clinical risk requiring a physician decision (dose/strength mismatch, changing/stopping a prescribed dose, allergy conflict, critical lab value, new symptoms needing diagnosis).',
    },
    answered: {
      type: 'boolean',
      description: 'True when replyType is answered or clarify; false ONLY when replyType is escalate.',
    },
    confidence: {
      type: 'string',
      enum: ['high', 'low'],
    },
    reply: {
      type: 'string',
      description:
        'Warm, natural 2-4 sentence reply strictly in the requested output language, ready for natural voice read-aloud.',
    },
    reason: {
      type: 'string',
      description: 'Short reason ONLY when replyType is escalate. Empty string for answered or clarify.',
    },
    doctorMessageDraft: {
      type: 'string',
      description: 'Short factual message to send to the doctor on WhatsApp ONLY when replyType is escalate. Empty string otherwise.',
    },
    suggestedDoctorQuestions: {
      type: 'array',
      items: { type: 'string' },
      description: 'ONLY when replyType is escalate, 2-3 short specific questions for the doctor. Empty array otherwise.',
    },
  },
  required: ['replyType', 'answered', 'confidence', 'reply'],
} as const;

app.post('/api/ai/assistant', async (req, res) => {
  if (!requireApiKey(res)) return;
  try {
    const {
      message = '',
      language = 'en',
      summaryContext = '',
      history = [],
    } = req.body as {
      message?: string;
      language?: 'en' | 'ne';
      summaryContext?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    };

    const trimmedMsg = String(message || '').trim();
    if (!trimmedMsg) {
      res.status(400).json({ error: 'Please enter a question.' });
      return;
    }

    const emergency = detectEmergencyRedFlags(trimmedMsg);
    if (emergency.isEmergency) {
      const msg = language === 'ne'
        ? `${emergency.titleNe}: ${emergency.guidanceNe} (${emergency.hotlines.join(' · ')})`
        : `${emergency.titleEn}: ${emergency.guidanceEn} (${emergency.hotlines.join(' · ')})`;
      res.json({
        answered: false,
        emergency: true,
        emergencyCategory: emergency.category,
        hotlines: emergency.hotlines,
        confidence: 'low',
        reply: msg,
        reason: emergency.titleEn,
        doctorMessageDraft: `URGENT: Patient reported "${trimmedMsg.slice(0, 200)}". Emergency warning shown immediately.`,
      });
      return;
    }

    const recentHistory = Array.isArray(history)
      ? history
          .slice(-8)
          .filter((h) => h && typeof h.text === 'string' && h.text.trim())
          .map((h) => `${h.role === 'user' ? 'Patient' : 'Assistant'}: ${h.text.slice(0, 600)}`)
          .join('\n')
      : '';

    const langLabel = language === 'ne' ? 'warm, natural Nepali in Devanagari script (नेपाली)' : 'warm, clear, simple English';
    const prompt = [
      `MANDATORY OUTPUT LANGUAGE: ${langLabel}. Even if the user writes or says English words/fragments (like "I can't" or "hi"), EVERY word of reply, reason, and suggestedDoctorQuestions MUST be written in ${langLabel}.`,
      `COMPLETE PATIENT RECORD (you have full access to every section — profile, allergies, today's dose status, all medicines, recent pack checks, all labs, all visit notes, insurance policy, all bills & evaluations, saved doctor conversations/replies, and uploaded documents):\n${String(summaryContext).slice(0, 22000)}`,
      recentHistory ? `Recent conversation:\n${recentHistory}` : '',
      `Patient message:\n${trimmedMsg}`,
      `VOICE-FIRST CONVERSATIONAL HEALTH RULES:
1. Delivery: Sound like a caring, knowledgeable nurse/pharmacist speaking naturally in a live call. Answer the exact question directly in sentence 1. Keep it concise (2-4 natural spoken sentences). ZERO markdown, ZERO bullet lists, ZERO asterisks, ZERO URLs. Spell out times and numbers naturally for speech.
2. Incomplete/casual messages: If the message is cut off, a greeting, thanks, or unclear (e.g. "I can't", "wait", "hello", "umm", 1-2 words): set replyType="clarify", answered=true, leave reason/doctorMessageDraft empty, and warmly invite them to continue. NEVER tell them to contact a doctor for incomplete or casual speech!
3. Full-record intelligence: Solve EVERYTHING you safely can yourself by connecting ALL parts of their record plus reliable medical/pharmacy/insurance knowledge:
   - Exact dose schedules, which medicines are already taken or still pending today, meal/tea timing, storage, missed-dose rules.
   - Comparing strengths (50 mcg vs 75 mcg), brands, and release types (CR/SR/ER/XL vs immediate).
   - Explaining lab results against reference ranges, tracking trends across visits, recalling doctor replies and recorded visit summaries.
   - Calculating exact insurance balances, copay, deductible, claim-readiness, missing bill stamps/receipts, and exclusions.
   - Set replyType="answered", answered=true whenever you give a helpful, safe answer.
4. Safety boundary (ONLY genuine physician decisions): Set replyType="escalate" (answered=false) ONLY for:
   - Confirming whether to take a pharmacy-substituted strength/dose (e.g., 75 mcg instead of 50 mcg)
   - Stopping, starting, doubling, or changing a prescribed medicine dose
   - Allergy conflict with a prescribed/offered medicine
   - Persistent critical/abnormal lab results or new concerning symptoms needing diagnosis
   When escalating, FIRST explain everything helpful clearly, THEN provide a factual doctorMessageDraft and 2-3 specific suggestedDoctorQuestions.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: prompt,
      system_instruction: `You are SwasthyaSathi, a warm, deeply capable bilingual live-voice health companion with full access to the patient's entire health, medicine, lab, visit, doctor-reply, and insurance record. Answer strictly in ${langLabel} using natural spoken prose (never markdown or bullet lists). Answer directly and completely yourself whenever safe; never deflect ordinary questions, greetings, or cut-off speech to a doctor.`,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: ASSISTANT_RESPONSE_SCHEMA as any,
      },
      store: false,
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      res.status(502).json({ error: 'Empty response from assistant.' });
      return;
    }

    const parsed = JSON.parse(raw) as {
      replyType?: 'answered' | 'clarify' | 'escalate';
      answered?: boolean;
      confidence?: 'high' | 'low';
      reply?: string;
      reason?: string;
      doctorMessageDraft?: string;
      suggestedDoctorQuestions?: string[];
    };
    const replyType =
      parsed.replyType === 'escalate'
        ? 'escalate'
        : parsed.replyType === 'clarify'
          ? 'clarify'
          : parsed.answered === false
            ? 'escalate'
            : 'answered';

    res.json({
      replyType,
      answered: replyType !== 'escalate',
      confidence: replyType === 'escalate' ? 'low' : 'high',
      reply: String(parsed.reply || '').trim(),
      reason: replyType === 'escalate' && parsed.reason ? String(parsed.reason).trim() : '',
      doctorMessageDraft: replyType === 'escalate' && parsed.doctorMessageDraft ? String(parsed.doctorMessageDraft).trim() : '',
      suggestedDoctorQuestions:
        replyType === 'escalate' && Array.isArray(parsed.suggestedDoctorQuestions)
          ? parsed.suggestedDoctorQuestions.slice(0, 3).map((q) => String(q).trim()).filter(Boolean)
          : [],
    });
  } catch (err) {
    handleGeminiError(res, err, 'Assistant could not respond right now.');
  }
});

app.post('/api/tts', async (req, res) => {
  try {
    const { text = '', language = 'en' } = req.body as {
      text?: string;
      language?: 'en' | 'ne';
    };

    const cleaned = String(text)
      .replace(/[#*_`>~]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1200);

    if (!cleaned) {
      res.status(400).json({ error: 'No text provided for read-aloud.' });
      return;
    }

    // Tier 1: ElevenLabs (uses eleven_v3 with native Nepali for language=ne, flash v2.5 for fast English)
    const elevenResult = await synthesizeElevenLabs(cleaned, false, language);
    if (elevenResult) {
      res.json({
        audioBase64: elevenResult.buffer.toString('base64'),
        mimeType: 'audio/mpeg',
        engine: 'elevenlabs',
      });
      return;
    }

    // Tier 2: Gemini 3.8 Flash Lite TTS fallback (respect instant quota circuit-breaker)
    if (Date.now() < geminiTtsCooldownUntil) {
      res.status(429).json({
        code: 'TTS_QUOTA_EXCEEDED',
        error: 'Cloud voice daily free limit reached (10/day). Using instant device voice instead.',
      });
      return;
    }
    if (!requireApiKey(res)) return;

    const ttsPromise = audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: cleaned,
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: language === 'ne' ? 'ne-NP' : 'en-US',
            voice: 'Kore',
          },
        ],
      },
      store: false,
    });
    ttsPromise.catch(markGeminiTtsIfQuota);
    const interaction = await withTimeout(ttsPromise, 6000, 'Gemini TTS');

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ error: 'Audio synthesis returned empty output.' });
      return;
    }

    res.json({
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
      engine: 'gemini',
    });
  } catch (err) {
    markGeminiTtsIfQuota(err);
    handleGeminiError(res, err, 'Voice synthesis is temporarily unavailable.');
  }
});

// Fast streaming TTS endpoint (~550ms to first spoken PCM chunk vs ~10s unary WAV)
app.post('/api/tts/stream', async (req, res) => {
  try {
    const { text = '', language = 'en' } = req.body as {
      text?: string;
      language?: 'en' | 'ne';
    };

    const cleaned = String(text)
      .replace(/[#*_`>~]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1000);

    if (!cleaned) {
      res.status(400).json({ error: 'No text provided for read-aloud.' });
      return;
    }

    // Tier 1: ElevenLabs (uses eleven_v3 with native Nepali for language=ne, flash v2.5 for fast English)
    const elevenStream = await synthesizeElevenLabs(cleaned, true, language);
    if (elevenStream) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-Tts-Engine', 'elevenlabs');
      res.setHeader('Cache-Control', 'no-store');
      res.send(elevenStream.buffer);
      return;
    }

    // Tier 2: Gemini 3.8 Flash Lite TTS progressive raw 24kHz Int16 L16 PCM stream
    if (Date.now() < geminiTtsCooldownUntil) {
      res.status(429).json({
        code: 'TTS_QUOTA_EXCEEDED',
        error: 'Cloud voice daily free limit reached (10/day). Switching to instant device voice.',
      });
      return;
    }
    if (!requireApiKey(res)) return;

    const streamPromise = audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: cleaned,
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: language === 'ne' ? 'ne-NP' : 'en-US',
            voice: 'Kore',
          },
        ],
      },
      stream: true,
      store: false,
    });
    streamPromise.catch(markGeminiTtsIfQuota);
    const stream = await withTimeout(streamPromise, 4000, 'Gemini TTS stream');
    const iterator = stream[Symbol.asyncIterator]();

    let sentHeaders = false;
    while (!res.destroyed) {
      const nextPromise = iterator.next();
      if (!sentHeaders) nextPromise.catch(markGeminiTtsIfQuota);
      const step = sentHeaders
        ? await nextPromise
        : await withTimeout(nextPromise, 4000, 'Gemini TTS first chunk');
      if (step.done) break;
      const ev = step.value;
      if (ev.event_type === 'step.delta' && ev.delta?.type === 'audio' && ev.delta.data) {
        const chunk = Buffer.from(ev.delta.data, 'base64');
        if (chunk.length > 0) {
          if (!sentHeaders) {
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('X-Tts-Engine', 'gemini');
            res.setHeader('X-Sample-Rate', '24000');
            res.setHeader('Cache-Control', 'no-store');
            res.flushHeaders?.();
            sentHeaders = true;
          }
          res.write(chunk);
        }
      }
    }
    if (!sentHeaders) {
      res.status(502).json({ error: 'Voice stream returned no audio.' });
      return;
    }
    if (!res.writableEnded) res.end();
  } catch (err) {
    markGeminiTtsIfQuota(err);
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('timed out')) {
      geminiTtsCooldownUntil = Date.now() + 2 * 60 * 1000;
      if (!res.headersSent) {
        res.status(429).json({
          code: 'TTS_QUOTA_EXCEEDED',
          error: 'Cloud voice timed out or hit rate limit. Switching to instant device voice.',
        });
        return;
      }
    }
    if (!res.headersSent) {
      handleGeminiError(res, err, 'Voice stream is temporarily unavailable.');
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

// Resilient server-side mic transcription (works even when iframe/browser blocks SpeechRecognition)
app.post('/api/voice/transcribe', async (req, res) => {
  if (!requireApiKey(res)) return;
  try {
    const {
      audioData = '',
      mimeType = 'audio/webm',
      language = 'en',
    } = req.body as {
      audioData?: string;
      mimeType?: string;
      language?: 'en' | 'ne';
    };

    if (!audioData || typeof audioData !== 'string') {
      res.status(400).json({ error: 'No audio recording was provided.' });
      return;
    }

    const mimeMatch = audioData.match(/^data:(audio\/[a-zA-Z0-9.+=-]+)(?:;[^,]*)?,/);
    const resolvedMime = (mimeMatch?.[1] || mimeType.split(';')[0] || 'audio/webm').trim();
    const cleanBase64 = audioData.includes(',') ? audioData.split(',')[1]! : audioData;
    if (!cleanBase64 || cleanBase64.length < 100) {
      res.json({ text: '' });
      return;
    }

    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        { type: 'audio', data: cleanBase64, mime_type: resolvedMime },
        {
          type: 'text',
          text:
            language === 'ne'
              ? 'Transcribe this short spoken healthcare question accurately in Nepali (or English if spoken in English). Return only the spoken words.'
              : 'Transcribe this short spoken healthcare question accurately. Return only the spoken words.',
        },
      ],
      store: false,
    });

    res.json({ text: String(interaction.output_text || '').trim() });
  } catch (err) {
    handleGeminiError(res, err, 'Could not transcribe voice recording.');
  }
});

// ---------------------------------------------------------------------------
// QR Health Card Share + Live Phone-to-Web Upload Handoff (bounded TTL store)
// ---------------------------------------------------------------------------
interface StoredCardEntry {
  card: Record<string, unknown>;
  expiresAt: number;
}

interface StoredSyncSession {
  status: 'waiting' | 'uploaded';
  files: Array<{ name: string; mimeType: string; data: string }>;
  notes: string;
  uploadedAt: string | null;
  expiresAt: number;
}

const CARD_TTL_MS = 24 * 60 * 60 * 1000;
const SYNC_TTL_MS = 30 * 60 * 1000;
const sharedCards = new Map<string, StoredCardEntry>();
const syncSessions = new Map<string, StoredSyncSession>();

function pruneMap<T extends { expiresAt: number }>(map: Map<string, T>, maxEntries: number) {
  const now = Date.now();
  for (const [key, val] of map.entries()) {
    if (val.expiresAt <= now) map.delete(key);
  }
  if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
}

app.post('/api/share/card', (req, res) => {
  pruneMap(sharedCards, 200);
  const { card } = req.body as { card?: Record<string, unknown> };
  if (!card || typeof card !== 'object') {
    res.status(400).json({ error: 'Health card data is required.' });
    return;
  }
  const safeCard = {
    fullName: String(card.fullName || 'Patient').slice(0, 120),
    patientId: String(card.patientId || '').slice(0, 60),
    ageYears: typeof card.ageYears === 'number' && Number.isFinite(card.ageYears) ? card.ageYears : null,
    bloodGroup: String(card.bloodGroup || '').slice(0, 16),
    hospitalName: String(card.hospitalName || '').slice(0, 120),
    phone: String(card.phone || '').slice(0, 40),
    allergies: Array.isArray(card.allergies) ? card.allergies.slice(0, 20).map((a) => String(a).slice(0, 80)) : [],
    medicines: Array.isArray(card.medicines)
      ? card.medicines.slice(0, 25).map((m: any) => ({
          name: String(m?.name || '').slice(0, 120),
          genericName: String(m?.genericName || '').slice(0, 100),
          dose: String(m?.dose || '').slice(0, 100),
          times: Array.isArray(m?.times) ? m.times.slice(0, 6).map((t: unknown) => String(t).slice(0, 12)) : [],
          days: String(m?.days || 'Daily').slice(0, 40),
        }))
      : [],
    insurance: {
      providerName: String((card.insurance as any)?.providerName || '').slice(0, 120),
      policyNumber: String((card.insurance as any)?.policyNumber || '').slice(0, 80),
      remainingAnnual: Number((card.insurance as any)?.remainingAnnual) || 0,
      currency: String((card.insurance as any)?.currency || 'NPR').slice(0, 10),
    },
    updatedAt: new Date().toISOString().slice(0, 10),
  };

  const token = crypto.randomBytes(12).toString('base64url');
  sharedCards.set(token, { card: safeCard, expiresAt: Date.now() + CARD_TTL_MS });
  res.json({ token, expiresInHours: 24 });
});

app.get('/api/share/card/:token', (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(token)) {
    res.status(400).json({ error: 'Invalid share token.' });
    return;
  }
  const entry = sharedCards.get(token);
  if (!entry || entry.expiresAt <= Date.now()) {
    sharedCards.delete(token);
    res.status(404).json({ error: 'This Health Card link has expired. Ask the patient to generate a new QR code.' });
    return;
  }
  res.json({ card: entry.card });
});

app.post('/api/sync/session', (_req, res) => {
  pruneMap(syncSessions, 100);
  const sessionId = crypto.randomBytes(10).toString('base64url');
  syncSessions.set(sessionId, {
    status: 'waiting',
    files: [],
    notes: '',
    uploadedAt: null,
    expiresAt: Date.now() + SYNC_TTL_MS,
  });
  res.json({ sessionId, expiresInMinutes: 30 });
});

app.post('/api/sync/session/:id/upload', (req, res) => {
  const id = String(req.params.id || '');
  const session = syncSessions.get(id);
  if (!session || session.expiresAt <= Date.now()) {
    syncSessions.delete(id);
    res.status(404).json({ error: 'This phone upload link expired. Refresh the QR code on the computer.' });
    return;
  }
  const { files = [], notes = '' } = req.body as {
    files?: Array<{ name?: string; mimeType?: string; data?: string }>;
    notes?: string;
  };
  const validFiles = Array.isArray(files)
    ? files
        .slice(0, 4)
        .filter((f) => f && typeof f.data === 'string' && f.data.length > 0 && typeof f.mimeType === 'string')
        .map((f) => ({
          name: String(f.name || 'phone-scan.jpg').slice(0, 120),
          mimeType: String(f.mimeType).slice(0, 80),
          data: f.data!,
        }))
    : [];
  const safeNotes = String(notes || '').slice(0, 4000);
  if (validFiles.length === 0 && !safeNotes.trim()) {
    res.status(400).json({ error: 'Please snap or select a photo first.' });
    return;
  }
  session.status = 'uploaded';
  session.files = validFiles;
  session.notes = safeNotes;
  session.uploadedAt = new Date().toISOString();
  res.json({ ok: true, count: validFiles.length });
});

app.get('/api/sync/session/:id', (req, res) => {
  const id = String(req.params.id || '');
  const session = syncSessions.get(id);
  if (!session || session.expiresAt <= Date.now()) {
    syncSessions.delete(id);
    res.status(404).json({ status: 'expired' });
    return;
  }
  const payload = {
    status: session.status,
    files: session.files,
    notes: session.notes,
    uploadedAt: session.uploadedAt,
  };
  if (req.query.consume === '1' && session.status === 'uploaded') {
    syncSessions.delete(id);
  }
  res.json(payload);
});

// ---------------------------------------------------------------------------
// Doctor Visit Conversation Summarizer (live consultation recorder)
// ---------------------------------------------------------------------------
const VISIT_SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Warm 2-3 sentence summary of what the doctor explained.' },
    diagnosis: { type: 'string', description: 'Condition or visit topic mentioned (never invent).' },
    advice: { type: 'array', items: { type: 'string' }, description: 'Concrete action items & instructions from the doctor.' },
    followUpDate: { type: 'string', description: 'Any follow-up timing mentioned (e.g. "2 weeks" or date).' },
  },
  required: ['summary', 'advice'],
} as const;

app.post('/api/visit/summarize', async (req, res) => {
  if (!requireApiKey(res)) return;
  try {
    const { transcript = '', language = 'en' } = req.body as { transcript?: string; language?: 'en' | 'ne' };
    const clean = String(transcript || '').trim();
    if (!clean || clean.length < 10) {
      res.status(400).json({ error: 'Recorded conversation is too short to summarize.' });
      return;
    }
    const langLabel = language === 'ne' ? 'simple Nepali (Devanagari)' : 'clear simple English';
    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: `Summarize this recorded doctor-patient consultation strictly from what was actually said. Write in ${langLabel}.\n\nTranscript:\n${clean.slice(0, 12000)}`,
      system_instruction: 'You are a careful medical visit note-taker. Extract only facts spoken in the consultation transcript; never invent diagnoses or doses.',
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: VISIT_SUMMARY_SCHEMA as any,
      },
      store: false,
    });
    const parsed = JSON.parse(interaction.output_text || '{}');
    res.json({
      summary: String(parsed.summary || '').trim(),
      diagnosis: String(parsed.diagnosis || 'Doctor consultation').trim(),
      advice: Array.isArray(parsed.advice) ? parsed.advice.slice(0, 8).map(String) : [],
      followUpDate: String(parsed.followUpDate || '').trim(),
    });
  } catch (err) {
    handleGeminiError(res, err, 'Could not summarize the recorded visit.');
  }
});

// ---------------------------------------------------------------------------
// Hybrid WhatsApp Connection (Baileys QR / 8-digit Pairing Code)
// ---------------------------------------------------------------------------
app.get('/api/whatsapp/status', (_req, res) => {
  res.json(getWaStatus());
});

app.post('/api/whatsapp/connect', async (req, res) => {
  const { phone } = (req.body || {}) as { phone?: string };
  const snapshot = await connectWhatsApp({ pairingPhone: phone });
  res.json(snapshot);
});

app.post('/api/whatsapp/send', async (req, res) => {
  const { to = '', text = '' } = (req.body || {}) as { to?: string; text?: string };
  const result = await sendWhatsAppMessage(to, text);
  if (result.ok) {
    res.json(result);
  } else {
    res.status(result.fallbackUrl ? 409 : 400).json(result);
  }
});

app.get('/api/whatsapp/replies', (_req, res) => {
  res.json({ replies: getIncomingDoctorReplies() });
});

app.post('/api/whatsapp/disconnect', async (_req, res) => {
  const snapshot = await disconnectWhatsApp();
  res.json(snapshot);
});

async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const srcAssets = path.resolve(__dirname, 'src/assets');
    if (fs.existsSync(srcAssets)) {
      app.use('/src/assets', express.static(srcAssets));
    }
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SwasthyaSathi server listening on http://localhost:${PORT}`);
    resumeWhatsAppIfSaved();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
