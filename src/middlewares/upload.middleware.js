const multer = require('multer');
const {
  uploadDir,
  generateFilename,
  saveMediaFile,
} = require('../utils/mediaStorage');

const allowedExtensions = /\.(jpeg|jpg|png|gif|webp|bmp|svg|heic|heif|mp4|mov|avi|mkv|webm)$/i;

// Use memoryStorage so uploads work reliably on ephemeral/read-only hosts (e.g. Render).
// Every uploaded file is persisted to Redis (source of truth) and cached to local disk.
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const hasAllowedExtension = allowedExtensions.test(file.originalname);
  const hasAllowedMime =
    file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/');

  if (hasAllowedExtension || hasAllowedMime) {
    cb(null, true);
    return;
  }

  cb(new Error('Only image and video files are allowed (jpg, png, gif, webp, etc.)'));
};

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter,
});

const persistFile = async (file) => {
  const filename = generateFilename(file.originalname);
  const saved = await saveMediaFile({
    filename,
    buffer: file.buffer,
    mimeType: file.mimetype,
    originalName: file.originalname,
  });
  file.filename = saved.filename;
  file.url = saved.url;
  file.mimetype = saved.mimeType;
  return saved;
};

const handleUpload = (fieldName = 'file') => (req, res, next) => {
  upload.single(fieldName)(req, res, async (err) => {
    if (err) return next(err);
    if (!req.file) return next();
    try {
      await persistFile(req.file);
      next();
    } catch (saveErr) {
      next(saveErr);
    }
  });
};

const handleMultipleUploads = (fieldName = 'files', maxCount = 5) => (req, res, next) => {
  upload.array(fieldName, maxCount)(req, res, async (err) => {
    if (err) return next(err);
    if (!req.files || req.files.length === 0) return next();
    try {
      for (const file of req.files) {
        await persistFile(file);
      }
      next();
    } catch (saveErr) {
      next(saveErr);
    }
  });
};

module.exports = upload;
module.exports.handleUpload = handleUpload;
module.exports.handleMultipleUploads = handleMultipleUploads;
module.exports.persistFile = persistFile;
module.exports.uploadDir = uploadDir;
