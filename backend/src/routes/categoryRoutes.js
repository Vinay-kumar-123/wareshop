import express from 'express';
import { requireAdmin, requireRole } from '../middleware/auth.js';
import { handleCategoryImageUpload } from '../middleware/upload.js';
import {
  getPublicCategories,
  getCategories,
  createCategory,
  updateCategory,
  getCategoryRequests,
  reviewCategoryRequest,
} from '../controllers/categoryController.js';

const router = express.Router();

const requireCategoryRead = requireRole('ADMIN', 'OPERATIONS_MANAGER', 'CONTENT_MANAGER');
const requireCategoryManage = requireRole('ADMIN', 'CONTENT_MANAGER');

router.get('/', getPublicCategories);
router.get('/admin/all', requireAdmin, requireCategoryRead, getCategories);
router.post('/admin', requireAdmin, requireCategoryManage, handleCategoryImageUpload, createCategory);
router.put('/admin/:id', requireAdmin, requireCategoryManage, handleCategoryImageUpload, updateCategory);
router.get('/admin/requests', requireAdmin, requireCategoryRead, getCategoryRequests);
router.post('/admin/requests/:id/review', requireAdmin, requireCategoryRead, reviewCategoryRequest);

export default router;
