import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { env } from './config/env.js';
import { errorHandler } from './middlewares/error-handler.js';
import { notFoundHandler } from './middlewares/not-found.js';
import { adminAuthRouter } from './routes/admin-auth.js';
import { adminCategoriesRouter } from './routes/admin-categories.js';
import { adminCmsRouter } from './routes/admin-cms.js';
import { adminCustomersRouter } from './routes/admin-customers.js';
import { adminDashboardRouter } from './routes/admin-dashboard.js';
import { adminInventoryRouter } from './routes/admin-inventory.js';
import { adminOrdersRouter } from './routes/admin-orders.js';
import { adminPaymentsRouter } from './routes/admin-payments.js';
import { adminShippingRouter } from './routes/admin-shipping.js';
import { checkoutRouter } from './routes/checkout.js';
import { checkoutPaymentsRouter } from './routes/checkout-payments.js';
import { healthRouter } from './routes/health.js';
import { publicContentRouter } from './routes/public-content.js';
import productRouter from './routes/products.js';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(helmet());
app.use(
  cors({
    origin: env.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    credentials: true,
  }),
);
app.use(express.json({ limit: '1mb' }));

// Local product image serving (dev/local storage). For production, prefer persistent external storage.
const localUploadDir = process.env.PRODUCT_IMAGE_LOCAL_DIR?.trim()
  ? path.resolve(process.env.PRODUCT_IMAGE_LOCAL_DIR.trim())
  : path.resolve(process.cwd(), 'uploads', 'product-images');
app.use('/uploads/product-images', express.static(localUploadDir));

app.get('/', (_req, res) => {
  res.status(200).json({
    success: true,
    data: {
      service: 'myller-backend',
      message: 'MYLLER API is running. Use /api/v1/health for health checks.',
    },
  });
});

app.use('/api/v1', healthRouter);
app.use('/api/v1', publicContentRouter);
app.use('/api/v1', checkoutRouter);
app.use('/api/v1', checkoutPaymentsRouter);
app.use('/api/v1/admin', adminAuthRouter);
app.use('/api/v1/admin', adminDashboardRouter);
app.use('/api/v1/admin', adminShippingRouter);
app.use('/api/v1/admin', adminOrdersRouter);
app.use('/api/v1/admin', adminPaymentsRouter);
app.use('/api/v1/admin', adminInventoryRouter);
app.use('/api/v1/admin', adminCustomersRouter);
app.use('/api/v1/admin', adminCategoriesRouter);
app.use('/api/v1/admin', adminCmsRouter);
app.use('/api/v1/admin/products', productRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
