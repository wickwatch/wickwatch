import Type from "typebox";

export const AdapterErrorCode = Type.Union([
  Type.Literal("auth_failed"),
  Type.Literal("not_found"),
  Type.Literal("unsupported"),
  Type.Literal("invalid_input"),
  Type.Literal("timeout"),
  Type.Literal("unavailable"),
  /** wickwatch is paused (global pause): it does not ask the broker until the pause ends. */
  Type.Literal("paused"),
]);
export type AdapterErrorCode = Type.Static<typeof AdapterErrorCode>;

/**
 * Error thrown by adapters. The UI translates `code`; `message` is for logs
 * only and must never contain secrets.
 */
export class AdapterError extends Error {
  override readonly name = "AdapterError";

  constructor(
    readonly code: AdapterErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function isAdapterError(error: unknown, code?: AdapterErrorCode): error is AdapterError {
  return error instanceof AdapterError && (code === undefined || error.code === code);
}

/** The adapter's error code of `error`; `fallback` (default `internal`) for any other error. */
export function errorCode(error: unknown): AdapterErrorCode | "internal";
export function errorCode<F extends string>(error: unknown, fallback: F): AdapterErrorCode | F;
export function errorCode(error: unknown, fallback = "internal"): string {
  return isAdapterError(error) ? error.code : fallback;
}
