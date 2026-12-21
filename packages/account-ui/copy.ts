/**
 * Web: puts `text` on the clipboard; false when the browser refused both ways. `navigator.clipboard` exists only on
 * https and localhost, so on a home server's plain http address a hidden field is selected and copied instead.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Not a secure context, or refused.
  }
  const before = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true; // no on-screen keyboard
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  // Inside an open dialog: its focus trap takes the focus back from anything outside it.
  (before?.closest("[role=dialog]") ?? document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    before?.focus({ preventScroll: true });
  }
}
