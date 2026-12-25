//! Editing `settings.json` in place, without writing the document again.
//!
//! The file belongs to the user and to Claude Code, so nothing in it may change
//! except the one setting this app adds or removes. Writing the whole document
//! back out would drop duplicate members, reformat numbers and change the
//! layout. Instead a small scanner finds where each member starts and ends,
//! and an [`Edit`] replaces just one byte range of the original text.
//!
//! The scanner checks the whole file as strict JSON (no comments, no trailing
//! commas) and never panics on bad input. It uses only `std`.
//!
//! Layout rules, so that enabling and then disabling gives the original bytes
//! back:
//!
//! - A new member goes after the last member of its object, with the same
//!   whitespace in front of it and the same spacing around its colon.
//! - Removing a member takes it and exactly one neighbouring comma.
//! - A file written on one line gets the new text on that line; a file with
//!   one member per line gets it on its own line, with the file's own line
//!   break (`\n` or `\r\n`) and indent.
//! - A byte order mark at the start is never part of an edit.

/// Nesting deeper than this is treated as not JSON, as `serde_json` does.
const MAX_DEPTH: usize = 128;

/// Why a file cannot be edited.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Fault {
    /// Not valid JSON (or empty).
    NotJson,
    /// Valid JSON in a shape this module does not edit: a top level that is
    /// not an object, an `env` that is not an object, or a repeated key.
    Unsupported,
}

/// What the file says about the setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum KeyValue {
    Missing,
    /// The string `"1"`.
    One,
    /// The string `"0"`.
    Zero,
    /// Anything else.
    Other,
}

/// Replace `start..end` of the original text with `text`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Edit {
    start: usize,
    end: usize,
    text: String,
}

impl Edit {
    pub(crate) fn apply(&self, raw: &str) -> String {
        let mut out = String::with_capacity(raw.len() + self.text.len());
        out.push_str(&raw[..self.start]);
        out.push_str(&self.text);
        out.push_str(&raw[self.end..]);
        out
    }
}

struct Member {
    /// The key with its escapes resolved.
    key: String,
    key_start: usize,
    key_end: usize,
    value_start: usize,
    value_end: usize,
}

struct Object {
    /// Offset of `{`.
    open: usize,
    /// Offset of `}`.
    close: usize,
    members: Vec<Member>,
}

struct Scanner<'a> {
    text: &'a str,
    bytes: &'a [u8],
}

impl<'a> Scanner<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            bytes: text.as_bytes(),
        }
    }

    fn at(&self, index: usize) -> Option<u8> {
        self.bytes.get(index).copied()
    }

    fn skip_ws(&self, mut index: usize) -> usize {
        while matches!(self.at(index), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            index += 1;
        }
        index
    }

    /// `start` is the opening quote; returns the offset after the closing one.
    fn string_end(&self, start: usize) -> Result<usize, Fault> {
        let mut index = start + 1;
        loop {
            match self.at(index) {
                None => return Err(Fault::NotJson),
                Some(b'"') => return Ok(index + 1),
                Some(b'\\') => match self.at(index + 1) {
                    Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => index += 2,
                    Some(b'u') => {
                        for offset in 0..4 {
                            if !matches!(self.at(index + 2 + offset), Some(c) if c.is_ascii_hexdigit())
                            {
                                return Err(Fault::NotJson);
                            }
                        }
                        index += 6;
                    }
                    _ => return Err(Fault::NotJson),
                },
                Some(c) if c < 0x20 => return Err(Fault::NotJson),
                Some(_) => index += 1,
            }
        }
    }

    fn number_end(&self, start: usize) -> Result<usize, Fault> {
        let mut index = start;
        if self.at(index) == Some(b'-') {
            index += 1;
        }
        match self.at(index) {
            Some(b'0') => index += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.at(index), Some(b'0'..=b'9')) {
                    index += 1;
                }
            }
            _ => return Err(Fault::NotJson),
        }
        if self.at(index) == Some(b'.') {
            index += 1;
            let digits = index;
            while matches!(self.at(index), Some(b'0'..=b'9')) {
                index += 1;
            }
            if index == digits {
                return Err(Fault::NotJson);
            }
        }
        if matches!(self.at(index), Some(b'e' | b'E')) {
            index += 1;
            if matches!(self.at(index), Some(b'+' | b'-')) {
                index += 1;
            }
            let digits = index;
            while matches!(self.at(index), Some(b'0'..=b'9')) {
                index += 1;
            }
            if index == digits {
                return Err(Fault::NotJson);
            }
        }
        Ok(index)
    }

    fn literal_end(&self, start: usize, word: &str) -> Result<usize, Fault> {
        if self.text[start..].starts_with(word) {
            Ok(start + word.len())
        } else {
            Err(Fault::NotJson)
        }
    }

    fn value_end(&self, start: usize, depth: usize) -> Result<usize, Fault> {
        if depth > MAX_DEPTH {
            return Err(Fault::NotJson);
        }
        match self.at(start) {
            Some(b'"') => self.string_end(start),
            Some(b'{') => self.object(start, depth).map(|object| object.close + 1),
            Some(b'[') => self.array_end(start, depth),
            Some(b't') => self.literal_end(start, "true"),
            Some(b'f') => self.literal_end(start, "false"),
            Some(b'n') => self.literal_end(start, "null"),
            Some(b'-' | b'0'..=b'9') => self.number_end(start),
            _ => Err(Fault::NotJson),
        }
    }

    fn array_end(&self, start: usize, depth: usize) -> Result<usize, Fault> {
        let mut index = self.skip_ws(start + 1);
        if self.at(index) == Some(b']') {
            return Ok(index + 1);
        }
        loop {
            let end = self.value_end(index, depth + 1)?;
            index = self.skip_ws(end);
            match self.at(index) {
                Some(b',') => index = self.skip_ws(index + 1),
                Some(b']') => return Ok(index + 1),
                _ => return Err(Fault::NotJson),
            }
        }
    }

    /// `open` is the `{`.
    fn object(&self, open: usize, depth: usize) -> Result<Object, Fault> {
        let mut members = Vec::new();
        let mut index = self.skip_ws(open + 1);
        if self.at(index) == Some(b'}') {
            return Ok(Object {
                open,
                close: index,
                members,
            });
        }
        loop {
            if self.at(index) != Some(b'"') {
                return Err(Fault::NotJson);
            }
            let key_start = index;
            let key_end = self.string_end(index)?;
            index = self.skip_ws(key_end);
            if self.at(index) != Some(b':') {
                return Err(Fault::NotJson);
            }
            let value_start = self.skip_ws(index + 1);
            let value_end = self.value_end(value_start, depth + 1)?;
            members.push(Member {
                key: decode(&self.text[key_start..key_end]),
                key_start,
                key_end,
                value_start,
                value_end,
            });
            index = self.skip_ws(value_end);
            match self.at(index) {
                Some(b',') => index = self.skip_ws(index + 1),
                Some(b'}') => {
                    return Ok(Object {
                        open,
                        close: index,
                        members,
                    })
                }
                _ => return Err(Fault::NotJson),
            }
        }
    }
}

/// The text of a JSON string token (quotes included) with escapes resolved.
fn decode(token: &str) -> String {
    let inner = token.get(1..token.len().saturating_sub(1)).unwrap_or("");
    let mut units: Vec<u16> = Vec::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            let mut buf = [0u16; 2];
            units.extend_from_slice(c.encode_utf16(&mut buf));
            continue;
        }
        match chars.next() {
            Some('b') => units.push(8),
            Some('f') => units.push(12),
            Some('n') => units.push(10),
            Some('r') => units.push(13),
            Some('t') => units.push(9),
            Some('u') => {
                let mut value: u16 = 0;
                for _ in 0..4 {
                    let digit = chars.next().and_then(|h| h.to_digit(16)).unwrap_or(0);
                    value = value * 16 + digit as u16;
                }
                units.push(value);
            }
            Some(other) => {
                let mut buf = [0u16; 2];
                units.extend_from_slice(other.encode_utf16(&mut buf));
            }
            None => {}
        }
    }
    String::from_utf16_lossy(&units)
}

fn has_duplicate(members: &[Member]) -> bool {
    members
        .iter()
        .enumerate()
        .any(|(index, member)| members[..index].iter().any(|seen| seen.key == member.key))
}

/// The whitespace right in front of the member whose key starts at `key_start`.
fn lead_ws(body: &str, key_start: usize) -> &str {
    let bytes = body.as_bytes();
    let mut index = key_start;
    while index > 0 && matches!(bytes[index - 1], b' ' | b'\t' | b'\n' | b'\r') {
        index -= 1;
    }
    &body[index..key_start]
}

/// The line break and the indent after it, when `ws` contains a line break.
fn split_lead(ws: &str) -> Option<(&str, &str)> {
    let newline = ws.rfind('\n')?;
    let line_break = if ws[..newline].ends_with('\r') {
        "\r\n"
    } else {
        "\n"
    };
    Some((line_break, &ws[newline + 1..]))
}

/// What to put in front of a new member so that it looks like its neighbour.
fn member_lead(ws: &str) -> String {
    match split_lead(ws) {
        Some((line_break, indent)) => format!("{line_break}{indent}"),
        None => ws.to_string(),
    }
}

/// A file read and checked, ready for an edit.
pub(crate) struct View<'a> {
    body: &'a str,
    /// Bytes of byte order mark in front of `body`.
    bom: usize,
    top: Object,
    env_index: Option<usize>,
    env: Option<Object>,
    key_index: Option<usize>,
}

/// Check `raw` and find the `env` object and `key` in it.
pub(crate) fn view<'a>(raw: &'a str, key: &str) -> Result<View<'a>, Fault> {
    let bom = if raw.starts_with('\u{feff}') {
        '\u{feff}'.len_utf8()
    } else {
        0
    };
    let body = &raw[bom..];
    let scanner = Scanner::new(body);
    let start = scanner.skip_ws(0);
    match scanner.at(start) {
        None => return Err(Fault::NotJson),
        Some(b'{') => {}
        Some(_) => {
            let end = scanner.value_end(start, 0)?;
            return if scanner.skip_ws(end) == body.len() {
                Err(Fault::Unsupported)
            } else {
                Err(Fault::NotJson)
            };
        }
    }
    let top = scanner.object(start, 0)?;
    if scanner.skip_ws(top.close + 1) != body.len() {
        return Err(Fault::NotJson);
    }
    if has_duplicate(&top.members) {
        return Err(Fault::Unsupported);
    }
    let env_index = top.members.iter().position(|member| member.key == "env");
    let mut env = None;
    let mut key_index = None;
    if let Some(index) = env_index {
        let value_start = top.members[index].value_start;
        if scanner.at(value_start) != Some(b'{') {
            return Err(Fault::Unsupported);
        }
        let object = scanner.object(value_start, 1)?;
        if has_duplicate(&object.members) {
            return Err(Fault::Unsupported);
        }
        key_index = object.members.iter().position(|member| member.key == key);
        env = Some(object);
    }
    Ok(View {
        body,
        bom,
        top,
        env_index,
        env,
        key_index,
    })
}

impl View<'_> {
    /// Whether the top level has an `env` member.
    pub(crate) fn has_env(&self) -> bool {
        self.env_index.is_some()
    }

    /// What the file says about the setting.
    pub(crate) fn key_value(&self) -> KeyValue {
        let (Some(env), Some(index)) = (&self.env, self.key_index) else {
            return KeyValue::Missing;
        };
        let member = &env.members[index];
        let token = &self.body[member.value_start..member.value_end];
        if !token.starts_with('"') {
            return KeyValue::Other;
        }
        match decode(token).as_str() {
            "1" => KeyValue::One,
            "0" => KeyValue::Zero,
            _ => KeyValue::Other,
        }
    }

    fn edit(&self, start: usize, end: usize, text: String) -> Edit {
        Edit {
            start: start + self.bom,
            end: end + self.bom,
            text,
        }
    }

    /// One indent step: the indent of the first top-level member, else two
    /// spaces.
    fn unit(&self) -> String {
        self.top
            .members
            .first()
            .and_then(|member| split_lead(lead_ws(self.body, member.key_start)))
            .map(|(_, indent)| indent)
            .filter(|indent| !indent.is_empty())
            .unwrap_or("  ")
            .to_string()
    }

    /// The edit that adds `"<key>": "1"`. Only for a file where
    /// [`Self::key_value`] is [`KeyValue::Missing`].
    pub(crate) fn add_key(&self, key: &str) -> Edit {
        let entry = |colon: &str| format!("\"{key}\"{colon}\"1\"");
        let unit = self.unit();
        if let (Some(env), Some(env_index)) = (&self.env, self.env_index) {
            if let Some(last) = env.members.last() {
                let lead = member_lead(lead_ws(self.body, last.key_start));
                let colon = &self.body[last.key_end..last.value_start];
                return self.edit(
                    last.value_end,
                    last.value_end,
                    format!(",{lead}{}", entry(colon)),
                );
            }
            // An empty `env`.
            let holder = &self.top.members[env_index];
            let colon = &self.body[holder.key_end..holder.value_start];
            let inner = match split_lead(lead_ws(self.body, holder.key_start)) {
                Some((line_break, indent)) => {
                    format!(
                        "{line_break}{indent}{unit}{}{line_break}{indent}",
                        entry(colon)
                    )
                }
                None => entry(colon),
            };
            return self.edit(env.open + 1, env.close, inner);
        }
        if let Some(last) = self.top.members.last() {
            let ws = lead_ws(self.body, last.key_start);
            let colon = &self.body[last.key_end..last.value_start];
            let value = match split_lead(ws) {
                Some((line_break, indent)) => {
                    format!(
                        "{{{line_break}{indent}{unit}{}{line_break}{indent}}}",
                        entry(colon)
                    )
                }
                None => format!("{{{}}}", entry(colon)),
            };
            return self.edit(
                last.value_end,
                last.value_end,
                format!(",{}\"env\"{colon}{value}", member_lead(ws)),
            );
        }
        // An empty top level.
        let inner = &self.body[self.top.open + 1..self.top.close];
        let text = match split_lead(inner) {
            Some((line_break, _)) => format!(
                "{line_break}  \"env\": {{{line_break}    {}{line_break}  }}{line_break}",
                entry(": ")
            ),
            None => format!("\"env\":{{{}}}", entry(":")),
        };
        self.edit(self.top.open + 1, self.top.close, text)
    }

    /// The edit that takes the setting out again, and `env` with it when
    /// `created_env` and nothing else is in it. `None` when it is not there.
    /// The caller has checked that the value is `"1"`.
    pub(crate) fn remove_key(&self, created_env: bool) -> Option<Edit> {
        let env = self.env.as_ref()?;
        let index = self.key_index?;
        if created_env && env.members.len() == 1 {
            return Some(self.remove_member(&self.top, self.env_index?));
        }
        Some(self.remove_member(env, index))
    }

    /// Remove a member and one comma next to it.
    fn remove_member(&self, object: &Object, index: usize) -> Edit {
        let members = &object.members;
        if members.len() == 1 {
            return self.edit(object.open + 1, object.close, String::new());
        }
        if index > 0 {
            return self.edit(
                members[index - 1].value_end,
                members[index].value_end,
                String::new(),
            );
        }
        self.edit(members[0].key_start, members[1].key_start, String::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG";

    fn enable(raw: &str) -> String {
        let found = view(raw, KEY).unwrap();
        assert_eq!(found.key_value(), KeyValue::Missing);
        found.add_key(KEY).apply(raw)
    }

    fn disable(raw: &str, created_env: bool) -> String {
        let found = view(raw, KEY).unwrap();
        assert_eq!(found.key_value(), KeyValue::One);
        found.remove_key(created_env).unwrap().apply(raw)
    }

    /// Enabling changes the text, the result is valid and says `"1"`, and
    /// disabling gives the original bytes back.
    fn round_trip(raw: &str) -> String {
        let created_env = !view(raw, KEY).unwrap().has_env();
        let on = enable(raw);
        assert_ne!(on, raw);
        assert_eq!(view(&on, KEY).unwrap().key_value(), KeyValue::One, "{on:?}");
        assert_eq!(disable(&on, created_env), raw);
        on
    }

    #[test]
    fn pretty_two_space_with_env_members() {
        let raw = "{\n  \"theme\": \"dark\",\n  \"env\": {\n    \"A\": \"b\"\n  },\n  \"model\": \"opus\"\n}\n";
        let on = round_trip(raw);
        assert_eq!(
            on,
            "{\n  \"theme\": \"dark\",\n  \"env\": {\n    \"A\": \"b\",\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  },\n  \"model\": \"opus\"\n}\n"
        );
    }

    #[test]
    fn pretty_without_env_gets_env_at_the_end() {
        let raw = "{\n  \"theme\": \"dark\"\n}\n";
        let on = round_trip(raw);
        assert_eq!(
            on,
            "{\n  \"theme\": \"dark\",\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n"
        );
    }

    #[test]
    fn four_space_indent() {
        let on = round_trip("{\n    \"theme\": \"dark\"\n}\n");
        assert!(on.contains(
            "\n    \"env\": {\n        \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n    }"
        ));
        round_trip("{\n    \"env\": {\n        \"A\": \"b\"\n    }\n}\n");
    }

    #[test]
    fn tab_indent() {
        let on = round_trip("{\n\t\"theme\": \"dark\"\n}\n");
        assert!(
            on.contains("\n\t\"env\": {\n\t\t\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n\t}")
        );
        round_trip("{\n\t\"env\": {\n\t\t\"A\": \"b\"\n\t}\n}\n");
    }

    #[test]
    fn crlf_stays_crlf_and_every_new_line_break_is_crlf() {
        let raw = "{\r\n  \"theme\": \"dark\"\r\n}\r\n";
        let on = round_trip(raw);
        assert_eq!(on.matches('\n').count(), on.matches("\r\n").count());
        round_trip("{\r\n  \"env\": {\r\n    \"A\": \"b\"\r\n  }\r\n}\r\n");
    }

    #[test]
    fn compact_one_line() {
        let on = round_trip("{\"theme\":\"dark\"}");
        assert_eq!(
            on,
            "{\"theme\":\"dark\",\"env\":{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"1\"}}"
        );
        let on = round_trip("{\"env\":{\"A\":\"b\"}}");
        assert_eq!(
            on,
            "{\"env\":{\"A\":\"b\",\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"1\"}}"
        );
        round_trip("{ \"theme\": \"dark\" }");
    }

    #[test]
    fn a_byte_order_mark_is_never_part_of_an_edit() {
        let raw = "\u{feff}{\n  \"theme\": \"dark\"\n}\n";
        let on = round_trip(raw);
        assert!(on.starts_with("\u{feff}{\n"));
        assert_eq!(on.matches('\u{feff}').count(), 1);
    }

    #[test]
    fn no_trailing_newline() {
        let on = round_trip("{\n  \"theme\": \"dark\"\n}");
        assert!(on.ends_with("}\n}"));
    }

    #[test]
    fn an_empty_env() {
        let on = round_trip("{\n  \"env\": {}\n}\n");
        assert_eq!(
            on,
            "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n"
        );
        round_trip("{\"env\":{}}");
        round_trip("{\"theme\":1,\"env\":{}}");
    }

    #[test]
    fn an_empty_top_level() {
        assert_eq!(
            enable("{}"),
            "{\"env\":{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"1\"}}"
        );
        assert_eq!(
            enable("{\n}\n"),
            "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n"
        );
        round_trip("{}");
        round_trip("{}\n");
    }

    #[test]
    fn the_env_member_need_not_be_last() {
        round_trip("{\n  \"env\": {\n    \"A\": \"b\"\n  },\n  \"model\": \"opus\"\n}\n");
        round_trip("{\"env\":{\"A\":1},\"model\":\"opus\"}");
    }

    #[test]
    fn our_member_in_the_middle_or_first_is_removed_with_one_comma() {
        let key = "\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"";
        let middle =
            format!("{{\n  \"env\": {{\n    \"A\": 1,\n    {key},\n    \"B\": 2\n  }}\n}}\n");
        assert_eq!(
            disable(&middle, false),
            "{\n  \"env\": {\n    \"A\": 1,\n    \"B\": 2\n  }\n}\n"
        );
        let first = format!("{{\n  \"env\": {{\n    {key},\n    \"B\": 2\n  }}\n}}\n");
        assert_eq!(
            disable(&first, false),
            "{\n  \"env\": {\n    \"B\": 2\n  }\n}\n"
        );
        let compact = format!("{{\"env\":{{{}}}}}", key.replace(": ", ":"));
        assert_eq!(disable(&compact, false), "{\"env\":{}}");
    }

    #[test]
    fn an_env_we_created_goes_with_our_key_only_while_it_is_empty() {
        let on = "{\n  \"theme\": \"dark\",\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n";
        assert_eq!(disable(on, true), "{\n  \"theme\": \"dark\"\n}\n");
        assert!(disable(on, false).contains("\"env\": {}"));
        let filled = "{\"env\":{\"A\":1,\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"1\"}}";
        assert_eq!(disable(filled, true), "{\"env\":{\"A\":1}}");
    }

    #[test]
    fn other_values_are_untouched_byte_for_byte() {
        let raw = "{\n  \"big\": 12345678901234567890.123,\n  \"exp\": 1E+400,\n  \"dup\": {\"a\": 1, \"a\": 2},\n  \"esc\": \"\\u00e9\\n\"\n}\n";
        let on = round_trip(raw);
        for token in [
            "12345678901234567890.123",
            "1E+400",
            "{\"a\": 1, \"a\": 2}",
            "\"\\u00e9\\n\"",
        ] {
            assert!(on.contains(token), "{token} survives in {on:?}");
        }
    }

    #[test]
    fn a_repeated_key_at_the_top_or_in_env_is_unsupported() {
        assert_eq!(
            view("{\"a\":1,\"a\":2}", KEY).err(),
            Some(Fault::Unsupported)
        );
        assert_eq!(
            view("{\"env\":{},\"env\":{}}", KEY).err(),
            Some(Fault::Unsupported)
        );
        assert_eq!(
            view("{\"env\":{\"A\":1,\"A\":2}}", KEY).err(),
            Some(Fault::Unsupported)
        );
        // Keys are compared after their escapes are resolved.
        assert_eq!(
            view("{\"env\":{},\"\\u0065nv\":{}}", KEY).err(),
            Some(Fault::Unsupported)
        );
    }

    #[test]
    fn shapes_that_are_not_edited() {
        for raw in [
            "{\"env\":[]}",
            "{\"env\":null}",
            "{\"env\":\"x\"}",
            "[]",
            "[{}]",
            "\"x\"",
            "7",
        ] {
            assert_eq!(view(raw, KEY).err(), Some(Fault::Unsupported), "{raw}");
        }
    }

    #[test]
    fn text_that_is_not_json() {
        for raw in [
            "",
            "  \n",
            "{",
            "{ nope",
            "{\"a\":1,}",
            "{\"a\":}",
            "{\"a\" 1}",
            "{'a':1}",
            "{\"a\":01}",
            "{\"a\":1.}",
            "{\"a\":-}",
            "{\"a\":\"\\x\"}",
            "{\"a\":\"\\u12\"}",
            "{\"a\":tru}",
            "{} {}",
            "{}x",
            "{\"a\":1} // c",
            "{\"a\":\"\n\"}",
            "[1,]",
            "[1 2]",
        ] {
            assert_eq!(view(raw, KEY).err(), Some(Fault::NotJson), "{raw:?}");
        }
    }

    #[test]
    fn nesting_that_is_too_deep_is_rejected_not_crashed() {
        let deep = format!("{{\"a\":{}{}}}", "[".repeat(300), "]".repeat(300));
        assert_eq!(view(&deep, KEY).err(), Some(Fault::NotJson));
        let ok = format!("{{\"a\":{}{}}}", "[".repeat(50), "]".repeat(50));
        assert!(view(&ok, KEY).is_ok());
    }

    #[test]
    fn what_the_file_says_about_the_key() {
        let value = |v: &str| {
            let raw = format!("{{\"env\":{{\"{KEY}\":{v}}}}}");
            view(&raw, KEY).unwrap().key_value()
        };
        assert_eq!(value("\"1\""), KeyValue::One);
        assert_eq!(value("\"\\u0031\""), KeyValue::One);
        assert_eq!(value("\"0\""), KeyValue::Zero);
        assert_eq!(value("\"true\""), KeyValue::Other);
        assert_eq!(value("1"), KeyValue::Other);
        assert_eq!(value("null"), KeyValue::Other);
        assert_eq!(value("{\"x\":\"secret\"}"), KeyValue::Other);
        assert_eq!(
            view("{\"env\":{\"A\":\"1\"}}", KEY).unwrap().key_value(),
            KeyValue::Missing
        );
        assert_eq!(view("{}", KEY).unwrap().key_value(), KeyValue::Missing);
    }

    #[test]
    fn non_ascii_text_survives() {
        let raw = "{\n  \"名前\": \"héllo\",\n  \"env\": {\n    \"Ä\": \"ß\"\n  }\n}\n";
        round_trip(raw);
    }
}
