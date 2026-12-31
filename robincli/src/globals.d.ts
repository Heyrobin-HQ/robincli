import type { webcrypto } from "node:crypto";

declare global {
  /** Node has it at run time. Its types for Node 24 name the value only, and cli/src/private is the browser's own files, which say it this way. */
  interface CryptoKey extends webcrypto.CryptoKey {}
}
