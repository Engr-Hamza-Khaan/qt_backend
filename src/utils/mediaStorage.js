const fs = require('fs');
const path = require('path');
const { getRedis, PREFIX } = require('../orm/store');

const uploadDir = path.join(__dirname, '../../public/uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
};

const blobKey = (filename) => `${PREFIX}:media:blob:${filename}`;
const metaKey = (filename) => `${PREFIX}:media:meta:${filename}`;

const sanitizeFilename = (rawName) => {
  if (!rawName || typeof rawName !== 'string') return null;
  const decoded = (() => {
    try {
      return decodeURIComponent(rawName);
    } catch {
      return rawName;
    }
  })();
  const base = path.basename(decoded);
  if (!base || base === '.' || base === '..' || base.includes('\0')) return null;
  return base;
};

const guessMimeType = (filename, fallback) => {
  if (fallback && fallback !== 'application/octet-stream') return fallback;
  const ext = path.extname(filename || '').toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
};

const generateFilename = (originalName = 'image.jpg') => {
  const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const ext = path.extname(originalName).toLowerCase() || '.jpg';
  return `file-${uniqueSuffix}${ext}`;
};

const ensureLocalFile = (filename, buffer) => {
  const safeName = sanitizeFilename(filename);
  if (!safeName || !buffer) return;
  const localPath = path.join(uploadDir, safeName);
  fs.promises
    .mkdir(uploadDir, { recursive: true })
    .then(() => fs.promises.writeFile(localPath, buffer))
    .catch((err) => {
      console.warn('[mediaStorage] Could not warm local disk cache:', err.message);
    });
};

const saveMediaFile = async ({ filename, buffer, mimeType, originalName }) => {
  const safeName = sanitizeFilename(filename);
  if (!safeName) {
    throw new Error('Invalid media filename');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Media buffer is empty');
  }

  const resolvedMime = guessMimeType(safeName, mimeType);
  const meta = {
    mimeType: resolvedMime,
    size: buffer.length,
    originalName: originalName || safeName,
    createdAt: new Date().toISOString(),
  };

  // Persist source-of-truth binary bytes to Redis (separate from the medias table JSON)
  const redis = getRedis();
  await redis.set(blobKey(safeName), buffer);
  await redis.set(metaKey(safeName), JSON.stringify(meta));

  // Best-effort write to local disk for fast subsequent reads
  ensureLocalFile(safeName, buffer);

  return {
    filename: safeName,
    url: `/uploads/${safeName}`,
    mimeType: resolvedMime,
    size: buffer.length,
  };
};

const getMediaFile = async (rawFilename) => {
  const safeName = sanitizeFilename(rawFilename);
  if (!safeName) return null;

  const localPath = path.join(uploadDir, safeName);
  if (fs.existsSync(localPath)) {
    try {
      const stat = await fs.promises.stat(localPath);
      if (stat.isFile()) {
        return {
          filename: safeName,
          localPath,
          mimeType: guessMimeType(safeName),
          size: stat.size,
          source: 'disk',
        };
      }
    } catch {
      // Fall through to Redis
    }
  }

  const redis = getRedis();
  const [buffer, metaRaw] = await Promise.all([
    redis.getBuffer(blobKey(safeName)),
    redis.get(metaKey(safeName)),
  ]);

  if (!buffer || buffer.length === 0) {
    return null;
  }

  let meta = {};
  if (metaRaw) {
    try {
      meta = JSON.parse(metaRaw);
    } catch {
      meta = {};
    }
  }

  // Re-warm local disk cache asynchronously after a restart/redeploy
  ensureLocalFile(safeName, buffer);

  return {
    filename: safeName,
    buffer,
    mimeType: guessMimeType(safeName, meta.mimeType),
    size: buffer.length,
    source: 'redis',
  };
};

const deleteMediaFile = async (urlOrFilename) => {
  if (!urlOrFilename || typeof urlOrFilename !== 'string') return;
  if (urlOrFilename.startsWith('http') || urlOrFilename.startsWith('data:')) return;

  const safeName = sanitizeFilename(urlOrFilename);
  if (!safeName) return;

  const localPath = path.join(uploadDir, safeName);
  try {
    if (fs.existsSync(localPath)) {
      await fs.promises.unlink(localPath);
    }
  } catch (err) {
    console.warn('[mediaStorage] Failed to delete local file:', err.message);
  }

  const redis = getRedis();
  await Promise.all([
    redis.del(blobKey(safeName)),
    redis.del(metaKey(safeName)),
  ]);
};

const hasMediaBlob = async (rawFilename) => {
  const safeName = sanitizeFilename(rawFilename);
  if (!safeName) return false;
  const redis = getRedis();
  const exists = await redis.exists(blobKey(safeName));
  return exists === 1;
};

module.exports = {
  uploadDir,
  blobKey,
  metaKey,
  sanitizeFilename,
  guessMimeType,
  generateFilename,
  saveMediaFile,
  getMediaFile,
  deleteMediaFile,
  hasMediaBlob,
};
