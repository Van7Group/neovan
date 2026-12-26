// Shows a native window. The returned function gives the focus back to where it was.
export function openModal(dialog: HTMLDialogElement | null) {
  const from = document.activeElement;
  dialog?.showModal();
  return () => { if (from instanceof HTMLElement && from.isConnected && document.activeElement === document.body) from.focus(); };
}
