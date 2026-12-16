export function scrollIntoBox(el: HTMLElement, box: HTMLElement | null | undefined, lead: { top: number; left: number }, head = 0): void {
  if (!box) return;
  const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (a.top < b.top + head || a.bottom > b.bottom) box.scrollTop += a.top - b.top - lead.top;
  if (a.left < b.left || a.right > b.right) box.scrollLeft += a.left - b.left - lead.left;
}
