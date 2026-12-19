const express = require('express');
const router = express.Router();
const {
  createRepairRequest,
  getRepairRequests,
  updateRepairRequest,
  deleteRepairRequest,
  createSellRequest,
  getSellRequests,
  getPublicUsedConsoleAds,
  getPublicUsedConsoleAdById,
  updateSellRequest,
  deleteSellRequest,
  getChatConversations,
  getChatById,
  replyToChat,
  getChatSettings,
  getChatBySession,
  customerSendMessage
} = require('../controllers/services.controller');
const { protect } = require('../middlewares/auth.middleware');
const { authorize } = require('../middlewares/role.middleware');
const { handleMultipleUploads } = require('../middlewares/upload.middleware');

// Public file/photo upload for repairs and service requests
router.post('/upload', handleMultipleUploads('files', 5), (req, res) => {
  const files = req.files || [];
  const fileUrls = files.map((f) => f.url || `/uploads/${f.filename}`);
  res.json({
    success: true,
    fileUrls,
    fileUrl: fileUrls[0] || null
  });
});

// ==========================================
// REPAIR SERVICES
// ==========================================
router.route('/repairs')
  .post(createRepairRequest) // Public customer intake
  .get(protect, authorize('Admin', 'Super Admin', 'Staff'), getRepairRequests);

router.route('/repairs/:id')
  .put(protect, authorize('Admin', 'Super Admin', 'Staff'), updateRepairRequest)
  .delete(protect, authorize('Admin', 'Super Admin'), deleteRepairRequest);

// ==========================================
// SELL / TRADE-IN & USED CONSOLE ADS SERVICES
// ==========================================
router.get('/used-console-ads', getPublicUsedConsoleAds); // Public browsing of active 30-day ads
router.get('/used-console-ads/:id', getPublicUsedConsoleAdById); // Public detail page for a single active ad

router.route('/sell')
  .post(createSellRequest) // Public customer ad/trade-in submission
  .get(protect, authorize('Admin', 'Super Admin', 'Staff'), getSellRequests);

router.route('/sell/:id')
  .put(protect, authorize('Admin', 'Super Admin', 'Staff'), updateSellRequest)
  .delete(protect, authorize('Admin', 'Super Admin'), deleteSellRequest);

// ==========================================
// CHATBOT & CUSTOMER DIALOGUE
// ==========================================
// Public chatbot endpoints (must be before /chats/:id)
router.get('/chat-settings', getChatSettings);
router.get('/chats/session/:sessionId', getChatBySession);
router.post('/chats/message', customerSendMessage);

router.route('/chats')
  .get(protect, authorize('Admin', 'Super Admin', 'Staff'), getChatConversations);

router.route('/chats/:id')
  .get(protect, authorize('Admin', 'Super Admin', 'Staff'), getChatById)
  .post(protect, authorize('Admin', 'Super Admin', 'Staff'), replyToChat); // Admin reply

module.exports = router;
