// Plain HTTP on a LAN may not expose the Clipboard API. Keep the fallback
// in the click handler and leave visible fields selected for manual copying.
async function copyPlannerText(text, field) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied. Try copying the selected text instead.
  }
  if (field && (!field.isConnected || field.value !== text)) return false;
  const input = field || document.createElement('textarea');
  if (!field) {
    input.readOnly = true;
    input.value = text;
    input.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(input);
  }
  try {
    input.focus({ preventScroll: true });
    input.select();
    return document.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    if (!field) input.remove();
  }
}
