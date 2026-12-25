import { canonicalDigest } from '../core/canonicalEncoding';
import { verifyReceipt, type ReasoningReceipt } from '../core/reasoningReceipts';

/**
 * Server-side client for an independently administered, immutable object store.
 * The store must enforce create-only access and durable retention for this principal.
 */
export class ReceiptCustodian {
  private readonly base: string;

  constructor(endpoint: string, private readonly token: string) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !token.trim()) {
      throw new Error('Custodian requires a fixed HTTPS endpoint and credential');
    }
    this.base = url.href.replace(/\/$/, '');
  }

  private url(id: string): string {
    return this.base + '/' + canonicalDigest({ actionId: id }) + '.json';
  }

  readonly retain = async (id: string, receipt: ReasoningReceipt): Promise<boolean> => {
    const response = await fetch(this.url(id), {
      method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + this.token, 'If-None-Match': '*', 'Content-Type': 'application/json' },
      body: JSON.stringify(receipt),
    });
    return response.status === 201;
  };

  readonly readRoot = async (id: string): Promise<string> => {
    const response = await fetch(this.url(id), {
      method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + this.token, 'Cache-Control': 'no-cache' },
    });
    if (response.status !== 200) throw new Error('Custodian readback failed');
    const receipt = await response.json() as ReasoningReceipt;
    if (!verifyReceipt(receipt).valid || (receipt.claim as { actionId?: string })?.actionId !== id) {
      throw new Error('Invalid custodian receipt');
    }
    return receipt.root;
  };
}
