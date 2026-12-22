/** The author on a card. Sits above the rest of the card, which opens the book. */
export function AuthorLink({ name, language, onAuthor }: { name: string; language: "ja" | "en"; onAuthor?: (name: string) => void }) {
  if (!name) return <span>{language === "ja" ? "著者不明" : "Unknown author"}</span>;
  if (!onAuthor) return <span>{name}</span>;
  const label = language === "ja" ? `${name}の本をすべて表示` : `Show all books by ${name}`;
  return <button type="button" className="relative z-[1] max-w-full truncate text-left align-bottom hover:text-amber-200 hover:underline focus-visible:underline" title={label} aria-label={label} onClick={() => onAuthor(name)}>{name}</button>;
}
