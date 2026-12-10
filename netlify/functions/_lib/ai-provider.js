'use strict';

const crypto = require('crypto');
const { cleanSecret, createHttpError } = require('./http');

let cachedGeminiModels = null;
let cachedGeminiModelsExpiry = 0;

const responseCache = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;

function getAiConfig() {
  const geminiKey = cleanSecret(process.env.GEMINI_API_KEY);
  const geminiModel = cleanSecret(process.env.GEMINI_MODEL);
  const grokKey = cleanSecret(process.env.GROK_API_KEY);
  const grokModel = cleanSecret(process.env.GROK_MODEL) || 'grok-2-latest';
  return {
    geminiKey,
    geminiModel,
    isVertexExpress: geminiKey.startsWith('AQ.'),
    grokKey,
    grokModel
  };
}

async function discoverGeminiModels(apiKey, preferredModel) {
  if (preferredModel) {
    return [preferredModel, 'gemini-2.5-flash', 'gemini-2.0-flash'].filter(
      (v, idx, arr) => v && arr.indexOf(v) === idx
    );
  }
  if (cachedGeminiModels && cachedGeminiModels.length > 0 && Date.now() < cachedGeminiModelsExpiry) {
    return cachedGeminiModels;
  }
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': apiKey }
    });
    if (res.ok) {
      const data = await res.json();
      const models = (data.models || [])
        .filter(
          (m) =>
            m?.name &&
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent') &&
            /gemini/i.test(m.name) &&
            !/embedding|imagen|aqa|tts|audio|robotics|computer-use|veo|learnlm/i.test(m.name)
        )
        .map((m) => m.name.replace(/^models\//, ''));

      models.sort((a, b) => {
        const rank = (n) => {
          if (/gemini-2\.5-flash-lite/i.test(n)) return 1;
          if (/gemini-2\.5-flash/i.test(n)) return 2;
          if (/flash/i.test(n)) return 3;
          if (/pro/i.test(n)) return 4;
          return 5;
        };
        return rank(a) - rank(b);
      });

      if (models.length > 0) {
        cachedGeminiModels = models.slice(0, 4);
        cachedGeminiModelsExpiry = Date.now() + 3600000;
        return cachedGeminiModels;
      }
    }
  } catch (_) {}
  return ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
}

function makeCacheKey(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function getCachedResult(key) {
  const item = responseCache.get(key);
  if (!item) return null;
  if (Date.now() > item.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return item.value;
}

function setCachedResult(key, value) {
  if (responseCache.size > 150) {
    const firstKey = responseCache.keys().next().value;
    responseCache.delete(firstKey);
  }
  responseCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

async function invokeGemini({
  geminiKey,
  geminiModel,
  isVertexExpress,
  systemPrompt,
  userPrompt,
  filePart = null,
  inlineImageParts = [],
  jsonMode = true,
  timeoutMs = 24000
}) {
  const models = isVertexExpress
    ? [geminiModel || 'gemini-2.5-flash', 'gemini-2.0-flash'].filter((v, i, a) => v && a.indexOf(v) === i)
    : await discoverGeminiModels(geminiKey, geminiModel);

  const parts = [{ text: userPrompt }];
  if (filePart) parts.push(filePart);
  if (inlineImageParts.length > 0) parts.push(...inlineImageParts);

  const errors = [];

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const endpoint = isVertexExpress
        ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`
        : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      const headers = { 'Content-Type': 'application/json' };
      if (!isVertexExpress) headers['x-goog-api-key'] = geminiKey;

      const generationConfig = {
        temperature: jsonMode ? 0.15 : 0.35,
        maxOutputTokens: 8192
      };
      if (jsonMode) {
        generationConfig.responseMimeType = 'application/json';
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts }],
          generationConfig
        }),
        signal: controller.signal
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error?.message || `HTTP ${res.status}`;
        errors.push(`${model}:${res.status}(${msg.slice(0, 70)})`);
        if (res.status === 401 || res.status === 403 || /API_KEY_INVALID/i.test(msg)) {
          break;
        }
        continue;
      }

      const text = (data.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join('')
        .trim();

      if (text) {
        return {
          ok: true,
          provider: 'gemini',
          model,
          text,
          usage: data.usageMetadata || null
        };
      }
      errors.push(`${model}:EmptyResponse`);
    } catch (err) {
      errors.push(`${model}:${err.name === 'AbortError' ? 'Timeout' : 'NetworkError'}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, errors };
}

async function invokeGrok({
  grokKey,
  grokModel,
  systemPrompt,
  userPrompt,
  inlineImageParts = [],
  jsonMode = true,
  timeoutMs = 22000
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const hasImages = inlineImageParts.length > 0;
    const content = hasImages
      ? [
          { type: 'text', text: userPrompt },
          ...inlineImageParts.slice(0, 4).map((p) => ({
            type: 'image_url',
            image_url: { url: `data:${p.inline_data.mime_type};base64,${p.inline_data.data}` }
          }))
        ]
      : userPrompt;

    const payload = {
      model: grokModel,
      temperature: jsonMode ? 0.15 : 0.35,
      max_tokens: 8192,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content }
      ]
    };

    const res = await fetch('https://api.x.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${grokKey}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: `Grok:${res.status}(${(data.error?.message || '').slice(0, 60)})` };
    }

    const text = (data.choices?.[0]?.message?.content || '').trim();
    if (!text) return { ok: false, error: 'Grok:EmptyResponse' };

    return {
      ok: true,
      provider: 'grok',
      model: grokModel,
      text,
      usage: data.usage || null
    };
  } catch (err) {
    return { ok: false, error: `Grok:${err.name === 'AbortError' ? 'Timeout' : err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

async function generateWithAiProviders({
  systemPrompt,
  userPrompt,
  filePart = null,
  inlineImageParts = [],
  jsonMode = true,
  useCache = true
}) {
  const cfg = getAiConfig();
  if (!cfg.geminiKey && !cfg.grokKey) {
    throw createHttpError(
      'AI Provider not configured. Set GEMINI_API_KEY in Netlify Site Settings → Environment Variables.',
      503
    );
  }

  const cacheKey =
    useCache && !filePart && inlineImageParts.length === 0
      ? makeCacheKey({ systemPrompt, userPrompt, jsonMode })
      : null;

  if (cacheKey) {
    const cached = getCachedResult(cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const errors = [];

  if (cfg.geminiKey) {
    const gem = await invokeGemini({
      ...cfg,
      systemPrompt,
      userPrompt,
      filePart,
      inlineImageParts,
      jsonMode
    });
    if (gem.ok) {
      if (cacheKey) setCachedResult(cacheKey, gem);
      return gem;
    }
    errors.push(...gem.errors);
  }

  if (cfg.grokKey && !filePart) {
    const grok = await invokeGrok({
      ...cfg,
      systemPrompt,
      userPrompt,
      inlineImageParts,
      jsonMode
    });
    if (grok.ok) {
      if (cacheKey) setCachedResult(cacheKey, grok);
      return grok;
    }
    errors.push(grok.error);
  }

  throw createHttpError(
    `AI Generation failed (${errors.slice(0, 3).join(' | ')}). Verify GEMINI_API_KEY in Netlify Environment Variables.`,
    502
  );
}

module.exports = {
  getAiConfig,
  generateWithAiProviders
};
