import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.ts';

function capture(): { lines: string[]; stream: Writable } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { lines, stream };
}

describe('createLogger', () => {
  it('masque le jeton porteur, les jetons, les codes et les secrets', () => {
    const { lines, stream } = capture();
    const logger = createLogger({ logLevel: 'info' }, stream);
    logger.info(
      {
        req: { headers: { authorization: 'Bearer abc.def.ghi' } },
        grant: { token: 'tok-secret', code: 'code-secret', secret: 'sec-secret' },
      },
      'test',
    );
    const line = lines.join('');
    expect(line).not.toMatch(/abc\.def\.ghi|tok-secret|code-secret|sec-secret/);
    expect(line.match(/\[redacted\]/g)).toHaveLength(4);
  });

  it('respecte le niveau de journalisation configuré', () => {
    const { lines, stream } = capture();
    createLogger({ logLevel: 'warn' }, stream).info('ignoré');
    expect(lines).toEqual([]);
  });
});
