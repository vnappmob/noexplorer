//! What a user changes on the pages of a Word document and the slides of a PowerPoint deck (design
//! O17): the text of a paragraph or a shape, its look, a picture, notes, the slides' order. Each
//! act is a chain of amba's paragraph and slide edits, every one checked by amba's gate against the
//! document just before it; officeedit.rs keeps the result as one step of undo, or drops it all.
//! Also where those things are: the pages the viewer draws don't say which paragraph a line belongs
//! to, so the document is laid out once more here, once per revision (`Paper`).
//!
//! Offsets are characters, not UTF-16 units. A line break inside a paragraph is `\n` in Word's text
//! and U+000B in PowerPoint's, as amba reads them; a new paragraph is another string of the list.

use crate::office;
use amba::docx::owner_format::{self as word_format, Span};
use amba::docx::para_replace::{ParaMatches, replace_matches};
use amba::docx::target::{ParaScope, within};
use amba::docx::{para_delete, para_edit, para_places, para_split};
use amba::docx_layout::{self, PagedDocument, ParagraphFragment, STORY_BASE, StoryKind, StoryPara};
use amba::edit_docx::DocEdited;
use amba::pptx::para_edit::{self as slide_edit, Target};
use amba::pptx::{format_edit, new_text, para_atoms};
use amba::pptx_layout::{self, SlideDeck};
use amba_office as amba;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

/// A picture put on a slide, at most.
const PICTURE_MAX: u64 = 30 * 1024 * 1024;

/// Where everything of one revision is. The drawings are dropped: the viewer has its own.
pub enum Paper {
    /// And how many pages it has.
    Word(Box<PagedDocument>, usize),
    Slides(SlideDeck),
}

impl Paper {
    pub fn word(bytes: &[u8]) -> Result<Paper, String> {
        let o = docx_layout::LayoutOptions { hit_regions: false, ..Default::default() };
        let mut d = docx_layout::layout_docx(bytes, &office::fonts(), &o).map_err(|e| e.to_string())?;
        let n = d.pages.len();
        d.pages = vec![];
        Ok(Paper::Word(Box::new(d), n))
    }
    pub fn slides(bytes: &[u8]) -> Result<Paper, String> {
        let o = pptx_layout::SlideOptions { hit_regions: false, ..Default::default() };
        let mut d = pptx_layout::layout_pptx(bytes, &office::fonts(), &o).map_err(|e| e.to_string())?;
        d.slides.iter_mut().for_each(|s| s.list = Default::default());
        Ok(Paper::Slides(d))
    }
}

type Box4 = [f32; 4];

/// What can be changed on a page. Mirrors `Places` in officepages.ts.
#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Places {
    /// `pages`: how many there are now, counted.
    Word {
        pages: usize,
        paras: Vec<ParaAt>,
    },
    Slides {
        bodies: Vec<BodyAt>,
        pictures: Vec<PictureAt>,
        empty: Vec<EmptyAt>,
        notes: String,
        hidden: bool,
    },
}

/// A paragraph's piece on this page (a long one is on two).
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ParaAt {
    pub p: u32,
    /// "body", or where else: "header", "footer", "text box", "footnote", "endnote".
    pub part: &'static str,
    pub rect: Box4,
    /// Where the text begins on the first line, after a list's label.
    pub text_x: Option<f32>,
    pub start: u32,
    pub end: u32,
    pub text: String,
}

#[derive(Serialize, Debug)]
pub struct BodyAt {
    pub shape: u32,
    pub cell: Option<(usize, usize)>,
    /// The shape's box; `lines`: its text's.
    pub rect: Box4,
    pub lines: Box4,
}
#[derive(Serialize, Debug)]
pub struct PictureAt {
    pub shape: u32,
    pub name: String,
    pub rect: Box4,
}
/// An empty placeholder ("Click to add title").
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EmptyAt {
    pub shape: Option<u32>,
    pub ph_type: String,
    pub idx: u32,
    pub role: String,
    pub size: Option<f32>,
    pub rect: Box4,
}

fn r4(r: &amba::display::Rect) -> Box4 {
    [r.x, r.y, r.w, r.h]
}
fn join(a: Box4, b: Box4) -> Box4 {
    let (x, y) = (a[0].min(b[0]), a[1].min(b[1]));
    [x, y, (a[0] + a[2]).max(b[0] + b[2]) - x, (a[1] + a[3]).max(b[1] + b[3]) - y]
}

impl Paper {
    pub fn places(&self, page: u32) -> Places {
        match self {
            Paper::Word(d, pages) => {
                let at = |f: &ParagraphFragment| {
                    let (part, text) = match f.paragraph.checked_sub(STORY_BASE) {
                        None => ("body", d.texts.get(f.paragraph as usize)?),
                        Some(i) => {
                            let s = d.stories.get(i as usize)?;
                            let part = match s.kind {
                                StoryKind::Header => "header",
                                StoryKind::Footer => "footer",
                                StoryKind::TextBox => "text box",
                                StoryKind::Footnote => "footnote",
                                StoryKind::Endnote => "endnote",
                            };
                            (part, &s.text)
                        }
                    };
                    Some(ParaAt {
                        p: f.paragraph,
                        part,
                        rect: r4(&f.rect),
                        text_x: f.text_x,
                        start: f.start,
                        end: f.end,
                        text: text.clone(),
                    })
                };
                let all = d.fragments.iter().chain(&d.story_fragments).filter(|f| f.page == page);
                Places::Word { pages: *pages, paras: all.filter_map(at).collect() }
            }
            Paper::Slides(d) => {
                let Some(s) = d.slides.iter().find(|s| s.index == page) else {
                    return Places::Slides {
                        bodies: vec![],
                        pictures: vec![],
                        empty: vec![],
                        notes: String::new(),
                        hidden: false,
                    };
                };
                let mut bodies: Vec<BodyAt> = vec![];
                for t in s.texts.iter().filter(|t| t.shape_para.is_some()) {
                    let Ok(shape) = t.edit_shape.as_ref().unwrap_or(&t.shape).parse::<u32>() else { continue };
                    let cell = t.cell.map(|(r, c)| (r as usize, c as usize));
                    let rect = r4(&t.rect);
                    match bodies.iter_mut().find(|b| b.shape == shape && b.cell == cell) {
                        Some(b) => b.lines = join(b.lines, rect),
                        None => bodies.push(BodyAt { shape, cell, rect, lines: rect }),
                    }
                }
                // A shape of its own is clicked anywhere in it, not only on its words.
                for b in &mut bodies {
                    b.rect = b.lines;
                    if b.cell.is_some() {
                        continue;
                    }
                    if let Some(f) = s.shapes.iter().find(|x| x.id == b.shape.to_string() && x.rot == 0.0) {
                        b.rect = join(b.rect, r4(f.frame.as_ref().unwrap_or(&f.rect)));
                    }
                }
                let pictures = s.shapes.iter().filter(|x| x.kind == "picture").filter_map(|x| {
                    Some(PictureAt { shape: x.id.parse().ok()?, name: x.name.clone(), rect: r4(&x.rect) })
                });
                let empty = s.placeholders.iter().map(|p| EmptyAt {
                    shape: p.shape.as_ref().and_then(|i| i.parse().ok()),
                    ph_type: p.ph_type.clone(),
                    idx: p.idx,
                    role: p.role.clone(),
                    size: p.size,
                    rect: r4(&p.rect),
                });
                Places::Slides {
                    pictures: pictures.collect(),
                    empty: empty.collect(),
                    bodies,
                    notes: s.notes.clone(),
                    hidden: s.hidden,
                }
            }
        }
    }

    fn story(&self, p: u32) -> Option<&StoryPara> {
        match self {
            Paper::Word(d, _) => p.checked_sub(STORY_BASE).and_then(|i| d.stories.get(i as usize)),
            Paper::Slides(_) => None,
        }
    }
    /// How amba addresses paragraph `p`: a header's, a note's… count from the start of their own.
    fn scope(&self, p: u32) -> Result<(ParaScope, u32), String> {
        if p < STORY_BASE {
            return Ok((ParaScope::Body, p));
        }
        let s = self.story(p).ok_or(GONE)?;
        Ok((scope_of(s)?, s.index))
    }
}

fn scope_of(s: &StoryPara) -> Result<ParaScope, String> {
    let part = || s.part.clone().ok_or_else(|| GONE.to_owned());
    Ok(match s.kind {
        StoryKind::Header | StoryKind::Footer => ParaScope::Part(part()?),
        StoryKind::TextBox => ParaScope::TextBox { host: s.host, ordinal: s.ordinal },
        StoryKind::Footnote | StoryKind::Endnote => ParaScope::Note { part: part()?, id: s.note.clone().ok_or(GONE)? },
    })
}

const GONE: &str = "This text isn't there any more: click it again";

// ---------- reading a place ----------

/// Which text is meant. Mirrors `Spot` in officepages.ts.
#[derive(Deserialize, Debug, Clone)]
#[serde(untagged)]
pub enum Spot {
    Para { p: u32, was: String },
    Body { slide: usize, shape: u32, cell: Option<(usize, usize)> },
}

/// A place's text and its look between `from` and `to` ((paragraph, character); none: all of it).
#[derive(Serialize, Debug)]
pub struct Reading {
    /// One per paragraph (Word: the one).
    pub text: Vec<String>,
    /// Why it can't be changed.
    pub locked: Option<String>,
    /// amba's readout: `font`, `size`, `bold`… null where it's mixed.
    pub format: Value,
}

pub type Mark = (usize, usize);

/// Why amba won't change something, for someone who has never heard of runs.
fn word_why(e: para_edit::ParaError) -> String {
    use para_edit::{ParaError, ParaRefusal as R};
    let r = match e {
        ParaError::Failed(e) => return e,
        ParaError::Refused(r) => r,
    };
    let what = match r {
        R::NotFound => return GONE.into(),
        R::Field => "a field (a page number, a date, a table of contents…)",
        R::Note => "the mark of a footnote or endnote",
        R::Tracked | R::TrackedInside | R::TrackedRow => "tracked changes",
        R::Control => "a form field (content control)",
        R::Link => "a link",
        R::Object => "a picture or an object",
        R::SharedNote => "a note used in several places",
        R::NestedTable => "a table inside a table",
        R::Section => return "A section ends here: NoExplorer can't join or split it".into(),
        R::BadText => return "The text is too long, or has characters Word can't keep".into(),
        R::NoList => return "This document has no list of that kind".into(),
        r => return format!("NoExplorer can't change this here: {}", r.message()),
    };
    format!("This part has {what}: change it in Word")
}
fn slide_why(e: slide_edit::ParaError) -> String {
    use slide_edit::{ParaError, ParaRefusal as R};
    let r = match e {
        ParaError::Failed(e) => return e,
        ParaError::Refused(r) => r,
    };
    match r {
        R::NotFound => GONE.into(),
        R::Field => "This line has a field (a slide number, a date…): change it in PowerPoint".into(),
        R::Math => "This line has an equation: change it in PowerPoint".into(),
        R::Frame | R::NoText | R::Unsupported => "NoExplorer can't change this text: use PowerPoint".into(),
        r => format!("NoExplorer can't change this here: {}", r.message()),
    }
}

fn target(slide: usize, shape_id: u32, cell: Option<Mark>, para: usize) -> Target {
    Target { slide, shape_id, cell, para }
}

/// Every paragraph of a text body, or why one can't be read.
fn body(input: &[u8], slide: usize, shape: u32, cell: Option<Mark>) -> Result<Vec<Result<String, String>>, String> {
    use slide_edit::{ParaError::Refused, ParaRefusal::NotFound};
    let mut out = vec![];
    loop {
        match slide_edit::paragraph_text_at(input, &target(slide, shape, cell, out.len())) {
            Ok(t) => out.push(Ok(t)),
            Err(Refused(NotFound)) if !out.is_empty() => return Ok(out),
            Err(e) if out.is_empty() && !matches!(e, Refused(slide_edit::ParaRefusal::Field)) => {
                return Err(slide_why(e));
            }
            Err(e) => out.push(Err(slide_why(e))),
        }
    }
}

pub fn read(input: &[u8], paper: &Paper, spot: &Spot, from: Option<Mark>, to: Option<Mark>) -> Result<Reading, String> {
    match spot {
        Spot::Para { p, was } => {
            let (scope, i) = paper.scope(*p)?;
            let locked = within(&scope, || para_edit::check_paragraph(input, i, was)).err().map(word_why);
            let span = span(i, was, from.map_or(0, |m| m.1), to.map_or(len(was), |m| m.1));
            let format = within(&scope, || word_format::read_format(input, &span));
            let format = format.ok().and_then(|f| serde_json::to_value(f).ok()).unwrap_or_default();
            Ok(Reading { text: vec![was.clone()], locked, format })
        }
        Spot::Body { slide, shape, cell } => {
            let all = body(input, *slide, *shape, *cell)?;
            let locked = all.iter().find_map(|t| t.as_ref().err().cloned());
            let text: Vec<String> = all.into_iter().map(Result::unwrap_or_default).collect();
            let (a, b) = marks(&text, from, to);
            let mut format: Option<Value> = None;
            for (para, from, to) in lines(&text, a, b) {
                let Ok(f) = format_edit::read_format_at(input, &target(*slide, *shape, *cell, para), from, to) else {
                    continue;
                };
                let f = serde_json::to_value(f).unwrap_or_default();
                match &mut format {
                    None => format = Some(f),
                    // Another paragraph, another look: mixed.
                    Some(Value::Object(all)) => {
                        all.iter_mut().filter(|(k, v)| f[k.as_str()] != **v).for_each(|(_, v)| *v = Value::Null)
                    }
                    _ => {}
                }
            }
            Ok(Reading { text, locked, format: format.unwrap_or_default() })
        }
    }
}

fn len(s: &str) -> usize {
    s.chars().count()
}
fn span(p: u32, text: &str, from: usize, to: usize) -> Span {
    let text = text.to_owned();
    Span { from: p, from_text: text.clone(), from_offset: from, to: p, to_text: text, to_offset: to }
}
/// The whole text where no part of it is meant, and never past its end.
fn marks(text: &[String], from: Option<Mark>, to: Option<Mark>) -> (Mark, Mark) {
    let last = text.len().saturating_sub(1);
    let end = (last, text.last().map_or(0, |t| len(t)));
    let fit = |m: Mark| if m.0 > last { end } else { (m.0, m.1.min(len(&text[m.0]))) };
    let (a, b) = (from.map_or((0, 0), fit), to.map_or(end, fit));
    if a <= b { (a, b) } else { (b, a) }
}
/// The paragraphs from `a` to `b`, each with the part of it that's meant.
fn lines(text: &[String], a: Mark, b: Mark) -> Vec<(usize, usize, usize)> {
    (a.0..=b.0.min(text.len().saturating_sub(1)))
        .map(|i| (i, if i == a.0 { a.1 } else { 0 }, if i == b.0 { b.1 } else { len(&text[i]) }))
        .collect()
}

// ---------- changing it ----------

/// One thing the user did. Mirrors `TextAct` in officepages.ts.
#[derive(Deserialize, Debug)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum TextAct {
    /// A Word paragraph: its new text (more strings: split into more), then a look for a part of it.
    Para {
        p: u32,
        was: String,
        text: Vec<String>,
        from: Option<Mark>,
        to: Option<Mark>,
        look: Option<word_format::FormatChange>,
    },
    /// ⌫ at the start of a paragraph: it goes on the end of the one before.
    Join {
        p: u32,
        was: String,
        text: String,
    },
    DeletePara {
        p: u32,
        was: String,
    },
    /// The text of a shape or a table's cell on a slide.
    Body {
        slide: usize,
        shape: u32,
        cell: Option<Mark>,
        was: Vec<String>,
        text: Vec<String>,
        from: Option<Mark>,
        to: Option<Mark>,
        look: Option<format_edit::FormatChange>,
    },
    /// Text for a placeholder the slide has no shape for yet.
    Fill {
        slide: usize,
        ph_type: String,
        idx: u32,
        text: Vec<String>,
    },
    Notes {
        slide: usize,
        text: String,
    },
    Duplicate {
        slide: usize,
    },
    DeleteSlide {
        slide: usize,
    },
    MoveSlide {
        slide: usize,
        to: usize,
    },
    /// Another picture in a picture's place, from a file on this computer.
    Picture {
        slide: usize,
        shape: u32,
        file: String,
    },
    Replace {
        find: String,
        with: String,
        case: bool,
    },
}

pub struct Done {
    /// None: there was nothing to change.
    pub bytes: Option<Vec<u8>>,
    /// For Undo's tooltip.
    pub what: String,
    pub note: Option<String>,
    pub count: Option<usize>,
}

/// The document through a chain of edits; `is` stays the last one that passed the gate.
struct Work {
    is: Vec<u8>,
    changed: bool,
}

const REFUSED: &str = "This change was refused to protect the file";

impl Work {
    fn word(&mut self, e: DocEdited) -> Result<(), String> {
        let g = amba::gate_docx::verify_docx_edit(&self.is, &e.bytes, &e.scope, None);
        self.gated(g, e.bytes)
    }
    fn slides(&mut self, bytes: Vec<u8>, scope: &amba::pptx::ops::DeckScope) -> Result<(), String> {
        let g = amba::gate_pptx::verify_pptx_edit(&self.is, &bytes, scope);
        self.gated(g, bytes)
    }
    fn gated(&mut self, g: amba::gate::GateReport, bytes: Vec<u8>) -> Result<(), String> {
        if !g.ok {
            return Err(format!("{REFUSED}: {}", g.problems.first().map_or("", String::as_str)));
        }
        self.is = bytes;
        self.changed = true;
        Ok(())
    }

    /// Paragraph `p` with the text of `to[0]`, and one more after it for each other string.
    fn para(&mut self, p: u32, was: &str, to: &[String]) -> Result<(), String> {
        let first = to.first().map_or("", String::as_str);
        if to.len() < 2 {
            if first != was {
                self.word(para_edit::edit_paragraph_text(&self.is, p, was, first).map_err(word_why)?.edited)?;
            }
            return Ok(());
        }
        // All of it typed into the one paragraph, then cut where each new one starts.
        let mut rest = to.concat();
        let mut from = was.to_owned();
        for (i, t) in to[..to.len() - 1].iter().enumerate() {
            let e = para_split::split_paragraph_typed(&self.is, p + i as u32, &from, &rest, None, len(t));
            let e = e.map_err(word_why)?;
            self.word(e.edited)?;
            rest = e.second;
            from = rest.clone();
        }
        Ok(())
    }

    /// Text body `at` from `was` to `to`: the paragraphs both begin and end with stay as they are.
    fn body(&mut self, at: (usize, u32, Option<Mark>), was: &[String], to: &[String]) -> Result<(), String> {
        let t = |para| target(at.0, at.1, at.2, para);
        let empty = [String::new()];
        let to = if to.is_empty() { &empty[..] } else { to };
        let head = was.iter().zip(to).take_while(|(a, b)| a == b).count();
        let most = was.len().min(to.len()) - head;
        let tail = was.iter().rev().zip(to.iter().rev()).take(most).take_while(|(a, b)| a == b).count();
        let (mut head, mut old, mut new) = (head, was.len() - head - tail, to.len() - head - tail);
        if old == 0 && new == 0 {
            return Ok(());
        }
        // Only taken away, or only added: a paragraph beside takes part, for something to join or cut.
        if old == 0 || new == 0 {
            head = head.saturating_sub(1);
            (old, new) = (old + 1, new + 1);
        }
        let mut old_text = was[head..head + old].to_vec();
        let new_text = &to[head..head + new];
        while old_text.len() > new {
            // The last ones go: emptied first, so nothing of them is left in the paragraph before.
            let last = old_text.len() - 1;
            if !old_text[last].is_empty() {
                self.slide_text(&t(head + last), &old_text[last], "")?;
            }
            let e = para_atoms::join_paragraphs(&self.is, &t(head + last - 1)).map_err(slide_why)?;
            self.slides(e.bytes, &e.scope)?;
            old_text.pop();
        }
        // From the end, so a paragraph that becomes several doesn't move the others.
        for i in (0..old_text.len()).rev() {
            let mine = if i + 1 == old_text.len() { new_text[i..].join("\n") } else { new_text[i].clone() };
            self.slide_text(&t(head + i), &old_text[i], &mine)?;
        }
        Ok(())
    }
    fn slide_text(&mut self, t: &Target, was: &str, to: &str) -> Result<(), String> {
        if was == to {
            return Ok(());
        }
        let e = slide_edit::edit_text_at(&self.is, t, to).map_err(slide_why)?;
        self.slides(e.bytes, &e.scope)
    }

    fn deck(&mut self, op: Value, media: &[(String, Vec<u8>)]) -> Result<String, String> {
        let ops = amba::pptx::ops::parse_ops(&json!([op]))?;
        let with = amba::pptx::apply::Inputs { media, limit: None };
        let e = amba::edit_pptx::edit_pptx_bytes(&self.is, &ops, &with, false)?;
        self.slides(e.bytes, &e.scope)?;
        Ok(e.applied.join("; "))
    }
}

/// Does `act` to `input`.
pub fn run(input: &[u8], paper: &Paper, act: TextAct) -> Result<Done, String> {
    let mut w = Work { is: input.to_vec(), changed: false };
    let mut note = None;
    let mut count = None;
    let what = match act {
        TextAct::Para { p, was, text, from, to, look } => {
            let (scope, i) = paper.scope(p)?;
            within(&scope, || -> Result<(), String> {
                w.para(i, &was, &text)?;
                let Some(look) = look else { return Ok(()) };
                let (a, b) = marks(&text, from, to);
                let text_at = |m: Mark| text.get(m.0).cloned().unwrap_or_default();
                let span = Span {
                    from: i + a.0 as u32,
                    from_text: text_at(a),
                    from_offset: a.1,
                    to: i + b.0 as u32,
                    to_text: text_at(b),
                    to_offset: b.1,
                };
                match word_format::format_span(&w.is, &span, &look) {
                    Ok(f) => w.word(f.edited),
                    // It already looks like that.
                    Err(para_edit::ParaError::Refused(para_edit::ParaRefusal::NoChange)) => Ok(()),
                    Err(e) => Err(word_why(e)),
                }
            })?;
            "Edit text"
        }
        TextAct::Join { p, was, text } => {
            let (scope, i) = paper.scope(p)?;
            let before = before(paper, p).ok_or("There's nothing before it to join")?;
            within(&scope, || -> Result<(), String> {
                w.para(i, &was, std::slice::from_ref(&text))?;
                let e = para_split::merge_paragraphs(&w.is, i - 1, &before, &text).map_err(word_why)?;
                w.word(e.edited)
            })?;
            "Join paragraphs"
        }
        TextAct::DeletePara { p, was } => {
            let (scope, i) = paper.scope(p)?;
            let block = (scope == ParaScope::Body)
                .then(|| para_places::body_paragraphs(&w.is))
                .transpose()?
                .and_then(|all| all.into_iter().nth(i as usize))
                .filter(|b| b.top_level);
            match (block, before(paper, p)) {
                // A paragraph of its own goes with its mark; the text is checked first.
                (Some(b), _) => {
                    para_edit::check_paragraph(&w.is, i, &was).map_err(word_why)?;
                    let ops = json!([{ "op": "delete_blocks", "block": b.block + 1, "count": 1 }]);
                    let ops = amba::docx::ops::parse_ops(&ops)?;
                    let e = amba::edit_docx::edit_docx_bytes(&w.is, &ops, false, None, false)?;
                    w.word(e)?;
                }
                // In a cell, a header…: up to the end of the one before.
                (None, Some(before)) => within(&scope, || {
                    let e = para_delete::delete_range(&w.is, i - 1, &before, len(&before), i, &was, len(&was));
                    w.word(e.map_err(word_why)?.edited)
                })?,
                // The first there: it stays, empty.
                (None, None) => within(&scope, || w.para(i, &was, &[String::new()]))?,
            }
            "Delete paragraph"
        }
        TextAct::Body { slide, shape, cell, was, text, from, to, look } => {
            if was != text {
                let now: Result<Vec<_>, _> = body(&w.is, slide, shape, cell)?.into_iter().collect();
                if now? != was {
                    return Err(GONE.into());
                }
                w.body((slide, shape, cell), &was, &text)?;
            }
            if let Some(look) = look {
                let (a, b) = marks(&text, from, to);
                for (para, from, to) in lines(&text, a, b) {
                    match format_edit::format_paragraph_at(&w.is, &target(slide, shape, cell, para), from, to, &look) {
                        Ok(f) => w.slides(f.bytes, &f.scope)?,
                        Err(slide_edit::ParaError::Refused(slide_edit::ParaRefusal::NoChange)) => {}
                        Err(e) => return Err(slide_why(e)),
                    }
                }
            }
            "Edit text"
        }
        TextAct::Fill { slide, ph_type, idx, text } => {
            let text = text.join("\n");
            if !text.is_empty() {
                let ph_type = Some(ph_type).filter(|t| !t.is_empty());
                let at = new_text::NewTextShape::Placeholder { ph_type, idx };
                let e = new_text::create_text_shape(&w.is, slide, &at, &text).map_err(slide_why)?;
                w.slides(e.bytes, &e.scope)?;
            }
            "Add text"
        }
        TextAct::Notes { slide, text } => {
            w.deck(json!({ "op": "set_notes", "slide": slide, "text": text }), &[])?;
            "Edit notes"
        }
        TextAct::Duplicate { slide } => {
            w.deck(json!({ "op": "duplicate_slide", "slide": slide }), &[])?;
            "Duplicate slide"
        }
        TextAct::DeleteSlide { slide } => {
            let Paper::Slides(d) = paper else { return Err(GONE.into()) };
            if d.slides.len() < 2 {
                return Err("A deck keeps at least one slide".into());
            }
            w.deck(json!({ "op": "delete_slide", "slide": slide }), &[])?;
            "Delete slide"
        }
        TextAct::MoveSlide { slide, to } => {
            if slide != to {
                w.deck(json!({ "op": "move_slide", "slide": slide, "to": to }), &[])?;
            }
            "Move slide"
        }
        TextAct::Picture { slide, shape, file } => {
            let (name, bytes) = picture(Path::new(&file))?;
            let op = json!({ "op": "set_picture", "slide": slide, "shape_id": shape, "image": name, "fit": true });
            w.deck(op, &[(name, bytes)])?;
            "Replace picture"
        }
        TextAct::Replace { find, with, case } => {
            let left;
            (count, left) = match paper {
                Paper::Word(d, _) => replace_word(&mut w, d, &find, &with, case)?,
                Paper::Slides(d) => replace_slides(&mut w, d, &find, &with, case)?,
            };
            if left > 0 {
                note = Some(format!("{left} left as they were: inside a link, a field or tracked changes"));
            }
            "Replace"
        }
    };
    Ok(Done { bytes: w.changed.then_some(w.is), what: what.into(), note, count })
}

/// The paragraph just before `p` in the same text.
fn before(paper: &Paper, p: u32) -> Option<String> {
    let Paper::Word(d, _) = paper else { return None };
    if p < STORY_BASE {
        return d.texts.get(p.checked_sub(1)? as usize).cloned();
    }
    let s = paper.story(p)?;
    let (scope, at) = (scope_of(s).ok()?, s.index.checked_sub(1)?);
    d.stories.iter().find(|x| x.index == at && scope_of(x).as_ref() == Ok(&scope)).map(|x| x.text.clone())
}

fn picture(file: &Path) -> Result<(String, Vec<u8>), String> {
    let m = std::fs::metadata(file).map_err(|e| e.to_string())?;
    if m.len() > PICTURE_MAX {
        return Err("The picture is too big (over 30 MB)".into());
    }
    let b = std::fs::read(file).map_err(|e| e.to_string())?;
    // By what's in it: a name can lie.
    let ext = match b.as_slice() {
        [0x89, b'P', b'N', b'G', ..] => "png",
        [0xff, 0xd8, 0xff, ..] => "jpg",
        [b'G', b'I', b'F', b'8', ..] => "gif",
        _ => return Err("Only PNG, JPEG and GIF pictures can go into a slide".into()),
    };
    Ok((format!("picture.{ext}"), b))
}

/// Where `find` is in `text`, as characters.
fn hits(text: &str, find: &str, case: bool) -> Vec<(usize, usize)> {
    let fold = |s: &str| -> Vec<char> {
        s.chars().map(|c| if case { c } else { c.to_lowercase().next().unwrap_or(c) }).collect()
    };
    let (t, f) = (fold(text), fold(find));
    let mut out = vec![];
    let mut i = 0;
    while !f.is_empty() && i + f.len() <= t.len() {
        if t[i..i + f.len()] == f[..] {
            out.push((i, i + f.len()));
            i += f.len();
        } else {
            i += 1;
        }
    }
    out
}

/// Replaces everywhere: the body, then headers, notes and text boxes. (replaced, left alone)
fn replace_word(
    w: &mut Work,
    d: &PagedDocument,
    find: &str,
    with: &str,
    case: bool,
) -> Result<(Option<usize>, usize), String> {
    let mut groups: Vec<(ParaScope, Vec<ParaMatches>)> = vec![];
    let body = d.texts.iter().enumerate().map(|(i, t)| (ParaScope::Body, i as u32, t));
    let rest = d.stories.iter().filter_map(|s| Some((scope_of(s).ok()?, s.index, &s.text)));
    for (scope, index, text) in body.chain(rest) {
        let ranges = hits(text, find, case);
        if ranges.is_empty() {
            continue;
        }
        let g = match groups.iter().position(|g| g.0 == scope) {
            Some(i) => &mut groups[i].1,
            None => {
                groups.push((scope, vec![]));
                &mut groups.last_mut().unwrap().1
            }
        };
        if !g.iter().any(|m| m.index == index) {
            g.push(ParaMatches { index, expected: text.clone(), ranges });
        }
    }
    let (mut done, mut left) = (0, 0);
    for (scope, paras) in groups {
        let all: usize = paras.iter().map(|p| p.ranges.len()).sum();
        match within(&scope, || replace_matches(&w.is, &paras, with)) {
            Ok((e, c)) => {
                if let Some(e) = e {
                    within(&scope, || w.word(e))?;
                }
                done += c.replaced;
                left += c.skipped_tracked + c.skipped_other;
            }
            Err(para_edit::ParaError::Refused(_)) => left += all,
            Err(e) => return Err(word_why(e)),
        }
    }
    Ok((Some(done), left))
}

fn replace_slides(
    w: &mut Work,
    d: &SlideDeck,
    find: &str,
    with: &str,
    case: bool,
) -> Result<(Option<usize>, usize), String> {
    let (mut done, mut left) = (0, 0);
    for s in &d.slides {
        let mut seen = vec![];
        for t in s.texts.iter().filter(|t| t.shape_para.is_some()) {
            let Ok(shape) = t.edit_shape.as_ref().unwrap_or(&t.shape).parse::<u32>() else { continue };
            let cell = t.cell.map(|(r, c)| (r as usize, c as usize));
            let at = target(s.index as usize + 1, shape, cell, t.shape_para.unwrap_or(0) as usize);
            if seen.contains(&at) {
                continue; // Another line of a paragraph done already.
            }
            seen.push(at);
            let text = match slide_edit::paragraph_text_at(&w.is, &at) {
                Ok(t) => t,
                Err(_) => {
                    left += hits(&t.text, find, case).len();
                    continue;
                }
            };
            let found = hits(&text, find, case);
            // From the end: the places before stay where they are, and each keeps its own look.
            for &(a, b) in found.iter().rev() {
                let now = slide_edit::paragraph_text_at(&w.is, &at).map_err(slide_why)?;
                let c: Vec<char> = now.chars().collect();
                let to: String = c[..a].iter().copied().chain(with.chars()).chain(c[b..].iter().copied()).collect();
                w.slide_text(&at, &now, &to)?;
            }
            done += found.len();
        }
    }
    Ok((Some(done), left))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn zip(parts: &[(&str, String)]) -> Vec<u8> {
        use std::io::Write;
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
        for (name, text) in parts {
            z.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(text.as_bytes()).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    const XML: &str = r#"<?xml version="1.0" encoding="UTF-8"?>"#;
    const PKG: &str = "http://schemas.openxmlformats.org/package/2006";
    const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

    /// A document: "One two three" (two bold), "Second", a 1×2 table ("a", "b"), "Last", and a
    /// paragraph with a page number field.
    fn docx() -> Vec<u8> {
        const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        const CT: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml";
        let p = |t: &str| format!(r#"<w:p><w:r><w:t xml:space="preserve">{t}</w:t></w:r></w:p>"#);
        let cell = |t: &str| format!(r#"<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>{}</w:tc>"#, p(t));
        let body = format!(
            r#"<w:p><w:r><w:t xml:space="preserve">One </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>two</w:t></w:r><w:r><w:t xml:space="preserve"> three</w:t></w:r></w:p>{}<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>{}{}</w:tr></w:tbl>{}<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>"#,
            p("Second"),
            cell("a"),
            cell("b"),
            p("Last"),
        );
        zip(&[
            (
                "[Content_Types].xml",
                format!(
                    r#"{XML}<Types xmlns="{PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="{CT}.document.main+xml"/></Types>"#
                ),
            ),
            (
                "_rels/.rels",
                format!(
                    r#"{XML}<Relationships xmlns="{PKG}/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>"#
                ),
            ),
            (
                "word/document.xml",
                format!(
                    r#"{XML}<w:document xmlns:w="{W}"><w:body>{body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>"#
                ),
            ),
        ])
    }

    /// A deck of one slide: a title ("Hello") and a red picture under it.
    fn pptx() -> Vec<u8> {
        const P: &str = r#"xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main""#;
        const CT: &str = "application/vnd.openxmlformats-officedocument.presentationml";
        let r = format!(r#"xmlns:r="{REL}""#);
        let rels = |list: &[(&str, &str, &str)]| {
            let all: String = list
                .iter()
                .map(|(id, t, to)| format!(r#"<Relationship Id="{id}" Type="{REL}/{t}" Target="{to}"/>"#))
                .collect();
            format!(r#"{XML}<Relationships xmlns="{PKG}/relationships">{all}</Relationships>"#)
        };
        let xfrm =
            |t: &str, y: u32| format!(r#"<{t}><a:off x="914400" y="{y}"/><a:ext cx="3657600" cy="914400"/></{t}>"#);
        let group = r#"<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>"#;
        let empty = format!(r#"<p:cSld><p:spTree>{group}</p:spTree></p:cSld>"#);
        let map = r#"bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink""#;
        let slide = format!(
            r#"{XML}<p:sld {P} {r}><p:cSld><p:spTree>{group}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>{}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:nvPicPr><p:cNvPr id="3" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>{}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld></p:sld>"#,
            xfrm("a:xfrm", 914400),
            xfrm("a:xfrm", 2743200),
        );
        let part = |n: &str, t: &str| format!(r#"<Override PartName="/ppt/{n}.xml" ContentType="{CT}.{t}+xml"/>"#);
        let color = |n: &str, c: &str| format!(r#"<a:{n}><a:srgbClr val="{c}"/></a:{n}>"#);
        let colors: String = ["dk1", "lt1", "dk2", "lt2"]
            .iter()
            .zip(["000000", "FFFFFF", "222222", "EEEEEE"])
            .map(|(n, c)| color(n, c))
            .chain((1..=6).map(|i| color(&format!("accent{i}"), "4472C4")))
            .chain(["hlink", "folHlink"].map(|n| color(n, "0563C1")))
            .collect();
        let font =
            |n: &str| format!(r#"<a:{n}><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:{n}>"#);
        let fill = r#"<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>"#;
        let theme = format!(
            r#"{XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="T">{colors}</a:clrScheme><a:fontScheme name="T">{}{}</a:fontScheme><a:fmtScheme name="T"><a:fillStyleLst>{}</a:fillStyleLst><a:lnStyleLst>{}</a:lnStyleLst><a:effectStyleLst>{}</a:effectStyleLst><a:bgFillStyleLst>{}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"#,
            font("majorFont"),
            font("minorFont"),
            fill.repeat(3),
            format!("<a:ln>{fill}</a:ln>").repeat(3),
            "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3),
            fill.repeat(3),
        );
        let mut parts: Vec<(&str, Vec<u8>)> = [
            (
                "[Content_Types].xml",
                format!(
                    r#"{XML}<Types xmlns="{PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>{}{}{}{}<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>"#,
                    part("presentation", "presentation.main"),
                    part("slides/slide1", "slide"),
                    part("slideLayouts/slideLayout1", "slideLayout"),
                    part("slideMasters/slideMaster1", "slideMaster"),
                ),
            ),
            ("_rels/.rels", rels(&[("rId1", "officeDocument", "ppt/presentation.xml")])),
            (
                "ppt/presentation.xml",
                format!(
                    r#"{XML}<p:presentation {P} {r}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>"#
                ),
            ),
            (
                "ppt/_rels/presentation.xml.rels",
                rels(&[
                    ("rId1", "slideMaster", "slideMasters/slideMaster1.xml"),
                    ("rId2", "slide", "slides/slide1.xml"),
                    ("rId3", "theme", "theme/theme1.xml"),
                ]),
            ),
            ("ppt/slides/slide1.xml", slide),
            (
                "ppt/slides/_rels/slide1.xml.rels",
                rels(&[("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"), ("rId2", "image", "../media/image1.png")]),
            ),
            (
                "ppt/slideLayouts/slideLayout1.xml",
                format!(r#"{XML}<p:sldLayout {P} {r}>{empty}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#),
            ),
            (
                "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
                rels(&[("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")]),
            ),
            (
                "ppt/slideMasters/slideMaster1.xml",
                format!(
                    r#"{XML}<p:sldMaster {P} {r}>{empty}<p:clrMap {map}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>"#
                ),
            ),
            (
                "ppt/slideMasters/_rels/slideMaster1.xml.rels",
                rels(&[("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"), ("rId2", "theme", "../theme/theme1.xml")]),
            ),
            ("ppt/theme/theme1.xml", theme),
        ]
        .into_iter()
        .map(|(n, t)| (n, t.into_bytes()))
        .collect();
        parts.push(("ppt/media/image1.png", png([255, 0, 0])));
        use std::io::Write;
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
        for (name, bytes) in parts {
            z.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(&bytes).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    fn png(c: [u8; 3]) -> Vec<u8> {
        let mut out = std::io::Cursor::new(vec![]);
        image::RgbImage::from_pixel(4, 4, image::Rgb(c)).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }
    fn slide_act(b: &[u8], v: Value) -> Result<Done, String> {
        run(b, &Paper::slides(b).unwrap(), serde_json::from_value(v).unwrap())
    }

    #[test]
    fn a_slides_picture_is_replaced_in_its_place() {
        let b = pptx();
        let Places::Slides { bodies, pictures, .. } = Paper::slides(&b).unwrap().places(0) else { panic!() };
        assert_eq!((bodies.len(), pictures.len()), (1, 1));
        let (shape, rect) = (pictures[0].shape, pictures[0].rect);
        let file = std::env::temp_dir().join(format!("nx-picture-{}.png", std::process::id()));
        std::fs::write(&file, png([0, 0, 255])).unwrap();
        let act = |file: &Path| json!({ "do": "picture", "slide": 1, "shape": shape, "file": file });
        let done = slide_act(&b, act(&file));
        // Something that isn't a picture, whatever it's called.
        std::fs::write(&file, b"not a picture").unwrap();
        let refused = slide_act(&b, act(&file));
        std::fs::remove_file(&file).unwrap();
        assert!(refused.is_err());
        let after = done.unwrap().bytes.unwrap();
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(&after)).unwrap();
        let blue = (0..z.len()).any(|i| {
            use std::io::Read;
            let mut one = vec![];
            z.by_index(i).unwrap().read_to_end(&mut one).unwrap();
            one == png([0, 0, 255])
        });
        assert!(blue);
        let Places::Slides { pictures, bodies, .. } = Paper::slides(&after).unwrap().places(0) else { panic!() };
        assert_eq!((pictures.len(), bodies.len()), (1, 1));
        assert!((pictures[0].rect[0] + pictures[0].rect[2] / 2.0 - rect[0] - rect[2] / 2.0).abs() < 1.0);
    }

    #[test]
    fn slides_are_duplicated_moved_and_deleted_but_one_stays() {
        let b = pptx();
        assert!(slide_act(&b, json!({ "do": "deleteSlide", "slide": 1 })).is_err());
        let two = slide_act(&b, json!({ "do": "duplicate", "slide": 1 })).unwrap().bytes.unwrap();
        let two = slide_act(
            &two,
            json!({ "do": "body", "slide": 2, "shape": 2, "cell": null, "was": ["Hello"], "text": ["Second", "line"] }),
        )
        .unwrap()
        .bytes
        .unwrap();
        let first = |b: &[u8]| {
            let p = Paper::slides(b).unwrap();
            read(b, &p, &Spot::Body { slide: 1, shape: 2, cell: None }, None, None).unwrap().text
        };
        assert_eq!(first(&two), ["Hello"]);
        let moved = slide_act(&two, json!({ "do": "moveSlide", "slide": 2, "to": 1 })).unwrap().bytes.unwrap();
        assert_eq!(first(&moved), ["Second", "line"]);
        let one = slide_act(&moved, json!({ "do": "deleteSlide", "slide": 2 })).unwrap().bytes.unwrap();
        assert_eq!(first(&one), ["Second", "line"]);
    }

    fn texts(b: &[u8]) -> Vec<String> {
        let Paper::Word(d, _) = Paper::word(b).unwrap() else { panic!() };
        d.texts
    }
    fn act(b: &[u8], v: Value) -> Result<Done, String> {
        run(b, &Paper::word(b).unwrap(), serde_json::from_value(v).unwrap())
    }
    fn did(b: &[u8], v: Value) -> Vec<u8> {
        act(b, v).unwrap().bytes.unwrap()
    }
    fn bold(b: &[u8], p: u32, was: &str, from: usize, to: usize) -> Value {
        let spot = Spot::Para { p, was: was.into() };
        read(b, &Paper::word(b).unwrap(), &spot, Some((0, from)), Some((0, to))).unwrap().format["bold"].clone()
    }

    #[test]
    fn a_paragraph_keeps_its_look() {
        let b = docx();
        assert_eq!(texts(&b), ["One two three", "Second", "a", "b", "Last", "Page 1"]);
        let b = did(&b, json!({ "do": "para", "p": 0, "was": "One two three", "text": ["One two or three"] }));
        assert_eq!(texts(&b)[0], "One two or three");
        assert_eq!(bold(&b, 0, "One two or three", 4, 7), json!(true));
        assert_eq!(bold(&b, 0, "One two or three", 8, 16), json!(false));
        // Mixed: neither.
        assert_eq!(bold(&b, 0, "One two or three", 0, 16), Value::Null);
        // A cell.
        let b = did(&b, json!({ "do": "para", "p": 3, "was": "b", "text": ["bee"] }));
        assert_eq!(texts(&b)[2..4], ["a", "bee"]);
        // The page was read before someone changed it.
        assert!(act(&b, json!({ "do": "para", "p": 1, "was": "Other", "text": ["x"] })).is_err());
        // Nothing to do is no step.
        assert!(act(&b, json!({ "do": "para", "p": 1, "was": "Second", "text": ["Second"] })).unwrap().bytes.is_none());
    }

    #[test]
    fn enter_backspace_and_delete() {
        let b = docx();
        let b = did(&b, json!({ "do": "para", "p": 1, "was": "Second", "text": ["Sec", "", "ond!"] }));
        assert_eq!(texts(&b)[..5], ["One two three", "Sec", "", "ond!", "a"]);
        let b = did(&b, json!({ "do": "join", "p": 3, "was": "ond!", "text": "ond" }));
        let b = did(&b, json!({ "do": "join", "p": 2, "was": "ond", "text": "ond" }));
        assert_eq!(texts(&b)[..3], ["One two three", "Second", "a"]);
        let b = did(&b, json!({ "do": "deletePara", "p": 1, "was": "Second" }));
        assert_eq!(texts(&b), ["One two three", "a", "b", "Last", "Page 1"]);
        // A cell always keeps a paragraph.
        assert!(act(&b, json!({ "do": "join", "p": 2, "was": "b", "text": "b" })).is_err());
    }

    #[test]
    fn a_look_for_a_part_of_it() {
        let b = docx();
        let v = json!({ "do": "para", "p": 1, "was": "Second", "text": ["Second one"], "from": [0, 7], "to": [0, 10], "look": { "bold": true, "align": "center" } });
        let b = did(&b, v);
        assert_eq!(bold(&b, 1, "Second one", 0, 6), json!(false));
        assert_eq!(bold(&b, 1, "Second one", 7, 10), json!(true));
        let spot = Spot::Para { p: 1, was: "Second one".into() };
        let r = read(&b, &Paper::word(&b).unwrap(), &spot, None, None).unwrap();
        assert_eq!(r.format["align"], "center");
        assert_eq!(r.locked, None);
    }

    #[test]
    fn fields_stay() {
        let b = docx();
        let b = did(&b, json!({ "do": "para", "p": 5, "was": "Page 1", "text": ["On page 1"] }));
        assert_eq!(texts(&b)[5], "On page 1");
        let e = act(&b, json!({ "do": "para", "p": 5, "was": "On page 1", "text": ["On page 7"] })).err().unwrap();
        assert!(e.contains("field"), "{e}");
    }

    #[test]
    fn replace_everywhere() {
        let b = docx();
        let r = act(&b, json!({ "do": "replace", "find": "S", "with": "z", "case": false })).unwrap();
        assert_eq!(r.count, Some(2));
        assert_eq!(texts(r.bytes.as_ref().unwrap())[..5], ["One two three", "zecond", "a", "b", "Lazt"]);
        let r = act(&b, json!({ "do": "replace", "find": "S", "with": "z", "case": true })).unwrap();
        assert_eq!(r.count, Some(1));
        assert_eq!(hits("aXaxa", "ax", false), [(0, 2), (2, 4)]);
        assert_eq!(hits("Việt việt", "VIỆT", false).len(), 2);
    }

    #[test]
    fn where_a_paragraph_is() {
        let Places::Word { paras, .. } = Paper::word(&docx()).unwrap().places(0) else { panic!() };
        assert_eq!(paras.len(), 6);
        assert!(paras[1].rect[1] > paras[0].rect[1] && paras[3].rect[0] > paras[2].rect[0]);
    }

    /// The whole of it on real files: `NOEXPLORER_TEST_OFFICE=<folder>`, any .docx and .pptx there.
    #[test]
    #[ignore]
    fn real_files() {
        let dir = PathBuf::from(std::env::var("NOEXPLORER_TEST_OFFICE").unwrap());
        for f in std::fs::read_dir(dir).unwrap().flatten().map(|e| e.path()) {
            let b = std::fs::read(&f).unwrap();
            let name = crate::util::file_name(&f.to_string_lossy());
            let t0 = std::time::Instant::now();
            if name.ends_with(".docx") {
                let paper = Paper::word(&b).unwrap();
                let Paper::Word(d, _) = &paper else { panic!() };
                println!("{name}: {} paragraphs, laid out in {:?}", d.texts.len(), t0.elapsed());
                let (mut ok, mut no) = (0, 0);
                let all = d.texts.iter().enumerate().map(|(i, t)| (i as u32, t));
                for (p, t) in all.chain(d.stories.iter().enumerate().map(|(i, s)| (STORY_BASE + i as u32, &s.text))) {
                    let t0 = std::time::Instant::now();
                    let v = json!({ "do": "para", "p": p, "was": t, "text": [format!("{t}é")] });
                    match run(&b, &paper, serde_json::from_value(v).unwrap()) {
                        Ok(_) => ok += 1,
                        Err(e) => {
                            no += 1;
                            println!("  {p} {:?}: {e}", t.chars().take(40).collect::<String>());
                        }
                    }
                    if p == 0 {
                        println!("  one edit {:?}", t0.elapsed());
                    }
                }
                println!("  {ok} can be typed in, {no} can't");
            } else if name.ends_with(".pptx") {
                let paper = Paper::slides(&b).unwrap();
                let Paper::Slides(d) = &paper else { panic!() };
                println!("{name}: {} slides, laid out in {:?}", d.slides.len(), t0.elapsed());
                for s in &d.slides {
                    let Places::Slides { bodies, pictures, empty, .. } = paper.places(s.index) else { panic!() };
                    println!(
                        "  slide {}: {} texts, {} pictures, {} empty",
                        s.index + 1,
                        bodies.len(),
                        pictures.len(),
                        empty.len()
                    );
                    let slide = s.index as usize + 1;
                    for x in bodies {
                        let spot = Spot::Body { slide, shape: x.shape, cell: x.cell };
                        let t0 = std::time::Instant::now();
                        let r = read(&b, &paper, &spot, None, None).unwrap();
                        let read_in = t0.elapsed();
                        if let Some(l) = &r.locked {
                            println!("    locked: {l}");
                            continue;
                        }
                        let base = |was: &[String], text: &[String]| json!({ "do": "body", "slide": slide, "shape": x.shape, "cell": x.cell, "was": was, "text": text });
                        let go = |b: &[u8], v: Value| {
                            run(b, &paper, serde_json::from_value(v).unwrap()).map(|d| d.bytes.unwrap())
                        };
                        // One more line, a change, then back to one line.
                        let more: Vec<String> = [&["New".to_owned()][..], &r.text, &["end".to_owned()]].concat();
                        let t0 = std::time::Instant::now();
                        let c = go(&b, base(&r.text, &more)).unwrap();
                        if x.cell.is_none() {
                            println!("    {:?}: read {read_in:?}, edit {:?}", r.text.first(), t0.elapsed());
                        }
                        assert_eq!(read(&c, &paper, &spot, None, None).unwrap().text, more);
                        let one = vec!["Only".to_owned()];
                        let c = go(&c, base(&more, &one)).unwrap();
                        assert_eq!(read(&c, &paper, &spot, None, None).unwrap().text, one);
                    }
                    for x in empty.iter().filter(|x| x.shape.is_none()) {
                        let v = json!({ "do": "fill", "slide": slide, "phType": x.ph_type, "idx": x.idx, "text": ["Hi", "there"] });
                        assert!(run(&b, &paper, serde_json::from_value(v).unwrap()).unwrap().bytes.is_some());
                    }
                }
                for v in [
                    json!({ "do": "duplicate", "slide": 1 }),
                    json!({ "do": "moveSlide", "slide": 1, "to": 2 }),
                    json!({ "do": "deleteSlide", "slide": 2 }),
                    json!({ "do": "notes", "slide": 1, "text": "Say hello\nthen go on" }),
                    json!({ "do": "replace", "find": "e", "with": "EE", "case": false }),
                ] {
                    let r = run(&b, &paper, serde_json::from_value(v.clone()).unwrap());
                    if v["do"] == "deleteSlide" && d.slides.len() == 1 {
                        assert!(r.is_err());
                        continue;
                    }
                    let r = r.unwrap();
                    println!("  {v}: {:?} {:?}", r.count, r.note);
                    if v["do"] == "notes" {
                        let Places::Slides { notes, .. } = Paper::slides(&r.bytes.unwrap()).unwrap().places(0) else {
                            panic!()
                        };
                        assert_eq!(notes, "Say hello\nthen go on");
                    }
                }
            }
        }
    }
}
