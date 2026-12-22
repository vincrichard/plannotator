// Bun uses these distinct module keys to isolate the server from module mocks.
declare module "*annotate.ts?api-404-guard" {
  export const startAnnotateServer: typeof import("./annotate").startAnnotateServer;
}
declare module "*annotate.ts?skills-endpoint" {
  export const startAnnotateServer: typeof import("./annotate").startAnnotateServer;
}
