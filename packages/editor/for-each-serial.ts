export const forEachSerial = async <T>(
  items: readonly T[],
  step: (item: T, index: number) => Promise<void>
): Promise<void> => {
  const iterator = items.entries();
  const advance = async (): Promise<void> => {
    const item = iterator.next();
    if (item.done !== true) {
      await step(item.value[1], item.value[0]);
      await advance();
    }
  };
  await advance();
};
