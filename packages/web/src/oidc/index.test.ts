import { ConfigError } from '@ryusenkei/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwtFromRequest, jwtVerifier, lineIdTokenVerifier, type JwtVerifierOptions } from './index.ts';

const ISS = 'https://login.example.com';
const JWKS = 'https://login.example.com/.well-known/jwks.json';
const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const text = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

const EC = { name: 'ECDSA', namedCurve: 'P-256' };
const RSA = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
let ec: CryptoKeyPair;
let rsa: CryptoKeyPair;
let mldsa: CryptoKeyPair;
let keys: JsonWebKey[];
beforeAll(async () => {
  mldsa = (await crypto.subtle.generateKey({ name: 'ML-DSA-65' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  ec = (await crypto.subtle.generateKey(EC, true, ['sign', 'verify'])) as CryptoKeyPair;
  rsa = (await crypto.subtle.generateKey(RSA, true, ['sign', 'verify'])) as CryptoKeyPair;
  keys = [
    { ...(await crypto.subtle.exportKey('jwk', ec.publicKey)), kid: 'ec1' } as JsonWebKey,
    { ...(await crypto.subtle.exportKey('jwk', rsa.publicKey)), kid: 'rsa1', alg: 'RS256' } as JsonWebKey,
    { ...(await crypto.subtle.exportKey('jwk', mldsa.publicKey)), kid: 'mldsa1' } as JsonWebKey,
  ];
});

const signEs256 = async (claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'ES256', kid: 'ec1' }) => {
  const input = `${text(header)}.${text(claims)}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, ec.privateKey, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
};
const signMlDsa = async (claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'ML-DSA-65', kid: 'mldsa1' }) => {
  const input = `${text(header)}.${text(claims)}`;
  const sig = await crypto.subtle.sign({ name: 'ML-DSA-65' }, mldsa.privateKey, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
};
const claims = { iss: ISS, aud: 'client-1', sub: 'u1', email: 'a@example.com', exp: NOW + 600 };
const jwks = (async () => Response.json({ keys })) as unknown as typeof fetch;
const make = (options: Partial<JwtVerifierOptions> = {}) => jwtVerifier({ issuer: ISS, audience: 'client-1', jwksUrl: JWKS, fetch: jwks, now: () => NOW_MS, ...options });

describe('jwtVerifier', () => {
  it('ES256 の JWT を検証し、クレームを返す', async () => {
    expect(await make().verify(await signEs256(claims))).toEqual({ ok: true, value: claims });
  });

  it('受け付けない形式、鍵の種類との不一致、JWK の alg との不一致、iss・aud の誤りは unauthenticated', async () => {
    const verifier = make();
    const bad = [
      await make({ algorithms: ['RS256'] }).verify(await signEs256(claims)),
      await verifier.verify(await signEs256(claims, { alg: 'RS256', kid: 'ec1' })),
      await verifier.verify(await signEs256(claims, { alg: 'ES256', kid: 'rsa1' })),
      await verifier.verify(await signEs256({ ...claims, iss: 'https://evil.example.com' })),
      await verifier.verify(await signEs256({ ...claims, aud: 'other' })),
      await verifier.verify(null),
    ];
    for (const r of bad) expect(r).toEqual({ ok: false, error: 'unauthenticated' });
  });

  it('ML-DSA-65（AKP の JWK）の JWT は algorithms に指定したときだけ検証する', async () => {
    const token = await signMlDsa(claims);
    expect(await make({ algorithms: ['ES256', 'ML-DSA-65'] }).verify(token)).toEqual({ ok: true, value: claims });
    expect(await make({ algorithms: ['ES256', 'ML-DSA-65'] }).verify(await signEs256(claims))).toEqual({ ok: true, value: claims });
    expect(await make().verify(token)).toEqual({ ok: false, error: 'unauthenticated' });
  });

  it('ML-DSA-65 で方式の取り違え、改ざん、alg のない鍵を拒む', async () => {
    const verifier = make({ algorithms: ['RS256', 'ES256', 'ML-DSA-65'] });
    const [h, p, s] = (await signMlDsa(claims)).split('.') as [string, string, string];
    const forged = await signMlDsa(claims, { alg: 'ML-DSA-65', kid: 'ec1' });
    const noAlg = (() => {
      const { alg: _alg, ...rest } = keys[2] as JsonWebKey;
      return [keys[0], keys[1], { ...rest, kid: 'mldsa-noalg' }] as JsonWebKey[];
    })();
    const bad = [
      await verifier.verify(await signMlDsa(claims, { alg: 'ES256', kid: 'mldsa1' })),
      await verifier.verify(await signMlDsa(claims, { alg: 'RS256', kid: 'mldsa1' })),
      await verifier.verify(await signEs256(claims, { alg: 'ML-DSA-65', kid: 'ec1' })),
      await verifier.verify(await signEs256(claims, { alg: 'ML-DSA-65', kid: 'rsa1' })),
      await verifier.verify(forged),
      await verifier.verify(await signEs256(claims, { alg: 'ES256', kid: 'mldsa1' })),
      await verifier.verify(`${h}.${text({ ...claims, sub: 'u2' })}.${s}`),
      await verifier.verify(`${h}.${p}.${b64url(new Uint8Array(3309))}`),
      await make({ algorithms: ['ML-DSA-65'], fetch: (async () => Response.json({ keys: noAlg })) as unknown as typeof fetch }).verify(await signMlDsa(claims, { alg: 'ML-DSA-65', kid: 'mldsa-noalg' })),
    ];
    for (const r of bad) expect(r).toEqual({ ok: false, error: 'unauthenticated' });
  });

  it('設定の不足は ConfigError', async () => {
    const token = await signEs256(claims);
    await expect(make({ issuer: undefined }).verify(token)).rejects.toBeInstanceOf(ConfigError);
    await expect(make({ jwksUrl: '' }).verify(token)).rejects.toMatchObject({ key: 'jwksUrl' });
    await expect(make({ audience: [] }).verify(token)).rejects.toMatchObject({ key: 'audience' });
  });
});

describe('jwtFromRequest', () => {
  const request = (headers: Record<string, string>) => new Request('https://app.example.com/', { headers });

  it('authorization は Bearer の形だけ、配列は値のある最初のヘッダー', () => {
    expect(jwtFromRequest(request({ authorization: 'Bearer abc' }), 'authorization')).toBe('abc');
    expect(jwtFromRequest(request({ authorization: 'Basic abc' }), 'authorization')).toBeUndefined();
    expect(jwtFromRequest(request({ 'x-operator-jwt': 'op' }), ['cf-access-jwt-assertion', 'x-operator-jwt'])).toBe('op');
    expect(jwtFromRequest(request({}), 'cf-access-jwt-assertion')).toBeUndefined();
  });
});

describe('lineIdTokenVerifier', () => {
  const line = { iss: 'https://access.line.me', aud: '1234567890', sub: 'U0123', exp: NOW + 600 };

  it('LINE の発行元と鍵の一覧で ES256 の ID トークンを検証し、RS256 は拒否する', async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      return Response.json({ keys });
    }) as unknown as typeof fetch;
    const verifier = lineIdTokenVerifier({ channelId: '1234567890', fetch: fetcher, now: () => NOW_MS });
    expect(await verifier.verify(await signEs256(line))).toEqual({ ok: true, value: line });
    expect(urls).toEqual(['https://api.line.me/oauth2/v2.1/certs']);
    expect(await verifier.verify(await signEs256({ ...line, aud: 'other' }))).toEqual({ ok: false, error: 'unauthenticated' });
    expect(await verifier.verify(await signEs256({ ...line, iss: ISS }))).toEqual({ ok: false, error: 'unauthenticated' });
    expect(await verifier.verify(await signEs256(line, { alg: 'RS256', kid: 'rsa1' }))).toEqual({ ok: false, error: 'unauthenticated' });
  });

  it('channelId がなければ ConfigError', async () => {
    await expect(lineIdTokenVerifier({ channelId: undefined, fetch: jwks }).verify('a.b.c')).rejects.toMatchObject({ name: 'ConfigError', key: 'audience' });
  });
});
