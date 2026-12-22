/** A delivery that retrying can never complete; it needs a person to look. */
class T3DeliveryRefusedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "T3DeliveryRefusedError";
  }
}

export { T3DeliveryRefusedError as T3DeliveryRefused };
