import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { baseEnv, ConfigError, loadConfig, loadConfigOrExit } from '../src/config.ts';

describe('loadConfig', () => {
  it('applies defaults of the base schema', () => {
    assert.deepEqual(loadConfig(baseEnv, {}), {
      APP_ENV: 'local',
      VERSION: '0.0.0-dev',
      GIT_SHA: 'unknown',
      LOG_LEVEL: 'info',
      BIND_HOST: '127.0.0.1',
      CHAOS_ENABLED: false,
    });
  });

  it('treats empty values as unset, like `KEY=` lines in .env', () => {
    const config = loadConfig(baseEnv, { APP_ENV: '', CHAOS_ENABLED: '' });
    assert.equal(config.APP_ENV, 'local');
    assert.equal(config.CHAOS_ENABLED, false);
  });

  it('parses booleans and numbers from strings', () => {
    const schema = baseEnv.extend({ PORT: z.coerce.number().int().default(4000) });
    const config = loadConfig(schema, { CHAOS_ENABLED: 'true', PORT: '4100' });
    assert.equal(config.CHAOS_ENABLED, true);
    assert.equal(config.PORT, 4100);
  });

  it('lists every invalid variable and never prints its value', () => {
    const schema = baseEnv.extend({ PAYMENT_HMAC_SECRET: z.string().min(32) });
    assert.throws(
      () =>
        loadConfig(schema, { APP_ENV: 'prod', PAYMENT_HMAC_SECRET: 'super-secret-but-too-short' }),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.equal(err.problems.length, 2);
        assert.match(err.message, /APP_ENV/);
        assert.match(err.message, /PAYMENT_HMAC_SECRET/);
        assert.doesNotMatch(err.message, /super-secret-but-too-short/);
        return true;
      },
    );
  });

  it('reports a missing required variable', () => {
    const schema = baseEnv.extend({ REDIS_URL: z.url() });
    assert.throws(() => loadConfig(schema, {}), /REDIS_URL/);
  });
});

describe('loadConfigOrExit', () => {
  it('returns the config when it is valid', () => {
    const exit = (): never => {
      throw new Error('must not exit');
    };
    assert.equal(loadConfigOrExit(baseEnv, 'api', { APP_ENV: 'staging' }, exit).APP_ENV, 'staging');
  });

  it('exits with code 1 when the config is invalid', () => {
    const codes: number[] = [];
    const exit = (code: number): never => {
      codes.push(code);
      throw new Error('exited');
    };
    assert.throws(() => loadConfigOrExit(baseEnv, 'api', { APP_ENV: 'prod' }, exit), /exited/);
    assert.deepEqual(codes, [1]);
  });
});
