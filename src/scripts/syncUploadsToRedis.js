// One-time / repeatable backfill script:
// Persists any files found in qt_backend/public/uploads/ into Redis binary storage
// (qt:media:blob:<filename> & qt:media:meta:<filename>) so they survive restarts/redeploys.
// Usage: node src/scripts/syncUploadsToRedis.js

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  uploadDir,
  saveMediaFile,
  hasMediaBlob,
  guessMimeType,
  sanitizeFilename,
} = require('../utils/mediaStorage');
const { loadTable } = require('../orm/store');

const extractLocalFilenames = async () => {
  const referenced = new Set();

  const addIfUpload = (val) => {
    if (typeof val !== 'string') return;
    if (val.startsWith('/uploads/')) {
      const name = sanitizeFilename(val);
      if (name) referenced.add(name);
    }
  };

  // Check medias table
  const medias = await loadTable('medias');
  for (const [, row] of medias.rows) addIfUpload(row.url);

  // Check product_variations.imageUrl
  const variations = await loadTable('product_variations');
  for (const [, row] of variations.rows) addIfUpload(row.imageUrl);

  // Check sell_requests & repair_requests mediaUrls arrays
  for (const table of ['sell_requests', 'repair_requests']) {
    const tbl = await loadTable(table);
    for (const [, row] of tbl.rows) {
      if (Array.isArray(row.mediaUrls)) {
        row.mediaUrls.forEach(addIfUpload);
      }
    }
  }

  return referenced;
};

const run = async () => {
  console.log('Upload dir:', uploadDir);
  if (!fs.existsSync(uploadDir)) {
    console.log('No local uploads directory found.');
    process.exit(0);
  }

  const diskFiles = (await fs.promises.readdir(uploadDir)).filter((f) => {
    const full = path.join(uploadDir, f);
    return fs.statSync(full).isFile();
  });

  const referenced = await extractLocalFilenames();
  let synced = 0;
  let skipped = 0;

  for (const filename of diskFiles) {
    const alreadyInRedis = await hasMediaBlob(filename);
    if (alreadyInRedis) {
      skipped += 1;
      continue;
    }

    const buffer = await fs.promises.readFile(path.join(uploadDir, filename));
    const mimeType = guessMimeType(filename);
    await saveMediaFile({
      filename,
      buffer,
      mimeType,
      originalName: filename,
    });
    synced += 1;
    console.log(`Synced: ${filename} (${(buffer.length / 1024).toFixed(1)} KB, ${mimeType})`);
  }

  const missingOnDisk = [];
  for (const name of referenced) {
    const onDisk = fs.existsSync(path.join(uploadDir, name));
    const inRedis = await hasMediaBlob(name);
    if (!onDisk && !inRedis) {
      missingOnDisk.push(name);
    }
  }

  console.log(`\nDone. Synced: ${synced}, Already in Redis: ${skipped}`);
  if (missingOnDisk.length > 0) {
    console.log('\nReferenced in DB but missing on local disk AND in Redis (must be re-uploaded):');
    missingOnDisk.forEach((f) => console.log('  -', f));
  }
  process.exit(0);
};

run().catch((err) => {
  console.error('Sync failed:', err);
  process.exit(1);
});
