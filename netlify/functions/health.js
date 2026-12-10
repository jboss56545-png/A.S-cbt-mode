'use strict';

const { handlePreflight, jsonResponse, cleanSecret } = require('./_lib/http');
const { getAiConfig } = require('./_lib/ai-provider');

exports.handler = async (event) => {
  const pre = handlePreflight(event);
  if (pre) return pre;

  const aiCfg = getAiConfig();
  const firebaseConfigured = Boolean(
    cleanSecret(process.env.FIREBASE_CLIENT_EMAIL) && cleanSecret(process.env.FIREBASE_PRIVATE_KEY)
  );

  return jsonResponse(event, 200, {
    success: true,
    service: 'ASVIRO CBT MODE — Netlify Serverless Engine',
    status: 'operational',
    firebaseAdminConfigured: firebaseConfigured,
    primaryAiConfigured: Boolean(aiCfg.geminiKey),
    geminiKeyType: aiCfg.isVertexExpress
      ? 'vertex_express_aq'
      : aiCfg.geminiKey
      ? 'ai_studio'
      : 'none',
    grokFallbackConfigured: Boolean(aiCfg.grokKey),
    timestamp: new Date().toISOString()
  });
};
