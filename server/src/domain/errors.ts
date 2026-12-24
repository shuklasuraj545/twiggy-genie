export type ErrorCode =
  | 'NOT_FOUND'
  | 'RESTAURANT_CLOSED'
  | 'WRONG_CITY'
  | 'ALLERGEN_BLOCKED'
  | 'DIET_BLOCKED'
  | 'CART_OTHER_RESTAURANT'
  | 'CART_EMPTY'
  | 'MAX_TOTAL_EXCEEDED'
  | 'MAX_ETA_EXCEEDED'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_USED'
  | 'AWAITING_APPROVAL'
  | 'HIGH_VALUE_CONFIRMATION_REQUIRED'
  | 'CANNOT_CANCEL'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  NOT_FOUND: 404,
  RESTAURANT_CLOSED: 409,
  WRONG_CITY: 409,
  ALLERGEN_BLOCKED: 422,
  DIET_BLOCKED: 422,
  CART_OTHER_RESTAURANT: 409,
  CART_EMPTY: 400,
  MAX_TOTAL_EXCEEDED: 422,
  MAX_ETA_EXCEEDED: 422,
  CONFIRMATION_INVALID: 400,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_USED: 409,
  AWAITING_APPROVAL: 409,
  HIGH_VALUE_CONFIRMATION_REQUIRED: 409,
  CANNOT_CANCEL: 409,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
};

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = details;
  }

  toPayload(): { code: ErrorCode; message: string; details?: Record<string, unknown> } {
    return this.details ? { code: this.code, message: this.message, details: this.details } : { code: this.code, message: this.message };
  }
}
