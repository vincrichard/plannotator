// Use a real event target so subscribe/unsubscribe and listener identity behave
// as they do on a browser MediaQueryList.
export const mediaQuery = (media: string, initial: boolean) => {
  let matches = initial;
  const events = new EventTarget();
  const query = {
    media,
    get matches() {
      return matches;
    },
    onchange: null,
    addListener(listener: EventListener) {
      events.addEventListener("change", listener);
    },
    removeListener(listener: EventListener) {
      events.removeEventListener("change", listener);
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    update(value: boolean) {
      matches = value;
      events.dispatchEvent(
        Object.assign(new Event("change"), { matches, media })
      );
    },
  };
  return query;
};
