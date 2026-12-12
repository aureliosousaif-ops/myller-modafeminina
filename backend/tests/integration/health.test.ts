import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app } from '../../src/app.mjs';

describe('GET /api/v1/health', () => {
  it('returns 200 with service status', async () => {
    const response = await request(app).get('/api/v1/health');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        status: 'ok',
        service: 'myller-backend',
      },
    });
    expect(response.body.data.environment).toBeTruthy();
    expect(response.body.data.timestamp).toBeTruthy();
  });
});

describe('unknown route', () => {
  it('returns 404 in the standard error format', async () => {
    const response = await request(app).get('/api/v1/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found.',
      },
    });
  });
});
