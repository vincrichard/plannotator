/**
 * Loops whose steps await one another on purpose (one page, one agent, one
 * poll at a time), written as `for await` over an iterator that hands out the
 * next item only once the last step is done.
 */

/**
 * Each item in turn.
 * @yields {T} the next item, once the step on the last one is done
 */
export const inOrder = async function* inOrder<T>(
  items: Iterable<T>
): AsyncGenerator<Awaited<T>, void, undefined> {
  yield* items;
};

/**
 * 0, 1, 2… for as long as `running` says so, asked again before each step.
 * @yields {number} the number of the step to take
 */
export const stepsWhile = async function* stepsWhile(
  running: (step: number) => boolean
): AsyncGenerator<number, void, undefined> {
  for (let step = 0; running(step); step += 1) {
    yield step;
  }
};
