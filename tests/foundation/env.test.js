import { durationSeconds, loadEnv } from '../../src/config/env.js';

const valid = {
  NODE_ENV: 'development',
  PORT: '4000',
  API_BASE_URL: 'http://localhost:4000',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/db',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'b'.repeat(40),
  OTP_HASH_SECRET: 'c'.repeat(40),
};

describe('environment validation', () => {
  it('applies defaults and treats blank values as unset', () => {
    const env = loadEnv({ ...valid, LOG_LEVEL: '', SMS_API_KEY: '' });
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.SMS_API_KEY).toBeUndefined();
    expect(env.DOCS_ENABLED).toBe(true);
    expect(env.OTP_DEV_MODE).toBe(false);
  });

  it('names every missing variable', () => {
    expect(() => loadEnv({})).toThrow(/MONGODB_URI[\s\S]*JWT_ACCESS_SECRET/);
  });

  it.each(['mongodb+srv://u:p@host.example', 'mongodb+srv://u:p@host.example/', 'mongodb://h:1/?replicaSet=rs0'])(
    'refuses a MongoDB URI without a database name: %s',
    (MONGODB_URI) => {
      expect(() => loadEnv({ ...valid, MONGODB_URI })).toThrow(/must name the database/);
    },
  );

  it('rejects a wildcard CORS origin', () => {
    expect(() => loadEnv({ ...valid, CORS_ALLOWED_ORIGINS: '*' })).toThrow(/CORS_ALLOWED_ORIGINS/);
  });

  it('rejects shared secrets without printing them', () => {
    let message = '';
    try {
      loadEnv({ ...valid, JWT_REFRESH_SECRET: valid.JWT_ACCESS_SECRET });
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain('must all be different');
    expect(message).not.toContain(valid.JWT_ACCESS_SECRET);
  });

  it.each(['production', 'test'])('refuses OTP_DEV_MODE when NODE_ENV=%s', (NODE_ENV) => {
    expect(() => loadEnv({ ...valid, NODE_ENV, OTP_DEV_MODE: 'true' })).toThrow(/OTP_DEV_MODE/);
  });

  it.each(['SMS_PROVIDER', 'EMAIL_PROVIDER'])('refuses the console %s in production', (key) => {
    expect(() => loadEnv({ ...valid, NODE_ENV: 'production', [key]: 'console' })).toThrow(new RegExp(key));
  });

  it('turns documentation off by default in production', () => {
    expect(loadEnv({ ...valid, NODE_ENV: 'production' }).DOCS_ENABLED).toBe(false);
  });

  it('converts durations', () => {
    expect(['30s', '15m', '8h', '7d'].map(durationSeconds)).toEqual([30, 900, 28800, 604800]);
  });
});
