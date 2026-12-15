// Google addresses are compared case-insensitively; stored and looked up in this form (ADR 4).
export function emailKey(email: string): string {
  return email.trim().toLowerCase()
}
