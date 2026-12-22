/** Closes the open menus in the top bar, except the one that was clicked. */
export function closeReaderMenus(clicked?: Node | null) {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>(".desktop-reader > header details[open]")) {
    if (!clicked || !menu.contains(clicked)) menu.open = false;
  }
}
