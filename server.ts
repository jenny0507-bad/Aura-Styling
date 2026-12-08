import express from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

// Increase JSON payload limit for base64 photo uploads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Data storage directory
const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const WARDROBE_FILE = path.join(DATA_DIR, 'wardrobe.json');
const LOOKS_FILE = path.join(DATA_DIR, 'looks.json');
const PLANNER_FILE = path.join(DATA_DIR, 'planner.json');
const PROFILE_FILE = path.join(DATA_DIR, 'profile.json');

// Initialize Gemini Client
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Helper for file reading/writing
function readJsonFile<T>(filePath: string, defaultValue: T): T {
  try {
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(data) as T;
    }
  } catch (err) {
    console.error(`Error reading ${filePath}:`, err);
  }
  return defaultValue;
}

function writeJsonFile<T>(filePath: string, data: T): void {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error(`Error writing ${filePath}:`, err);
  }
}

const ACTIVE_TEXT_VISION_MODEL = 'gemini-4-hydrogen';

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per image

function normalizeImageMime(rawMime: string): string | null {
  const lower = rawMime.split(';')[0].trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  return ALLOWED_IMAGE_MIME_TYPES.has(lower) ? lower : null;
}

function detectImageMimeFromMagicBytes(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function parseImageDataUrl(
  raw: string,
  fallbackMime = 'image/jpeg',
  options?: { strictFormat?: boolean }
): { data: string; mimeType: string; byteLength: number } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return null;
  }

  let rawMime = fallbackMime;
  let base64Payload = trimmed;

  const dataUrlMatch = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (dataUrlMatch) {
    rawMime = dataUrlMatch[1];
    base64Payload = dataUrlMatch[2].replace(/\s+/g, '');
  } else if (trimmed.startsWith('data:')) {
    return null;
  } else {
    base64Payload = trimmed.replace(/\s+/g, '');
  }

  let normalizedMime = normalizeImageMime(rawMime);
  if (!normalizedMime) return null;

  const estimatedBytes = Math.floor((base64Payload.length * 3) / 4);
  if (estimatedBytes <= 0 || estimatedBytes > MAX_UPLOAD_IMAGE_BYTES) {
    return null;
  }

  if (options?.strictFormat) {
    const headerBuf = Buffer.from(base64Payload.slice(0, 64), 'base64');
    const detectedMime = detectImageMimeFromMagicBytes(headerBuf);
    if (!detectedMime) {
      return null;
    }
    normalizedMime = detectedMime;
  }

  return { mimeType: normalizedMime, data: base64Payload, byteLength: estimatedBytes };
}

async function generateWithRetry<T>(operation: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err: any) {
      lastError = err;
      const status = Number(err?.status || err?.code || 0);
      const isTransient = status === 503 || status === 500;
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    }
  }
  throw lastError;
}

function sendGeminiError(
  res: express.Response,
  error: any,
  fallbackMessage: string
) {
  const status = Number(error?.status || error?.code || 500);
  const rawMessage = String(error?.message || '');

  if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return res.status(429).json({
      error:
        'Rate limit reached on your current API tier. Please wait a moment and try again, or select a billing-enabled API key in Settings > Secrets for higher limits.',
      code: 'RESOURCE_EXHAUSTED',
    });
  }

  if (
    status === 403 ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('API_KEY_INVALID')
  ) {
    return res.status(status === 403 ? 403 : 400).json({
      error:
        'API key error. Please check or select a valid Gemini API key in Settings > Secrets.',
      code: 'API_KEY_ERROR',
    });
  }

  if (status === 404 || rawMessage.includes('NOT_FOUND')) {
    return res.status(502).json({
      error: 'The AI model is temporarily unavailable. Please try again shortly.',
      code: 'MODEL_UNAVAILABLE',
    });
  }

  if (status === 503 || rawMessage.includes('UNAVAILABLE')) {
    return res.status(503).json({
      error:
        'AI styling service is experiencing temporary high demand. Please retry in a few seconds.',
      code: 'SERVICE_BUSY',
    });
  }

  return res.status(status >= 400 && status < 600 ? status : 500).json({
    error: fallbackMessage,
    code: 'AI_REQUEST_FAILED',
  });
}

// REST API ROUTES
app.get('/api/wardrobe', (_req, res) => {
  const items = readJsonFile(WARDROBE_FILE, []);
  res.json({ items });
});

app.post('/api/wardrobe', (req, res) => {
  const { items } = req.body;
  if (Array.isArray(items)) {
    writeJsonFile(WARDROBE_FILE, items);
    res.json({ success: true, count: items.length });
  } else {
    res.status(400).json({ error: 'Items must be an array' });
  }
});

app.get('/api/looks', (_req, res) => {
  const looks = readJsonFile(LOOKS_FILE, []);
  res.json({ looks });
});

app.post('/api/looks', (req, res) => {
  const { looks } = req.body;
  if (Array.isArray(looks)) {
    writeJsonFile(LOOKS_FILE, looks);
    res.json({ success: true, count: looks.length });
  } else {
    res.status(400).json({ error: 'Looks must be an array' });
  }
});

app.get('/api/planner', (_req, res) => {
  const planner = readJsonFile(PLANNER_FILE, {});
  res.json({ planner });
});

app.post('/api/planner', (req, res) => {
  const { planner } = req.body;
  writeJsonFile(PLANNER_FILE, planner || {});
  res.json({ success: true });
});

app.get('/api/profile', (_req, res) => {
  const profile = readJsonFile(PROFILE_FILE, null);
  res.json({ profile });
});

app.post('/api/profile', (req, res) => {
  const { profile } = req.body;
  writeJsonFile(PROFILE_FILE, profile);
  res.json({ success: true });
});

// AI Analyze Clothing / Accessory Image
app.post('/api/ai/analyze-clothing', async (req, res) => {
  try {
    const { imageBase64, mimeType = 'image/jpeg' } = req.body;
    if (!imageBase64) {
      return res.status(400).json({ error: 'imageBase64 is required' });
    }

    const parsedImage = parseImageDataUrl(imageBase64, mimeType);
    if (!parsedImage) {
      return res.status(400).json({ error: 'A valid base64 image is required.' });
    }

    const prompt = `Analyze this uploaded fashion item with the precision of a high-end luxury fashion archivist.
Extract:
1. title: Elegant descriptive title (e.g. "Tailored Pleated Cream Linen Trousers")
2. category: Must be one of ["tops", "bottoms", "dresses", "footwear", "jewellery", "accessories"]
3. subcategory: Specific garment type (e.g., "Oversized Blazer", "Pleated Trousers", "Midi Slip Dress", "Loafers", "Gold Hoop Earrings", "Structured Shoulder Bag")
4. primaryColor: Dominant color (e.g., "Warm Cream", "Mocha Brown", "Gold", "Ivory")
5. secondaryColors: Array of accent/secondary colors
6. aesthetics: Array from ["Old Money", "Clean Girl", "Coquette", "Y2K", "Minimalist", "Korean Fashion", "Streetwear", "Casual Chic", "Soft Girl", "Elegant / Classy", "Western", "Indo-Western"]
7. season: Array from ["Spring", "Summer", "Autumn", "Winter", "All Season"]
8. occasions: Array of suitable occasions from ["School / College Regular Wear", "College Party", "School Party", "Office Wear", "Office Meetings", "Casual Outings", "Shopping", "Date Night", "Birthday Parties", "Weddings / Traditional Events", "Travel Outfits", "Festive Wear", "Daily Wear"]
9. material: Fabric or material description (e.g., "100% Breathable Woven Linen", "Heavyweight Mulberry Silk")
10. stylingTips: A 1-2 sentence pro-stylist tip on how to pair this piece effortlessly.`;

    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: ACTIVE_TEXT_VISION_MODEL,
        contents: {
          parts: [
            {
              inlineData: {
                data: parsedImage.data,
                mimeType: parsedImage.mimeType,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              category: { type: Type.STRING },
              subcategory: { type: Type.STRING },
              primaryColor: { type: Type.STRING },
              secondaryColors: { type: Type.ARRAY, items: { type: Type.STRING } },
              aesthetics: { type: Type.ARRAY, items: { type: Type.STRING } },
              season: { type: Type.ARRAY, items: { type: Type.STRING } },
              occasions: { type: Type.ARRAY, items: { type: Type.STRING } },
              material: { type: Type.STRING },
              stylingTips: { type: Type.STRING },
            },
            required: [
              'title',
              'category',
              'subcategory',
              'primaryColor',
              'aesthetics',
              'season',
              'occasions',
              'material',
              'stylingTips',
            ],
          },
        },
      })
    );

    const parsed = JSON.parse(response.text || '{}');
    res.json({ analysis: parsed });
  } catch (error: any) {
    return sendGeminiError(res, error, 'Could not analyze this clothing photo right now.');
  }
});

// AI Outfit Generator using ONLY uploaded wardrobe
app.post('/api/ai/generate-outfits', async (req, res) => {
  try {
    const {
      wardrobe = [],
      occasion = 'Casual Outings',
      aesthetic = 'Clean Girl',
      weather = 'Mild / Spring',
      comfort = 'Chic & Polished',
      prioritizeUnused = false,
      colorPreference = '',
      notes = '',
    } = req.body;

    if (!Array.isArray(wardrobe) || wardrobe.length === 0) {
      return res.status(400).json({ error: 'Wardrobe is empty. Upload items first.' });
    }

    // Prepare wardrobe inventory summary
    const inventory = wardrobe.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      subcategory: item.subcategory,
      color: item.primaryColor,
      aesthetics: item.aesthetics,
      timesWorn: item.timesWorn || 0,
    }));

    const unusedInstructions = prioritizeUnused
      ? 'CRITICAL MANDATE: Prioritize styling items with timesWorn == 0 or low wear counts so the user rediscovers neglected pieces.'
      : '';

    const systemPrompt = `You are an elite Pinterest-inspired personal stylist and luxury creative director.
Your core principle: You MUST create outfit combinations strictly using items from the provided Wardrobe Inventory. NEVER invent items that are not in the inventory.

The user's styling request:
- Occasion: ${occasion}
- Aesthetic Theme: ${aesthetic}
- Weather / Season: ${weather}
- Comfort / Polish Level: ${comfort}
- Color Preference: ${colorPreference || 'Harmonious with aesthetic'}
- Stylist Notes: ${notes || 'Focus on high visual appeal and proportion balance'}
${unusedInstructions}

Wardrobe Inventory:
${JSON.stringify(inventory, null, 2)}

Create 3 distinct, magazine-worthy outfit combinations.
For EACH outfit, you MUST provide:
1. id: unique string
2. title: Evocative editorial outfit title (e.g. "The Effortless Parisian Capsule", "Sun-Drenched Riviera Chic")
3. aesthetic: primary aesthetic reflected
4. itemIds: Array of exact item IDs used in this outfit from the inventory. Must include:
   - Either a dress OR (a top + a bottom)
   - Footwear (if available)
   - Jewellery (if available)
   - Accessories / Bag (if available)
5. colorCoordination: Pro description of the color harmony
6. stylingRationale: Editorial explanation of why this combination flatters the occasion
7. beauty:
   - makeup:
     - style: e.g. "Clean Girl Dewy Glow", "Smoky Velvet Date Night"
     - lips: Specific shade and finish (e.g. "Spiced terracotta satin gloss")
     - blush: Specific placement and tone (e.g. "Warm peach cream diffused high on cheekbones")
     - eyes: Specific eye makeup technique and palette
   - hair:
     - style: Specific hairstyle name (e.g. "Relaxed French twist with face-framing tendrils", "Sleek low ballet bun")
     - details: How it balances the outfit neckline and shoulders
   - nails: Curated manicure aesthetic (e.g. "Milky glazed donut chrome", "Deep burgundy espresso")
   - layeringAdvice: Specific pro styling tricks (e.g., "French tuck the knit loosely", "Roll blazer cuffs once to highlight the gold watch")
   - finishingTouches: Final sensory or aesthetic detail (scent profile, posture, bag carry style)`;

    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: ACTIVE_TEXT_VISION_MODEL,
        contents: systemPrompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                title: { type: Type.STRING },
                aesthetic: { type: Type.STRING },
                itemIds: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                colorCoordination: { type: Type.STRING },
                stylingRationale: { type: Type.STRING },
                beauty: {
                  type: Type.OBJECT,
                  properties: {
                    makeup: {
                      type: Type.OBJECT,
                      properties: {
                        style: { type: Type.STRING },
                        lips: { type: Type.STRING },
                        blush: { type: Type.STRING },
                        eyes: { type: Type.STRING },
                      },
                      required: ['style', 'lips', 'blush', 'eyes'],
                    },
                    hair: {
                      type: Type.OBJECT,
                      properties: {
                        style: { type: Type.STRING },
                        details: { type: Type.STRING },
                      },
                      required: ['style', 'details'],
                    },
                    nails: { type: Type.STRING },
                    layeringAdvice: { type: Type.STRING },
                    finishingTouches: { type: Type.STRING },
                  },
                  required: ['makeup', 'hair', 'nails', 'layeringAdvice', 'finishingTouches'],
                },
              },
              required: [
                'id',
                'title',
                'aesthetic',
                'itemIds',
                'colorCoordination',
                'stylingRationale',
                'beauty',
              ],
            },
          },
        },
      })
    );

    const outfits = JSON.parse(response.text || '[]');
    res.json({ outfits });
  } catch (error: any) {
    return sendGeminiError(res, error, 'Could not generate outfit recommendations right now.');
  }
});

interface CachedTryOnStage1 {
  imageGenerationPrompt: string;
  tryOnAnalysis: {
    silhouetteFitSummary: string;
    colorHarmonyNotes: string;
    proportionTips: string;
    paletteSwatches: string[];
    pieceNotes: Array<{ itemId: string; itemName: string; fitCue: string }>;
    generatedAt: string;
  };
  cachedAt: number;
}

const tryOnStage1Cache = new Map<string, CachedTryOnStage1>();
const STAGE1_CACHE_TTL_MS = 10 * 60 * 1000;

const POLLINATIONS_IMAGE_ORIGIN = 'https://image.pollinations.ai/prompt/';
const MAX_GENERATED_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB safety ceiling

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeImagePrompt(rawPrompt: string): string {
  return rawPrompt
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/["<>]/g, '')
    .trim()
    .slice(0, 560);
}

async function renderFreeTryOnImage(
  prompt: string,
  seed: number
): Promise<
  | { ok: true; dataUrl: string; mimeType: string; byteLength: number }
  | { ok: false; status: number; code: string; retryAfterSeconds?: number; message: string }
> {
  const cleanPrompt = sanitizeImagePrompt(prompt);
  if (cleanPrompt.length < 12) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PROMPT',
      message: 'Could not prepare a valid outfit prompt for image generation.',
    };
  }

  // Hardcoded verified origin prevents arbitrary outbound URL fetching
  const url = `${POLLINATIONS_IMAGE_ORIGIN}${encodeURIComponent(
    cleanPrompt
  )}?width=768&height=1024&nologo=true&seed=${seed}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45000);

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'image/jpeg,image/png,image/webp',
        'User-Agent': 'aistudio-build',
      },
    });

    const rawContentType = (response.headers.get('content-type') || '').toLowerCase();

    if (response.status === 402 || response.status === 429) {
      const bodyText = await response.text().catch(() => '');
      const retryMatch = bodyText.match(/retry after\s+(\d+)\s*s/i);
      const retryHeader = Number(response.headers.get('retry-after') || 0);
      const parsedSeconds = retryMatch
        ? Number(retryMatch[1])
        : Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader
          : 45;
      const retryAfterSeconds = Math.min(300, Math.max(5, Math.ceil(parsedSeconds)));
      return {
        ok: false,
        status: 429,
        code: 'IMAGE_COOLDOWN',
        retryAfterSeconds,
        message: `Free image generator is cooling down. Ready in ${retryAfterSeconds}s.`,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: 502,
        code: 'IMAGE_RENDER_FAILED',
        message: 'The image generator could not complete this render right now. Please try again.',
      };
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const detectedMime = detectImageMimeFromMagicBytes(buffer);
    const headerMime = normalizeImageMime(rawContentType);
    const finalMime = detectedMime || headerMime;

    if (
      !finalMime ||
      !detectedMime ||
      buffer.length < 4000 ||
      buffer.length > MAX_GENERATED_IMAGE_BYTES
    ) {
      return {
        ok: false,
        status: 502,
        code: 'IMAGE_RENDER_FAILED',
        message: 'The generated image was incomplete or invalid. Please try again.',
      };
    }

    return {
      ok: true,
      mimeType: finalMime,
      byteLength: buffer.length,
      dataUrl: `data:${finalMime};base64,${buffer.toString('base64')}`,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return {
        ok: false,
        status: 504,
        code: 'IMAGE_TIMEOUT',
        message: 'Image rendering took too long. Please retry in a moment.',
      };
    }
    return {
      ok: false,
      status: 502,
      code: 'IMAGE_RENDER_FAILED',
      message: 'Could not reach the free image generator right now. Please try again.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

// AI Personal Virtual Try-On (Free Two-Stage Pipeline: Gemini Vision + Pollinations Render)
app.post('/api/ai/try-on', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      userPhotoBase64,
      userMimeType = 'image/jpeg',
      garmentImages = [],
      userProfileHints = {},
      variationSeed,
    } = body;

    const outfitTitle = sanitizeText(body.outfitTitle, 120) || 'Selected Outfit';
    const outfitDescription = sanitizeText(body.outfitDescription, 400);
    const occasion = sanitizeText(body.occasion, 80);
    const aesthetic = sanitizeText(body.aesthetic, 80);
    const clothingDescriptions = Array.isArray(body.clothingDescriptions)
      ? body.clothingDescriptions
          .map((d: unknown) => sanitizeText(d, 160))
          .filter(Boolean)
          .slice(0, 8)
      : [];

    if (!userPhotoBase64 || typeof userPhotoBase64 !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'MISSING_USER_PHOTO',
        error: 'Please upload your full-body photograph before generating a try-on.',
      });
    }

    const parsedUserPhoto = parseImageDataUrl(userPhotoBase64, String(userMimeType || 'image/jpeg'), {
      strictFormat: true,
    });
    if (!parsedUserPhoto) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_USER_PHOTO',
        error: 'Unsupported or oversized photo. Please upload a JPG, PNG, or WEBP image under 10 MB.',
      });
    }

    const validGarments = Array.isArray(garmentImages) ? garmentImages.slice(0, 5) : [];
    const safeHints =
      userProfileHints && typeof userProfileHints === 'object'
        ? {
            height: sanitizeText((userProfileHints as any).height, 40),
            bodyType: sanitizeText((userProfileHints as any).bodyType, 40),
            skinUndertone: sanitizeText((userProfileHints as any).skinUndertone, 40),
          }
        : { height: '', bodyType: '', skinUndertone: '' };

    const cacheKey = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          userSample: parsedUserPhoto.data.slice(0, 2048),
          userLen: parsedUserPhoto.data.length,
          outfitTitle,
          occasion,
          aesthetic,
          garmentIds: validGarments.map(
            (g: any) => `${sanitizeText(g?.id, 64)}:${typeof g?.imageBase64 === 'string' ? g.imageBase64.length : 0}`
          ),
          clothingDescriptions,
        })
      )
      .digest('hex');

    const now = Date.now();
    let stage1 = tryOnStage1Cache.get(cacheKey);
    if (stage1 && now - stage1.cachedAt > STAGE1_CACHE_TTL_MS) {
      tryOnStage1Cache.delete(cacheKey);
      stage1 = undefined;
    }

    const profileParts: string[] = [];
    if (safeHints.bodyType) profileParts.push(`${safeHints.bodyType} body proportions`);
    if (safeHints.skinUndertone) profileParts.push(`${safeHints.skinUndertone} skin undertone`);
    if (safeHints.height) profileParts.push(`${safeHints.height} height`);
    const profileDescriptor =
      profileParts.length > 0 ? `a person with ${profileParts.join(', ')}` : 'a fashion model';

    const garmentListText =
      clothingDescriptions.length > 0 ? clothingDescriptions.join(', ') : outfitTitle;

    const directPrompt = `Full-body 3:4 editorial portrait photograph of ${profileDescriptor} standing naturally head-to-toe in a relaxed pose, wearing ${outfitTitle} consisting strictly of ${garmentListText}, styled for ${occasion || 'everyday wear'} in ${aesthetic || 'clean modern'} aesthetic, natural soft daylight, realistic fabric textures and shadows, crisp facial detail, natural hands and realistic anatomy, minimalist sunlit neutral studio background`;

    let stage1UsedVision = false;

    if (!stage1) {
      const parts: Array<{ inlineData: { data: string; mimeType: string } } | { text: string }> = [
        {
          inlineData: {
            data: parsedUserPhoto.data,
            mimeType: parsedUserPhoto.mimeType,
          },
        },
      ];

      const attachedGarmentManifest: string[] = [];
      for (const g of validGarments) {
        const gId = sanitizeText(g?.id, 64);
        const gName = sanitizeText(g?.name, 100);
        const gCat = sanitizeText(g?.category, 40);
        const gSub = sanitizeText(g?.subcategory, 60);
        const gColor = sanitizeText(g?.primaryColor, 40);
        const gMaterial = sanitizeText(g?.material, 60);
        const parsedGarment = parseImageDataUrl(g?.imageBase64, 'image/jpeg', { strictFormat: true });

        if (parsedGarment) {
          parts.push({
            inlineData: {
              data: parsedGarment.data,
              mimeType: parsedGarment.mimeType,
            },
          });
          attachedGarmentManifest.push(
            `- ID: "${gId}" | ${gName} (${gCat}${gSub ? ` / ${gSub}` : ''}, ${gColor || 'as photographed'}${gMaterial ? `, ${gMaterial}` : ''}) [photo attached]`
          );
        } else if (gId && gName) {
          attachedGarmentManifest.push(
            `- ID: "${gId}" | ${gName} (${gCat}${gSub ? ` / ${gSub}` : ''}, ${gColor || 'neutral'}) [text only]`
          );
        }
      }

      const promptText = `You are a luxury fashion director and visual stylist preparing a virtual try-on portrait and personalized fitting consultation.
The FIRST image is the user's real full-body reference photograph.
Every subsequent attached image is one of the user's actual uploaded wardrobe pieces selected for this outfit.

Outfit: "${outfitTitle}"
Occasion: ${occasion || 'General wear'}
Aesthetic: ${aesthetic || 'Personal chic'}
Styling Context: ${outfitDescription || 'Coordinated outfit from uploaded wardrobe'}
Selected Garments:
${attachedGarmentManifest.length > 0 ? attachedGarmentManifest.join('\n') : garmentListText}

STRICT ACCURACY RULES:
- Base EVERY visual detail ONLY on what is visibly present in the uploaded user photograph and the attached garment photographs.
- Do NOT invent logos, prints, extra outerwear, extra accessories, or clothing details that cannot be identified from the provided images or garment manifest.

Return structured JSON with:
1. imageGenerationPrompt: A single cohesive 70-to-95-word full-body 3:4 portrait photography prompt depicting THIS EXACT PERSON from image 1 (accurately describing their visible facial appearance, apparent gender presentation, age range, skin tone, hair color/length/style, body proportions, and natural relaxed standing posture) wearing EVERY EXACT GARMENT from the attached clothing photos (accurately describing each garment's category, exact color shade, visible pattern, fabric texture, neckline, sleeve length, cut, hemline, footwear, bag, and jewellery). End with: "full-body head-to-toe 3:4 portrait photograph, natural soft daylight, realistic shadows and fabric drape, sharp natural facial features, realistic hands and proportions, minimalist sunlit neutral studio".
2. silhouetteFitSummary: 2 concise sentences grounded in image 1 and the selected garments explaining how this combination fits and balances the person's visible silhouette and posture.
3. colorHarmonyNotes: 2 concise sentences explaining how the actual visible garment colors harmonize with the person's visible skin tone and hair color.
4. proportionTips: 2 practical, specific drape/styling adjustments for wearing these exact pieces together (e.g., tucking, cuffing, hem break, or layering balance).
5. paletteSwatches: 4 accurate 6-digit hex color strings (e.g. "#EAE3D9") sampled from the visible garment colors.
6. pieceNotes: One entry per garment listed above, using the exact garment ID as itemId, its name as itemName, and a crisp 1-sentence fitCue grounded in that actual piece's cut, fabric, and color.`;

      parts.push({ text: promptText });

      const visionModels: Array<{ name: string; useLowThinking: boolean }> = [
        { name: ACTIVE_TEXT_VISION_MODEL, useLowThinking: true },
        { name: 'gemini-3.1-flash-lite', useLowThinking: false },
      ];
      let visionResponse: any = null;

      for (const modelSpec of visionModels) {
        try {
          visionResponse = await generateWithRetry(
            () =>
              ai.models.generateContent({
                model: modelSpec.name,
                contents: { parts },
                config: {
                  ...(modelSpec.useLowThinking
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                    : {}),
                  responseMimeType: 'application/json',
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      imageGenerationPrompt: { type: Type.STRING },
                      silhouetteFitSummary: { type: Type.STRING },
                      colorHarmonyNotes: { type: Type.STRING },
                      proportionTips: { type: Type.STRING },
                      paletteSwatches: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      pieceNotes: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            itemId: { type: Type.STRING },
                            itemName: { type: Type.STRING },
                            fitCue: { type: Type.STRING },
                          },
                          required: ['itemId', 'itemName', 'fitCue'],
                        },
                      },
                    },
                    required: [
                      'imageGenerationPrompt',
                      'silhouetteFitSummary',
                      'colorHarmonyNotes',
                      'proportionTips',
                      'paletteSwatches',
                      'pieceNotes',
                    ],
                  },
                },
              }),
            1
          );
          break;
        } catch (visionErr: any) {
          const vStatus = Number(visionErr?.status || visionErr?.code || 0);
          const vMsg = String(visionErr?.message || '');
          // Only fall through to next model / direct image render on temporary 503 / 429 overload
          if (vStatus === 503 || vStatus === 429 || vMsg.includes('UNAVAILABLE')) {
            continue;
          }
          throw visionErr;
        }
      }

      if (visionResponse?.text) {
        stage1UsedVision = true;
        const parsed = JSON.parse(visionResponse.text || '{}');
        const cleanSwatches = Array.isArray(parsed.paletteSwatches)
          ? parsed.paletteSwatches
              .filter(
                (hex: unknown): hex is string =>
                  typeof hex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(hex.trim())
              )
              .slice(0, 4)
          : [];

        stage1 = {
          imageGenerationPrompt:
            typeof parsed.imageGenerationPrompt === 'string' &&
            parsed.imageGenerationPrompt.trim().length > 20
              ? parsed.imageGenerationPrompt.trim()
              : directPrompt,
          tryOnAnalysis: {
            silhouetteFitSummary: sanitizeText(parsed.silhouetteFitSummary, 400),
            colorHarmonyNotes: sanitizeText(parsed.colorHarmonyNotes, 400),
            proportionTips: sanitizeText(parsed.proportionTips, 400),
            paletteSwatches:
              cleanSwatches.length > 0 ? cleanSwatches : ['#EAE3D9', '#C8A876', '#4A4238', '#24211E'],
            pieceNotes: Array.isArray(parsed.pieceNotes)
              ? parsed.pieceNotes
                  .map((p: any) => ({
                    itemId: sanitizeText(p?.itemId, 64),
                    itemName: sanitizeText(p?.itemName, 100),
                    fitCue: sanitizeText(p?.fitCue, 240),
                  }))
                  .filter((p: any) => p.itemId && p.fitCue)
              : [],
            generatedAt: new Date().toISOString(),
          },
          cachedAt: now,
        };

        if (tryOnStage1Cache.size > 30) {
          const oldestKey = tryOnStage1Cache.keys().next().value;
          if (oldestKey) tryOnStage1Cache.delete(oldestKey);
        }
        tryOnStage1Cache.set(cacheKey, stage1);
      }
    } else {
      stage1UsedVision = true;
    }

    const finalPrompt = stage1?.imageGenerationPrompt || directPrompt;
    const seed =
      typeof variationSeed === 'number' && Number.isFinite(variationSeed)
        ? Math.abs(Math.floor(variationSeed))
        : Math.floor(Math.random() * 1_000_000) + 1;

    const rendered = await renderFreeTryOnImage(finalPrompt, seed);

    if (!rendered.ok) {
      return res.status(rendered.status).json({
        success: false,
        code: rendered.code,
        error: rendered.message,
        retryAfterSeconds: rendered.retryAfterSeconds,
        tryOnImageUrl: null,
        tryOnAnalysis: stage1?.tryOnAnalysis || null,
        visionUsed: stage1UsedVision,
      });
    }

    return res.json({
      success: true,
      method: stage1UsedVision ? 'ai_tryon_rendered' : 'ai_tryon_rendered_direct',
      visionUsed: stage1UsedVision,
      mimeType: rendered.mimeType,
      tryOnImageUrl: rendered.dataUrl,
      tryOnAnalysis: stage1?.tryOnAnalysis || null,
    });
  } catch (error: any) {
    return sendGeminiError(res, error, 'Unable to generate virtual try-on right now.');
  }
});

// Setup Vite middleware in dev or static files in production
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AURA Personal Wardrobe & Stylist server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
