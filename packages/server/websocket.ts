// Bun accepts a headers option in the protocols position. The DOM declaration
// loaded alongside Bun only describes the browser constructor.
export const connectWithHeaders = (
  url: string,
  headers: Record<string, string>
): WebSocket => {
  const socket: unknown = Reflect.construct(WebSocket, [url, { headers }]);
  if (!(socket instanceof WebSocket)) {
    throw new TypeError("Expected a WebSocket");
  }
  return socket;
};
