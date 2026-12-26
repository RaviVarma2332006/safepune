import { envSchema } from '@/lib/env';
import { isAllowedOrigin, isLanOrigin } from '@/lib/origins';

const config = (over: Partial<Parameters<typeof isAllowedOrigin>[1] & object> = {}) => ({
  CORS_ORIGINS: ['http://localhost:3000'], ALLOW_LAN_ORIGINS: true, NODE_ENV: 'development' as const, ...over,
});

describe('isLanOrigin', () => {
  it.each([
    'http://10.0.0.5:3000', 'http://172.16.0.1:3000', 'http://172.31.255.254:3000', 'http://192.168.1.20:3000',
  ])('accepts %s', (o) => expect(isLanOrigin(o)).toBe(true));

  it.each([
    'http://8.8.8.8:3000', 'http://172.15.0.1:3000', 'http://172.32.0.1:3000', 'http://192.169.1.1:3000',
    'http://192.168.1.20', 'http://192.168.1.20:5000', 'http://192.168.1.20:30001', 'https://192.168.1.20:3000',
    'http://192.168.1.999:3000', 'http://192.168.1:3000', 'http://192.168.1.20.evil.example:3000',
    'http://evil.example:3000', 'http://192.168.1.20:3000@evil.example', 'http://192.168.1.20:3000/', 'null', '',
  ])('refuses "%s"', (o) => expect(isLanOrigin(o)).toBe(false));
});

describe('isAllowedOrigin', () => {
  const LAN = 'http://192.168.1.20:3000';

  it('accepts a private address only with the flag, and only in development', () => {
    expect(isAllowedOrigin(LAN, config())).toBe(true);
    expect(isAllowedOrigin(LAN, config({ ALLOW_LAN_ORIGINS: false }))).toBe(false);
    expect(isAllowedOrigin(LAN, config({ NODE_ENV: 'production' }))).toBe(false);
    expect(isAllowedOrigin(LAN, config({ NODE_ENV: 'staging' }))).toBe(false);
  });

  it('keeps the CORS_ORIGINS list exact, with and without the flag', () => {
    for (const ALLOW_LAN_ORIGINS of [true, false]) {
      expect(isAllowedOrigin('http://localhost:3000', config({ ALLOW_LAN_ORIGINS }))).toBe(true);
      expect(isAllowedOrigin('http://localhost:3001', config({ ALLOW_LAN_ORIGINS }))).toBe(false);
    }
  });
});

describe('ALLOW_LAN_ORIGINS', () => {
  const base = {
    DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/safepune',
    REDIS_URL: 'redis://127.0.0.1:6379', JWT_SECRET: 'x'.repeat(40),
  };
  const parse = (over: Record<string, string>) => envSchema.safeParse({ ...base, NODE_ENV: 'development', ...over });

  it('is off when unset or empty, and rejects a typo', () => {
    const off: Record<string, string>[] = [{}, { ALLOW_LAN_ORIGINS: '' }, { ALLOW_LAN_ORIGINS: 'false' }];
    for (const over of off) {
      const r = parse(over);
      expect(r.success && r.data.ALLOW_LAN_ORIGINS).toBe(false);
      expect(r.success).toBe(true);
    }
    expect(parse({ ALLOW_LAN_ORIGINS: 'yes' }).success).toBe(false);
  });

  it('refuses to start outside development', () => {
    expect(parse({ ALLOW_LAN_ORIGINS: 'true' }).success).toBe(true);
    for (const NODE_ENV of ['staging', 'production']) {
      const r = parse({ NODE_ENV, ALLOW_LAN_ORIGINS: 'true' });
      expect(r.success).toBe(false);
      expect(!r.success && r.error.issues.some((i) => i.path[0] === 'ALLOW_LAN_ORIGINS')).toBe(true);
    }
  });
});
