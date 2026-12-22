/** The creation response is shared by handler and Worker tests. */
export const createdGuide = async (response: Response) => {
  const value: unknown = await response.json();
  if (typeof value !== "object" || value === null) {
    throw new TypeError("Expected creation response");
  }
  const { id, url, deleteToken, expiresAt }: Record<string, unknown> = {
    ...value,
  };
  if (
    typeof id !== "string" ||
    typeof url !== "string" ||
    typeof deleteToken !== "string" ||
    (expiresAt !== undefined && typeof expiresAt !== "string")
  ) {
    throw new TypeError("Invalid guide creation response");
  }
  return {
    id,
    url,
    deleteToken,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
};
