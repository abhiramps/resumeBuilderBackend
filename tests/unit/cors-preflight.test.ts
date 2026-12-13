import request from 'supertest';
import { app as resumesApp } from '../../src/handlers/resumes';
import { app as sharingApp } from '../../src/handlers/sharing';

describe('Global CORS OPTIONS preflight handling', () => {
  it('returns 204 for OPTIONS /resumes/:id/analytics when routed to resumes Lambda via ANY /{proxy+}', async () => {
    const res = await request(resumesApp).options(
      '/resumes/e645c41f-cb04-415b-9970-f7eb4a1cca0b/analytics'
    );
    expect(res.status).toBe(204);
  });

  it('returns 204 for OPTIONS /resumes/:id/share on sharing Lambda', async () => {
    const res = await request(sharingApp).options(
      '/resumes/e645c41f-cb04-415b-9970-f7eb4a1cca0b/share'
    );
    expect(res.status).toBe(204);
  });
});
