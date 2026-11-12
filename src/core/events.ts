/**
 * Synchronous event bus for `SimEvent`s. Listener lists are copy-on-write, so subscribing or
 * unsubscribing from inside a handler (including during `emit`) is safe and `emit` itself never allocates.
 * A throwing listener never prevents other listeners from running or breaks the simulation step.
 */
import type { IEventBus, SimEvent } from './contracts.ts';

type Listener = (e: SimEvent) => void;

export class EventBus implements IEventBus {
  private readonly byType = new Map<string, readonly Listener[]>();
  private any: readonly Listener[] = [];
  /** Called when a listener throws. Defaults to console.error. */
  onError: (err: unknown, e: SimEvent) => void = (err) => {
    console.error('[EventBus] listener error', err);
  };

  emit(e: SimEvent): void {
    const list = this.byType.get(e.type);
    if (list !== undefined) this.dispatch(list, e);
    if (this.any.length > 0) this.dispatch(this.any, e);
  }

  on<T extends SimEvent['type']>(type: T, fn: (e: Extract<SimEvent, { type: T }>) => void): () => void {
    const listener = fn as unknown as Listener;
    this.byType.set(type, [...(this.byType.get(type) ?? []), listener]);
    return () => {
      const cur = this.byType.get(type);
      if (cur === undefined) return;
      const next = cur.filter((l) => l !== listener);
      if (next.length === 0) this.byType.delete(type);
      else this.byType.set(type, next);
    };
  }

  onAny(fn: (e: SimEvent) => void): () => void {
    this.any = [...this.any, fn];
    return () => {
      this.any = this.any.filter((l) => l !== fn);
    };
  }

  /** Drop every listener. */
  clear(): void {
    this.byType.clear();
    this.any = [];
  }

  private dispatch(list: readonly Listener[], e: SimEvent): void {
    for (let i = 0; i < list.length; i++) {
      try {
        list[i](e);
      } catch (err) {
        this.onError(err, e);
      }
    }
  }
}
