export class ShengjiError extends Error {
  constructor(code, message, status = 500, details = null) {
    super(message);
    this.name = 'ShengjiError';
    this.code = code;
    this.status = status;
    if (details && typeof details === 'object') Object.assign(this, details);
    if (Error.captureStackTrace) Error.captureStackTrace(this, new.target);
  }
}

export class SetupRequiredError extends ShengjiError {
  constructor(step, code, message) {
    super(code, message, 503);
    this.name = 'SetupRequiredError';
    this.step = step;
  }
}
