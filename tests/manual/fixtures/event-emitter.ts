/**
 * Typed Event Emitter
 *
 * A minimal, type-safe event system for internal pub/sub communication.
 * Used by services to broadcast lifecycle and domain events.
 */

export type EventHandler<T = unknown> = (data: T) => void | Promise<void>;

export interface EventSubscription {
  unsubscribe: () => void;
}

/**
 * Hands out the next item once the last one was handled.
 * @yields {T} the next item
 */
const inOrder = async function* inOrder<T>(items: Iterable<T>) {
  yield* items;
};

export class EventEmitter<Events extends Record<string, unknown>> {
  private handlers: {
    [K in keyof Events]?: Set<EventHandler<Events[K]>>;
  } = {};

  /**
   * Subscribe to an event. Returns a subscription object with unsubscribe().
   */
  on<K extends keyof Events>(
    event: K,
    handler: EventHandler<Events[K]>
  ): EventSubscription {
    const handlers = this.handlers[event] ?? new Set<EventHandler<Events[K]>>();
    this.handlers[event] = handlers;
    handlers.add(handler);

    return {
      unsubscribe: () => {
        handlers.delete(handler);
      },
    };
  }

  /**
   * Subscribe to an event for a single emission only.
   */
  once<K extends keyof Events>(
    event: K,
    handler: EventHandler<Events[K]>
  ): EventSubscription {
    const wrapper: EventHandler<Events[K]> = async (data) => {
      sub.unsubscribe();
      await handler(data);
    };
    const sub = this.on(event, wrapper);
    return sub;
  }

  /**
   * Emit an event, calling all registered handlers.
   * Handlers are called in registration order.
   * Async handlers are awaited sequentially.
   */
  async emit<K extends keyof Events>(event: K, data: Events[K]): Promise<void> {
    for await (const handler of inOrder(this.handlers[event] ?? [])) {
      await handler(data);
    }
  }

  /**
   * Remove all handlers for a specific event, or all events if no event specified.
   */
  removeAllListeners(event?: keyof Events): void {
    if (event === undefined) {
      this.handlers = {};
    } else {
      Reflect.deleteProperty(this.handlers, event);
    }
  }

  /**
   * Get the number of handlers registered for a specific event.
   */
  listenerCount(event: keyof Events): number {
    return this.handlers[event]?.size ?? 0;
  }
}
