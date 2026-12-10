'use strict';

const rateBuckets = new Map();

function cleanSecret(val) {
  if (val === undefined || val === null) return '';
  return String(val).trim().replace(/^["']+|["']+$/g, '').trim();
}

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function buildCorsHeaders(event) {
  const headers = event?.headers || {};
  const origin = headers.origin || headers.Origin || '*';
  const configuredOrigin = cleanSecret(process.env.ALLOWED_ORIGIN) || '*';
  return {
    'Access-Control-Allow-Origin': configuredOrigin === '*' ? origin : configuredOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };
}

function jsonResponse(event, statusCode, payload) {
  return {
    statusCode,
    headers: buildCorsHeaders(event),
    body: JSON.stringify(payload)
  };
}

function handlePreflight(event) {
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 204,
      headers: buildCorsHeaders(event),
      body: ''
    };
  }
  return null;
}

function getClientIp(event) {
  const h = event?.headers || {};
  return (
    h['x-nf-client-connection-ip'] ||
    (h['x-forwarded-for'] || '').split(',')[0].trim() ||
    'unknown'
  );
}

function checkRateLimit(key, maxRequests = 60, windowMs = 60000) {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

function parseJsonBody(event) {
  if (!event.body) return {};
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
    return JSON.parse(raw);
  } catch (_) {
    throw createHttpError('Invalid JSON request payload.', 400);
  }
}

function getNormalizedPath(event) {
  const raw = event.path || '';
  return raw.replace(/\/+$/, '') || '/';
}

module.exports = {
  cleanSecret,
  createHttpError,
  buildCorsHeaders,
  jsonResponse,
  handlePreflight,
  getClientIp,
  checkRateLimit,
  parseJsonBody,
  getNormalizedPath
};
