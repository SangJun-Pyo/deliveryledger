import type { BoardReader } from '@dl/shared';
import type { Ledger } from './ledger.ts';

/** Reads DeliveryBoard events. The cursor survives restarts; a failed read is retried on the next tick and proves nothing. */
export class BoardWatcher {
  private readonly ledger: Ledger;
  private readonly board: BoardReader;
  private readonly simBoard: boolean;
  private running = false;
  /** simBoard: the separate board of SIMULATED orders. */
  constructor(ledger: Ledger, board: BoardReader, simBoard = false) {
    this.ledger = ledger;
    this.board = board;
    this.simBoard = simBoard;
  }
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const key = `board:${this.board.chainId}:${this.board.address.toLowerCase()}`;
      const saved = this.board.simulated ? null : this.ledger.getMeta(key);
      const { events, next, seenUntil } = await this.board.scan(saved === null ? null : Number(saved));
      for (const e of events) this.ledger.applyBoard(e, this.board.simulated);
      this.ledger.setMeta(key, String(next));
      this.ledger.setBoardSeen(seenUntil, this.simBoard);
    } finally {
      this.running = false;
    }
  }
}
