import { setTimeout as delay } from 'node:timers/promises';
export async function request(url: string, init: RequestInit = {}, allow: number[] = []) {
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
    } catch (e) {
      if (attempt >= 2 || init.method === 'POST') throw e;
      await delay(500 * 2 ** attempt);
      continue;
    }
    if (response.ok || allow.includes(response.status)) return response;
    if ([429, 502, 503, 504].includes(response.status) && attempt < 2 && init.method !== 'POST') {
      await response.body?.cancel();
      await delay(500 * 2 ** attempt);
      continue;
    }
    await response.body?.cancel();
    throw Error(
      new URL(url).hostname + ' returned HTTP ' + response.status + ' for ' + new URL(url).pathname,
    );
  }
}
export async function limitedText(response: Response, limit = 1024 * 1024) {
  const stream = response.body?.getReader();
  if (!stream) throw Error('Response body unavailable');
  const pieces: Buffer[] = [];
  let n = 0;
  for (;;) {
    const { value, done } = await stream.read();
    if (done) break;
    n += value.length;
    if (n > limit) {
      await stream.cancel();
      throw Error('Response exceeds size limit');
    }
    pieces.push(Buffer.from(value));
  }
  return Buffer.concat(pieces).toString('utf8');
}
