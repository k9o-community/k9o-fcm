/**
 * The extension adds no error code of its own (spec section 10): a failure reaches the platform as a `failed`
 * send result carrying `token_invalid`, `K9O_MESSAGING_PUSH_PAYLOAD_INVALID` or `K9O_MESSAGING_PROVIDER_UNAVAILABLE`.
 */
export const FAILURE_CODES = ["token_invalid", "K9O_MESSAGING_PUSH_PAYLOAD_INVALID", "K9O_MESSAGING_PROVIDER_UNAVAILABLE"] as const;
