// Випадкові числа для підпису — лише від криптографічного генератора браузера.
import { Buffer } from 'buffer';
export default { rng: (n) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n))) };
