import { isRecord } from "@plannotator/core/project";

// Observe outbound frame messages without replacing delivery or dropping
// the target origin and transfer list from either postMessage overload.
export const observePosts = (
  frame: Window,
  observe: (data: Record<string, unknown>, targetOrigin?: string) => void
): void => {
  const post = frame.postMessage.bind(frame);
  frame.postMessage = (
    data: unknown,
    destination?: string | WindowPostMessageOptions,
    transfer?: Transferable[]
  ) => {
    if (isRecord(data)) {
      observe(
        data,
        typeof destination === "string"
          ? destination
          : destination?.targetOrigin
      );
    }
    if (typeof destination === "string") {
      post(data, destination, transfer);
    } else {
      post(data, destination);
    }
  };
};
