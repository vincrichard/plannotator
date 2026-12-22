import { act } from "react";

// Even synchronous interaction handlers can queue updates. Use React's
// asynchronous act overload so the test waits for those updates to settle.
export const actAndFlush = async (
  interact: () => void | Promise<void>
): Promise<void> => {
  await act(async () => {
    await interact();
  });
};

export const nextFrame = async (): Promise<void> => {
  const frame = Promise.withResolvers<number>();
  requestAnimationFrame(frame.resolve);
  await frame.promise;
};
