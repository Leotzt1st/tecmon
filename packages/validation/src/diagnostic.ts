export function isDiagnosticMessage(
  value: unknown,
): value is { nonce: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "nonce" in value &&
    typeof value.nonce === "string" &&
    /^[a-z0-9]{1,32}$/.test(value.nonce) &&
    Object.keys(value).length === 1
  );
}
