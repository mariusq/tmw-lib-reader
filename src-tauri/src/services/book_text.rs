//! Reads a book's text in memory for AI reports. The EPUB is only ever opened for
//! reading, and no text is written to disk or logged.

use std::{
    collections::{BTreeSet, HashMap},
    fs::File,
    io::Read,
    path::Path,
};

use image::{codecs::jpeg::JpegEncoder, imageops, DynamicImage, Rgb, RgbImage};
use quick_xml::{events::Event, Reader};
use tmw_japanese_core::readings::tokenize;
use zip::ZipArchive;

const MAX_ENTRY_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TEXT_CHARACTERS: usize = 3_000_000;
/// Shorter documents are covers, title pages, contents and colophons.
const MIN_CHAPTER_CHARACTERS: usize = 300;
const EXCERPT_CHARACTERS: usize = 1_500;
const EXCERPTS_PER_SAMPLE: usize = 3;
const MAX_FORMS: usize = 8;
/// A book of page images with less text than this, such as a colophon, counts as manga.
const MAX_MANGA_CHARACTERS: usize = 2_000;
const MIN_MANGA_IMAGES: usize = 20;
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
/// Smaller images are logos and ornaments, not pages.
const MIN_PAGE_SIDE: u32 = 300;
/// Large enough to read title pages, small enough to spare plan usage.
const MAX_PAGE_SIDE: u32 = 1_568;

#[derive(Debug, Default)]
pub struct BookText {
    pub description: String,
    pub chapters: Vec<String>,
    /// For each chapter, its place in the full reading order, which also counts files without text.
    pub places: Vec<usize>,
    /// Base text to the readings printed above it.
    pub furigana: HashMap<String, BTreeSet<String>>,
    /// Image files inside the EPUB, in reading order and without repeats.
    pub images: Vec<String>,
}

#[derive(Debug, Default, Clone)]
pub struct WordCount {
    pub count: usize,
    pub forms: Vec<String>,
    pub candidate: bool,
}

#[derive(Debug, Default)]
pub struct Analysis {
    pub characters: usize,
    pub distinct_words: usize,
    pub average_sentence: usize,
    pub words: HashMap<String, WordCount>,
}

pub fn extract(path: &Path) -> Result<BookText, String> {
    let file = File::open(path).map_err(|error| format!("Could not open the EPUB: {error}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|error| format!("Invalid EPUB archive: {error}"))?;
    let container = read_entry(&mut archive, "META-INF/container.xml")?;
    let package_path = tags(&container)
        .into_iter()
        .find(|(name, _)| name == "rootfile")
        .and_then(|(_, attributes)| attributes.get("full-path").cloned())
        .ok_or("The EPUB does not name its package document.")?;
    let package = read_entry(&mut archive, &package_path)?;
    let mut manifest = HashMap::new();
    let mut spine = Vec::new();
    for (name, attributes) in tags(&package) {
        match name.as_str() {
            "item" => {
                let is_navigation = attributes
                    .get("properties")
                    .is_some_and(|value| value.split_whitespace().any(|part| part == "nav"));
                if let (Some(id), Some(href), false) =
                    (attributes.get("id"), attributes.get("href"), is_navigation)
                {
                    manifest.insert(id.clone(), href.clone());
                }
            }
            // Every entry counts, because the reader numbers them in the same way.
            "itemref" => spine.push(attributes.get("idref").cloned().unwrap_or_default()),
            _ => {}
        }
    }
    let mut book = BookText {
        description: description(&package),
        ..Default::default()
    };
    let mut total = 0;
    for (place, href) in spine.iter().enumerate().filter_map(|(place, id)| Some((place, manifest.get(id)?))) {
        let document_path = resolve(&package_path, href);
        let document = read_entry(&mut archive, &document_path)?;
        for (name, attributes) in tags(&document) {
            let source = match name.as_str() {
                "img" => attributes.get("src"),
                "image" => attributes.get("href"),
                _ => None,
            };
            if let Some(source) = source.filter(|source| !source.starts_with("data:")) {
                let image = resolve(&document_path, source);
                if !book.images.contains(&image) {
                    book.images.push(image);
                }
            }
        }
        let text = document_text(&document, &mut book.furigana);
        total += text.chars().count();
        if total > MAX_TEXT_CHARACTERS {
            return Err("This book is too long to analyze.".into());
        }
        if !text.is_empty() {
            book.chapters.push(text);
            book.places.push(place);
        }
    }
    if total == 0 && book.images.is_empty() {
        return Err("This book has no readable text or page images.".into());
    }
    Ok(book)
}

/// The first pages of a manga as JPEG copies in memory. Unreadable and tiny images are
/// skipped.
pub fn first_pages(path: &Path, book: &BookText, limit: usize) -> Result<Vec<Vec<u8>>, String> {
    let file = File::open(path).map_err(|error| format!("Could not open the EPUB: {error}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|error| format!("Invalid EPUB archive: {error}"))?;
    let mut pages = Vec::new();
    for name in &book.images {
        if pages.len() == limit {
            break;
        }
        let Ok(entry) = archive.by_name(name) else {
            continue;
        };
        let mut bytes = Vec::new();
        if entry.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes).is_err()
            || bytes.len() as u64 > MAX_IMAGE_BYTES
        {
            continue;
        }
        pages.extend(page_jpeg(&bytes));
    }
    if pages.is_empty() {
        return Err("This book has no text, and its page images could not be read.".into());
    }
    Ok(pages)
}

fn page_jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut page = image::load_from_memory(bytes).ok()?;
    if page.width().min(page.height()) < MIN_PAGE_SIDE {
        return None;
    }
    if page.width().max(page.height()) > MAX_PAGE_SIDE {
        page = page.resize(MAX_PAGE_SIDE, MAX_PAGE_SIDE, imageops::FilterType::Triangle);
    }
    // JPEG has no transparency, so transparent paper becomes white.
    let mut white = DynamicImage::ImageRgb8(RgbImage::from_pixel(page.width(), page.height(), Rgb([255; 3])));
    imageops::overlay(&mut white, &page, 0, 0);
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 85).encode_image(&white.to_rgb8()).ok()?;
    Some(jpeg)
}

impl BookText {
    /// True when the pages are images, as in manga, so the text says little or nothing.
    pub fn is_manga(&self) -> bool {
        let characters: usize = self.chapters.iter().map(|text| visible_characters(text)).sum();
        characters == 0 || (characters < MAX_MANGA_CHARACTERS && self.images.len() >= MIN_MANGA_IMAGES)
    }

    /// Chapters that come before this place in the reading order.
    pub fn chapters_before(&self, place: usize) -> Vec<&str> {
        self.chapters.iter().zip(&self.places).filter(|(_, at)| **at < place).map(|(text, _)| text.as_str()).collect()
    }

    pub fn full_text(&self) -> String {
        self.chapters.join("\n\n")
    }

    /// Excerpts from different parts of the story. Each round takes new places.
    pub fn sample(&self, round: usize) -> Vec<String> {
        let story: Vec<&String> = self
            .chapters
            .iter()
            .filter(|chapter| visible_characters(chapter) >= MIN_CHAPTER_CHARACTERS)
            .collect();
        let text: Vec<char> = if story.is_empty() {
            self.full_text().chars().collect()
        } else {
            let mut joined = String::new();
            for chapter in story {
                joined.push_str(chapter);
                joined.push('\n');
            }
            joined.chars().collect()
        };
        if text.len() <= EXCERPT_CHARACTERS * EXCERPTS_PER_SAMPLE {
            return if round == 0 {
                vec![text.into_iter().collect()]
            } else {
                Vec::new()
            };
        }
        // Percentages of the book; the first excerpt already sits past a foreword.
        const PLACES: [[usize; EXCERPTS_PER_SAMPLE]; 3] = [[8, 40, 70], [20, 52, 80], [30, 60, 88]];
        let Some(places) = PLACES.get(round) else {
            return Vec::new();
        };
        places
            .iter()
            .map(|place| {
                let mut start = text.len() * place / 100;
                // Begin after a line break when one is near, so sentences stay whole.
                if let Some(offset) = text[start..].iter().take(300).position(|c| *c == '\n') {
                    start += offset + 1;
                }
                let end = (start + EXCERPT_CHARACTERS).min(text.len());
                text[start..end].iter().collect()
            })
            .collect()
    }

    pub fn sentences_with(&self, forms: &[String], limit: usize) -> Vec<String> {
        let mut found: Vec<String> = Vec::new();
        for sentence in self.chapters.iter().flat_map(|chapter| sentences(chapter)) {
            if found.len() == limit {
                break;
            }
            if forms.iter().any(|form| !form.is_empty() && sentence.contains(form.as_str()))
                && !found.contains(&sentence)
            {
                found.push(sentence);
            }
        }
        found
    }

    pub fn analyze(&self) -> Result<Analysis, String> {
        let mut words: HashMap<String, WordCount> = HashMap::new();
        let mut distinct = 0;
        let (mut sentence_count, mut sentence_characters) = (0, 0);
        for chapter in &self.chapters {
            for sentence in sentences(chapter) {
                sentence_count += 1;
                sentence_characters += visible_characters(&sentence);
            }
            for line in chapter.lines().filter(|line| !line.trim().is_empty()) {
                for token in tokenize(line)? {
                    if !token.surface.chars().any(is_japanese) {
                        continue;
                    }
                    let detail = token.part_of_speech_detail.as_str();
                    let content = match token.part_of_speech.as_str() {
                        "名詞" => !matches!(detail, "非自立" | "代名詞" | "数" | "接尾" | "特殊"),
                        "動詞" | "形容詞" => detail == "自立",
                        "副詞" => true,
                        _ => false,
                    };
                    if !content {
                        continue;
                    }
                    let entry = words.entry(token.lemma.clone()).or_insert_with(|| {
                        distinct += 1;
                        WordCount {
                            candidate: detail != "固有名詞"
                                && token.lemma.chars().any(|c| is_kanji(c) || is_katakana(c)),
                            ..Default::default()
                        }
                    });
                    entry.count += 1;
                    if entry.forms.len() < MAX_FORMS && !entry.forms.contains(&token.surface) {
                        entry.forms.push(token.surface);
                    }
                }
            }
        }
        Ok(Analysis {
            characters: self.chapters.iter().map(|text| visible_characters(text)).sum(),
            distinct_words: distinct,
            average_sentence: sentence_characters.checked_div(sentence_count).unwrap_or(0),
            words,
        })
    }
}

impl Analysis {
    /// Repeated words for the AI to choose from, most used first.
    pub fn candidates(&self, limit: usize) -> Vec<(&str, usize)> {
        let mut found: Vec<(&str, usize)> = self
            .words
            .iter()
            .filter(|(_, word)| word.candidate && word.count >= 2)
            .map(|(lemma, word)| (lemma.as_str(), word.count))
            .collect();
        found.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        found.truncate(limit);
        found
    }

    /// Finds a word chosen by the AI. Compounds that the tokenizer splits are
    /// searched for in the text itself.
    pub fn find(&self, word: &str, text: &str) -> Option<WordCount> {
        let stem = word.strip_suffix("する").filter(|stem| !stem.is_empty());
        if let Some(found) = self
            .words
            .get(word)
            .or_else(|| stem.and_then(|stem| self.words.get(stem)))
        {
            return Some(found.clone());
        }
        [Some(word), stem].into_iter().flatten().find_map(|form| {
            let count = text.matches(form).count();
            (count > 0).then(|| WordCount {
                count,
                forms: vec![form.to_owned()],
                candidate: true,
            })
        })
    }
}

pub fn visible_characters(text: &str) -> usize {
    text.chars().filter(|c| !c.is_whitespace()).count()
}

pub fn hiragana(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '・')
        .map(|c| match c {
            'ァ'..='ヶ' => char::from_u32(c as u32 - 0x60).unwrap_or(c),
            _ => c,
        })
        .collect()
}

fn is_kanji(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{323af}' | '々')
}
fn is_katakana(c: char) -> bool {
    matches!(c, 'ァ'..='ヺ')
}
fn is_japanese(c: char) -> bool {
    is_kanji(c) || is_katakana(c) || matches!(c, 'ぁ'..='ゖ')
}

fn sentences(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for line in text.lines() {
        let mut current = String::new();
        let mut ended = false;
        for c in line.chars() {
            let ends = matches!(c, '。' | '！' | '？' | '!' | '?');
            // Closing brackets and repeated marks belong to the sentence they end.
            if ended && !ends && !matches!(c, '」' | '』' | '）' | ')') {
                push_sentence(&mut found, &mut current);
            }
            ended = ends || (ended && matches!(c, '」' | '』' | '）' | ')'));
            current.push(c);
        }
        push_sentence(&mut found, &mut current);
    }
    found
}

fn push_sentence(found: &mut Vec<String>, current: &mut String) {
    let sentence = current.trim();
    if sentence.chars().any(is_japanese) {
        found.push(sentence.to_owned());
    }
    current.clear();
}

fn read_entry(archive: &mut ZipArchive<File>, name: &str) -> Result<String, String> {
    let entry = archive
        .by_name(name)
        .map_err(|error| format!("Could not read part of the EPUB: {error}"))?;
    let mut bytes = Vec::new();
    entry
        .take(MAX_ENTRY_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Could not read part of the EPUB: {error}"))?;
    if bytes.len() as u64 > MAX_ENTRY_BYTES {
        return Err("A chapter in this EPUB is too large to analyze.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn local_name(name: &[u8]) -> String {
    let name = String::from_utf8_lossy(name);
    name.rsplit(':').next().unwrap_or_default().to_ascii_lowercase()
}

fn reader(xml: &str) -> Reader<&[u8]> {
    let mut reader = Reader::from_str(xml.trim_start_matches('\u{feff}'));
    // Real books contain sloppy markup; keep whatever text can be read.
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_unmatched_ends = true;
    reader
}

fn tags(xml: &str) -> Vec<(String, HashMap<String, String>)> {
    let mut reader = reader(xml);
    let mut found = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(event) | Event::Empty(event)) => {
                let attributes = event
                    .attributes()
                    .flatten()
                    .map(|attribute| {
                        let value = String::from_utf8_lossy(&attribute.value).into_owned();
                        (local_name(attribute.key.as_ref()), unescape(&value))
                    })
                    .collect();
                found.push((local_name(event.name().as_ref()), attributes));
            }
            Ok(Event::Eof) | Err(_) => return found,
            _ => {}
        }
    }
}

/// Decodes text that was escaped several times, such as `&amp;#12354;` for あ.
pub fn unescape_fully(value: &str) -> String {
    let mut text = value.to_owned();
    for _ in 0..4 {
        let next = unescape_once(&text);
        if next == text {
            break;
        }
        text = next;
    }
    text
}

/// Leaves a plain & and unknown codes as they are.
fn unescape_once(value: &str) -> String {
    let mut parts = value.split('&');
    let mut text = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let decoded = part.split_once(';').and_then(|(code, rest)| {
            Some((quick_xml::escape::unescape(&format!("&{code};")).ok()?.into_owned(), rest))
        });
        match decoded {
            Some((character, rest)) => {
                text.push_str(&character);
                text.push_str(rest);
            }
            None => {
                text.push('&');
                text.push_str(part);
            }
        }
    }
    text
}

fn unescape(value: &str) -> String {
    quick_xml::escape::unescape_with(value, |entity| match entity {
        "nbsp" => Some(" "),
        "hellip" => Some("…"),
        "mdash" => Some("—"),
        "ndash" => Some("–"),
        "ldquo" => Some("“"),
        "rdquo" => Some("”"),
        "lsquo" => Some("‘"),
        "rsquo" => Some("’"),
        "middot" => Some("·"),
        "times" => Some("×"),
        "amp" => Some("&"),
        "lt" => Some("<"),
        "gt" => Some(">"),
        "quot" => Some("\""),
        "apos" => Some("'"),
        _ => Some(""),
    })
    .map(|text| text.into_owned())
    .unwrap_or_else(|_| value.to_owned())
}

fn description(package: &str) -> String {
    let mut reader = reader(package);
    let mut inside = false;
    let mut text = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => inside = local_name(event.name().as_ref()) == "description",
            Ok(Event::End(_)) => inside = false,
            Ok(Event::Text(value)) if inside => {
                text.push_str(&unescape(&String::from_utf8_lossy(&value)))
            }
            Ok(Event::CData(value)) if inside => text.push_str(&String::from_utf8_lossy(&value)),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    // Blurbs are often stored as escaped HTML.
    document_text(&text, &mut HashMap::new())
        .chars()
        .take(2_000)
        .collect()
}

fn document_text(xml: &str, furigana: &mut HashMap<String, BTreeSet<String>>) -> String {
    let mut reader = reader(xml);
    let mut text = String::new();
    let mut skipped: Vec<String> = Vec::new();
    let (mut in_ruby, mut in_reading) = (false, false);
    let (mut base, mut reading) = (String::new(), String::new());
    // Neighbouring ruby elements often split one word: 灯(とう)台(だい).
    let mut previous: Option<(String, String)> = None;
    loop {
        let event = match reader.read_event() {
            Ok(Event::Eof) | Err(_) => break,
            Ok(event) => event,
        };
        match event {
            Event::Start(event) => {
                let name = local_name(event.name().as_ref());
                match name.as_str() {
                    "head" | "script" | "style" | "svg" | "rp" => skipped.push(name),
                    "ruby" => {
                        in_ruby = true;
                        base.clear();
                        reading.clear();
                    }
                    "rt" => in_reading = true,
                    _ if is_block(&name) => new_line(&mut text),
                    _ => {}
                }
            }
            Event::Empty(event) => {
                if is_block(&local_name(event.name().as_ref())) {
                    new_line(&mut text);
                }
            }
            Event::End(event) => {
                let name = local_name(event.name().as_ref());
                if skipped.last() == Some(&name) {
                    skipped.pop();
                } else if name == "rt" {
                    in_reading = false;
                } else if name == "ruby" {
                    in_ruby = false;
                    in_reading = false;
                    let current = (base.trim().to_owned(), hiragana(reading.trim()));
                    if !current.0.is_empty() && !current.1.is_empty() {
                        let joined = previous
                            .take()
                            .map(|(base, reading)| (base + &current.0, reading + &current.1));
                        for (base, reading) in [Some(current.clone()), joined.clone()].into_iter().flatten() {
                            furigana.entry(base).or_default().insert(reading);
                        }
                        previous = Some(joined.unwrap_or(current));
                    }
                } else if is_block(&name) {
                    new_line(&mut text);
                }
            }
            Event::Text(value) if skipped.is_empty() => {
                let value = unescape(&String::from_utf8_lossy(&value));
                add_text(&value, in_ruby, in_reading, &mut text, &mut base, &mut reading, &mut previous);
            }
            Event::CData(value) if skipped.is_empty() => {
                let value = String::from_utf8_lossy(&value).into_owned();
                add_text(&value, in_ruby, in_reading, &mut text, &mut base, &mut reading, &mut previous);
            }
            _ => {}
        }
    }
    text.trim().to_owned()
}

fn add_text(
    value: &str,
    in_ruby: bool,
    in_reading: bool,
    text: &mut String,
    base: &mut String,
    reading: &mut String,
    previous: &mut Option<(String, String)>,
) {
    if in_reading {
        reading.push_str(value);
        return;
    }
    // Line breaks in the markup are layout, not part of the sentence.
    let value: String = value.chars().filter(|c| !matches!(c, '\n' | '\r' | '\t')).collect();
    if in_ruby {
        base.push_str(value.trim());
        text.push_str(value.trim());
    } else if !value.is_empty() {
        *previous = None;
        text.push_str(&value);
    }
}

fn is_block(name: &str) -> bool {
    matches!(
        name,
        "p" | "div" | "br" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "tr" | "section"
            | "article" | "blockquote" | "hr" | "dt" | "dd"
    )
}

fn new_line(text: &mut String) {
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
}

fn resolve(package: &str, href: &str) -> String {
    let href = percent_decode(href.split(['#', '?']).next().unwrap_or_default());
    let folder = package.rsplit_once('/').map_or("", |(folder, _)| folder);
    let mut parts: Vec<&str> = Vec::new();
    for part in folder.split('/').chain(href.split('/')) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    parts.join("/")
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let hex = (bytes[index] == b'%')
            .then(|| bytes.get(index + 1..index + 3))
            .flatten()
            .and_then(|pair| std::str::from_utf8(pair).ok())
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        decoded.push(hex.unwrap_or(bytes[index]));
        index += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    pub(crate) fn epub(folder: &Path, chapters: &[&str]) -> std::path::PathBuf {
        let path = folder.join("generated.epub");
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        let mut add = |name: &str, body: &str| {
            zip.start_file(name, options).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        };
        add("META-INF/container.xml", r#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#);
        let items: String = (0..chapters.len())
            .map(|i| format!(r#"<item id="c{i}" href="text/c%20{i}.xhtml"/>"#))
            .collect();
        let refs: String = (0..chapters.len())
            .map(|i| format!(r#"<itemref idref="c{i}"/>"#))
            .collect();
        add("OPS/book.opf", &format!(r#"<package><metadata><dc:description>&lt;p&gt;海の話&lt;/p&gt;</dc:description></metadata><manifest><item id="n" href="nav.xhtml" properties="nav"/>{items}</manifest><spine><itemref idref="n"/>{refs}</spine></package>"#));
        add("OPS/nav.xhtml", "<html><body>目次</body></html>");
        for (i, chapter) in chapters.iter().enumerate() {
            add(
                &format!("OPS/text/c {i}.xhtml"),
                &format!("<html><head><title>無視</title></head><body>{chapter}</body></html>"),
            );
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn text_skips_furigana_but_keeps_it_for_checking() {
        let folder = tempfile::tempdir().unwrap();
        let path = epub(
            folder.path(),
            &["<p>古い<ruby>灯<rt>とう</rt></ruby><ruby>台<rt>だい</rt></ruby>が\n立っていた。</p><p>「帰ろう。」と<ruby>呟<rp>(</rp><rt>つぶや</rt><rp>)</rp></ruby>いた。&hellip;</p>"],
        );
        let before = std::fs::read(&path).unwrap();
        let book = extract(&path).unwrap();
        assert_eq!(book.description, "海の話");
        assert_eq!(book.chapters, ["古い灯台が立っていた。\n「帰ろう。」と呟いた。…"]);
        assert!(book.furigana["灯台"].contains("とうだい"));
        assert!(book.furigana["呟"].contains("つぶや"));
        assert_eq!(book.sentences_with(&["灯台".into()], 3), ["古い灯台が立っていた。"]);
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn words_are_counted_by_dictionary_form() {
        let book = BookText {
            chapters: vec!["灯台を眺める。灯台を眺めた。文化祭が始まる。".into()],
            ..Default::default()
        };
        let analysis = book.analyze().unwrap();
        let text = book.full_text();
        let gaze = analysis.find("眺める", &text).unwrap();
        assert_eq!((gaze.count, gaze.forms), (2, vec!["眺める".into(), "眺め".into()]));
        assert_eq!(analysis.find("文化祭", &text).unwrap().count, 1);
        assert!(analysis.find("羅針盤", &text).is_none());
        assert!(analysis.candidates(10).contains(&("灯台", 2)));
        assert_eq!(analysis.average_sentence, 7);
    }

    #[test]
    fn samples_skip_short_front_matter_and_differ_by_round() {
        let long: String = (0..2_000).map(|i| format!("第{i}の文です。\n")).collect();
        let book = BookText {
            chapters: vec!["奥付の短い文".into(), long],
            ..Default::default()
        };
        let first = book.sample(0);
        assert_eq!(first.len(), 3);
        assert!(!first.concat().contains("奥付"));
        assert_ne!(first, book.sample(1));
        assert!(book.sample(9).is_empty());
    }

    #[test]
    fn manga_pages_are_copied_in_reading_order() {
        let folder = tempfile::tempdir().unwrap();
        let path = epub(
            folder.path(),
            &["<img src=\"../logo.png\"/><svg><image xlink:href=\"../p%201.png\"/></svg>", "<img src=\"../p%201.png\"/><img src=\"../missing.png\"/><img src=\"../p2.png\"/>"],
        );
        let mut zip = zip::ZipWriter::new_append(File::options().read(true).write(true).open(&path).unwrap()).unwrap();
        for (name, width, height) in [("logo.png", 90, 40), ("p 1.png", 1_000, 2_000), ("p2.png", 400, 600)] {
            let mut png = std::io::Cursor::new(Vec::new());
            DynamicImage::new_rgba8(width, height).write_to(&mut png, image::ImageFormat::Png).unwrap();
            zip.start_file(format!("OPS/{name}"), zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(png.get_ref()).unwrap();
        }
        zip.finish().unwrap();
        let before = std::fs::read(&path).unwrap();
        let book = extract(&path).unwrap();
        assert!(book.is_manga());
        assert_eq!(book.images, ["OPS/logo.png", "OPS/p 1.png", "OPS/missing.png", "OPS/p2.png"]);
        let pages: Vec<_> = first_pages(&path, &book, 3).unwrap().iter().map(|page| image::load_from_memory(page).unwrap()).collect();
        assert_eq!(pages.iter().map(|page| (page.width(), page.height())).collect::<Vec<_>>(), [(784, 1_568), (400, 600)]);
        assert!(pages[1].to_rgb8().get_pixel(5, 5).0.iter().all(|value| *value > 250));
        assert_eq!(first_pages(&path, &book, 1).unwrap().len(), 1);
        assert_eq!(std::fs::read(&path).unwrap(), before);

        let nothing = epub(folder.path(), &["<p> </p>"]);
        assert!(extract(&nothing).unwrap_err().contains("page images"));
    }

    /// Reads real books listed in the file named by TMW_AI_BOOKS; sends nothing.
    #[test]
    #[ignore = "reads real books"]
    fn local_manga_pages() {
        for path in std::fs::read_to_string(std::env::var("TMW_AI_BOOKS").unwrap()).unwrap().lines() {
            let started = std::time::Instant::now();
            let path = Path::new(path);
            let result = extract(path).map(|book| {
                let pages = if book.is_manga() { first_pages(path, &book, 3) } else { Ok(vec![]) };
                (book.is_manga(), book.images.len(), pages.map(|pages| pages.iter().map(|page| page.len() / 1024).collect::<Vec<_>>()))
            });
            println!("{:.1?} {result:?}", started.elapsed());
        }
    }

    #[test]
    fn a_colophon_does_not_hide_manga() {
        let book = |characters: usize, images: usize| BookText {
            chapters: vec!["あ".repeat(characters)],
            images: (0..images).map(|i| i.to_string()).collect(),
            ..Default::default()
        };
        assert!(book(500, 190).is_manga());
        assert!(!book(500, 3).is_manga());
        assert!(!book(90_000, 190).is_manga());
    }

    #[test]
    fn repeatedly_escaped_titles_become_readable() {
        assert_eq!(unescape_fully("&amp;amp;#12354;&amp;#x306E; 1"), "あの 1");
        assert_eq!(unescape_fully("A & B; &lt;C&gt; &unknown;"), "A & B; <C> &unknown;");
    }
}
