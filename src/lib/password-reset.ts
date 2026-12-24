export function validateResetPassword(password: string, confirmation: string): string | null {
  if (password.length < 6) return "Das Passwort muss mindestens 6 Zeichen lang sein.";
  if (password !== confirmation) return "Die Passwörter stimmen nicht überein.";
  return null;
}