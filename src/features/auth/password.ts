/** Password rules (client-safe; enforced on the server in /anmelden/passwort/speichern). */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72; // bcrypt limit used by Supabase Auth

export type PasswordProblem = "laenge" | "ungleich" | "schwach" | null;

export function checkPassword(password: string, repeat: string, email: string | null): PasswordProblem {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return "laenge";
  if (password !== repeat) return "ungleich";
  const local = email?.split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 4 && password.toLowerCase().includes(local)) return "schwach";
  if (new Set(password).size < 5) return "schwach";
  return null;
}
