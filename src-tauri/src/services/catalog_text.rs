//! One standard way to write titles, authors, series and volumes in the catalog.
//! User corrections are never passed through here.

use unicode_normalization::UnicodeNormalization;

/// Single normal spaces, whole characters (ビ, not ヒ plus a mark), no invisible
/// characters, and half-width letters and digits. Japanese punctuation is kept.
pub fn tidy(value: &str) -> String {
    let text: String = value
        .nfc()
        .filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{feff}' | '\u{ad}'))
        .map(|c| match c {
            '０'..='９' | 'Ａ'..='Ｚ' | 'ａ'..='ｚ' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c),
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_katakana(c: char) -> bool {
    matches!(c, '\u{30a0}'..='\u{30ff}')
}

fn is_japanese(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '々' | '〆')
}

/// Japanese names have no space between family and given name: 野村 美月 becomes 野村美月.
/// Anything that may be two people, a role or a foreign name keeps its space.
pub fn tidy_author(value: &str) -> String {
    const ROLES: [&str; 12] = ["著", "訳", "編", "作", "絵", "画", "原作", "原案", "監修", "編著", "編集", "イラスト"];
    let value = tidy(value);
    value
        .split_inclusive(['、', '，', ',', '/', '／', '&', '＆', ';', '；'])
        .map(|person| {
            let name = person.trim_start();
            let parts: Vec<&str> = name.split(' ').collect();
            let [family, given] = parts[..] else { return person.to_owned() };
            let bare = given.trim_end_matches(['、', '，', ',', '/', '／', '&', '＆', ';', '；']);
            let (Some(left), Some(right)) = (family.chars().last(), bare.chars().next()) else { return person.to_owned() };
            let one_person = family.chars().count() + bare.chars().count() <= 7
                && is_japanese(left)
                && is_japanese(right)
                && !(is_katakana(left) && is_katakana(right))
                && !ROLES.contains(&bare)
                && !ROLES.contains(&family);
            if one_person { person.replacen(name, &format!("{family}{given}"), 1) } else { person.to_owned() }
        })
        .collect()
}

/// "3" and "3.5" from "03" and "3.50". Anything else is not a plain number.
fn plain_number(value: &str) -> Option<String> {
    let valid = value.starts_with(|c: char| c.is_ascii_digit())
        && value.ends_with(|c: char| c.is_ascii_digit())
        && value.chars().all(|c| c.is_ascii_digit() || c == '.');
    if !valid || value.len() > 8 {
        return None;
    }
    value.parse::<f64>().ok().map(|number| number.to_string())
}

/// "第０２巻" is 2, "1～5" is 1-5 and "3（上）" is 3 上. Other labels are only tidied.
pub fn tidy_volume(value: &str) -> String {
    let text: String = tidy(value).nfkc().collect();
    let text = text.trim().trim_start_matches('第').trim_end_matches('巻').trim();
    if let Some(number) = plain_number(text) {
        return number;
    }
    if let Some((first, last)) = text.split_once(['-', '~', '〜', '–', '—']) {
        if let (Some(first), Some(last)) = (plain_number(first.trim()), plain_number(last.trim())) {
            return format!("{first}-{last}");
        }
    }
    if let Some(part) = ["上", "中", "下"].into_iter().find(|part| {
        text.trim_end_matches(')').ends_with(part)
    }) {
        let number = text.trim_end_matches(')').trim_end_matches(part).trim_end_matches('(').trim_end_matches('巻').trim();
        if let Some(number) = plain_number(number) {
            return format!("{number} {part}");
        }
    }
    text.to_owned()
}

/// Reads a volume such as "8", "(8)", "第8巻" or "vol.8" at the start of `text`, if it is
/// `volume`, and returns what follows it.
fn after_volume<'a>(text: &'a str, volume: &str) -> Option<&'a str> {
    let text = text.trim_start();
    let lower = text.to_ascii_lowercase();
    let opening = ["vol.", "vol", "第", "(", "（", "#"].into_iter().find(|mark| lower.starts_with(mark));
    let text = text[opening.map_or(0, str::len)..].trim_start();
    let end = text.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(text.len());
    let number = text[..end].trim_end_matches('.');
    if plain_number(number)? != volume {
        return None;
    }
    let rest = &text[number.len()..];
    match opening {
        Some("(") => rest.strip_prefix(')'),
        Some("（") => rest.strip_prefix('）'),
        _ => Some(rest.strip_prefix('巻').unwrap_or(rest)),
    }
}

/// Titles show the volume one way: "Series 8" or "Series 8 Subtitle".
pub fn tidy_title(title: &str, series: &str, volume: &str) -> String {
    let title = tidy(title);
    if plain_number(volume).is_none() {
        return title;
    }
    if let Some(rest) = title.strip_prefix(series).filter(|_| !series.is_empty()) {
        if let Some(rest) = after_volume(rest, volume) {
            return format!("{series} {volume} {}", rest.trim_start()).trim_end().to_owned();
        }
    }
    // The series name may be written differently, but a volume at the end is still clear.
    for (at, _) in title.char_indices().skip(1).filter(|(_, c)| matches!(c, '(' | '（' | '第')) {
        if after_volume(&title[at..], volume) == Some("") {
            return format!("{} {volume}", title[..at].trim_end());
        }
    }
    title
}

/// The number in a name ending like "_v8", which is often the version of the file.
pub fn version_suffix(name: &str) -> Option<(String, String)> {
    let name = tidy(name);
    let at = name.rfind(['v', 'V'])?;
    let before = name[..at].strip_suffix(['_', ' '])?;
    let number = &name[at + 1..];
    let number = number.chars().all(|c| c.is_ascii_digit()).then(|| plain_number(number))??;
    Some((before.trim_end().to_owned(), number))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spaces_width_and_characters_have_one_form() {
        assert_eq!(tidy(" 灯台の夏\u{3000}２  ＡＢ！\u{200b}"), "灯台の夏 2 AB！");
        assert_eq!(tidy("ヒ\u{309a}アノ"), "ピアノ");
        for (given, wanted) in [
            ("野村\u{3000}美月", "野村美月"), ("七斗 七", "七斗七"), ("アロハ 座長", "アロハ座長"),
            ("山田 灯、佐藤 海", "山田灯、佐藤海"), ("山田 灯, 佐藤 海", "山田灯, 佐藤海"),
            ("アンドレイ サプコフスキ", "アンドレイ サプコフスキ"), ("Gary  Chapman", "Gary Chapman"),
            ("夏生嵐彩 監修", "夏生嵐彩 監修"), ("野村美月 竹岡美穂", "野村美月 竹岡美穂"), ("平坂 読 渡 航", "平坂 読 渡 航"),
        ] {
            assert_eq!(tidy_author(given), wanted);
            assert_eq!(tidy_author(wanted), wanted);
        }
    }

    #[test]
    fn volumes_have_one_form_in_labels_and_titles() {
        for (given, wanted) in [
            ("第０２巻", "2"), ("3.0", "3"), ("3.5", "3.5"), ("1～5", "1-5"), ("3（上）", "3 上"), ("3 上", "3 上"),
            ("上", "上"), ("2024年9月号", "2024年9月号"), ("", ""),
        ] {
            assert_eq!(tidy_volume(given), wanted);
        }
        for (title, series, volume, wanted) in [
            ("Fake(8)", "Fake", "8", "Fake 8"), ("Fake 9", "Fake", "9", "Fake 9"), ("伝説３", "伝説", "3", "伝説 3"),
            ("灯台 第2巻 海", "灯台", "2", "灯台 2 海"), ("灯台 vol.02 ―海―", "灯台", "2", "灯台 2 ―海―"),
            ("〝朝顔〟灯台……（6）", "灯台……", "6", "〝朝顔〟灯台…… 6"),
            ("灯台2.5", "灯台", "2", "灯台2.5"), ("灯台20", "灯台", "2", "灯台20"), ("86―Alter.1 ─海─", "86―Alter", "1", "86―Alter.1 ─海─"),
            ("9S XIII", "9S", "15", "9S XIII"), ("灯台", "灯台", "1", "灯台"), ("灯台", "", "", "灯台"),
        ] {
            assert_eq!(tidy_title(title, series, volume), wanted);
            assert_eq!(tidy_title(wanted, series, volume), wanted);
        }
    }

    #[test]
    fn finds_file_versions_only_at_the_end() {
        assert_eq!(version_suffix("灯台_v8"), Some(("灯台".into(), "8".into())));
        for name in ["灯台 8", "灯台v", "v8", "灯台_v8 海", "Tarzan"] {
            assert_eq!(version_suffix(name), None);
        }
    }
}
