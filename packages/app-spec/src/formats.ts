import type { TextFormat } from "./types.ts";

/** Shape checks only: no network lookup, country inference or value rewriting. */
export function validContact(format: TextFormat, value: string): boolean {
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
  if (format === "email") return /^[^\s@<>()[\]\\,;:"?#]+@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(value);
  if (format === "phone") {
    const digits = value.replace(/\D/g, "").length;
    return /^\+?[0-9 ()-]+$/.test(value) && digits >= 3 && digits <= 20;
  }
  if (!/^https?:\/\//i.test(value) || /\s/u.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

export const validRating = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;

export type ValueFormat = TextFormat | "rating";
export function formatMessage(format: ValueFormat, locale: "en" | "hu" = "en"): string {
  const messages = {
    email: ["Enter an email address, such as name@example.com.", "Adj meg egy e-mail-címet, például: nev@pelda.hu."],
    phone: ["Enter a phone number with 3–20 digits; spaces, +, -, ( and ) are allowed, with + only at the start.", "Adj meg egy 3–20 számjegyből álló telefonszámot. Szóköz, kötőjel és zárójel is használható, a + jel csak az elején állhat."],
    url: ["Enter a full http:// or https:// address without spaces or login details.", "Adj meg egy teljes, http:// vagy https:// kezdetű címet, szóköz és bejelentkezési adatok nélkül."],
    rating: ["Choose a whole-number rating from 1 to 5.", "Az értékelés 1 és 5 közötti egész szám legyen."],
  };
  return messages[format][locale === "hu" ? 1 : 0]!;
}
