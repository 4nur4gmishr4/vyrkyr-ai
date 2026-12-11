const SECRET_PATTERNS: RegExp[] = [
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(sk-[A-Za-z0-9_-]{8,})/g,
  /\b(cfat_[A-Za-z0-9_-]{12,})/g,
  /\b(gsk_[A-Za-z0-9_-]{12,})/g,
  /\b(vyr-[A-Za-z0-9_-]{12,})/g,
  /\b(omni-[A-Za-z0-9_-]{8,})/g,
  /\b(AIza[0-9A-Za-z_-]{16,})/g,
  /\b(enc:v\d+:[A-Za-z0-9+/=:_-]{8,})/g,
  /\b([0-9]{8,12}:[A-Za-z0-9_-]{24,})/g,
  /((?:api[_-]?key|token|secret|password)\s*[=:]\s*)([^\s,;]+)/gi,
];

/** Scrubs known credential patterns from error strings before returning or persisting them. */
export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, prefix?: string) => {
      if (prefix && /^(Bearer\s+|(?:api[_-]?key|token|secret|password)\s*[=:]\s*)$/i.test(prefix)) {
        return `${prefix}[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  return out;
}
