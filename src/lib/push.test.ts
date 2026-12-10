import { describe, expect, it } from 'vitest';
import { keyToBytes } from './push';

describe('push key', () => {
  it('turns the public key text into the bytes the browser needs', () => {
    const b = keyToBytes('BMgrJTq-AQ');
    expect(b[0]).toBe(4);
    expect(b.length).toBe(7);
  });
});
