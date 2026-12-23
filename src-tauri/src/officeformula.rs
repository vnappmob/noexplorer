//! Is this a formula Excel would take? amba checks quotes and parentheses only, and a file holding
//! `=1+*` makes Excel offer to repair it. So a formula that's typed, pasted from elsewhere or changed
//! by a replace is read here first (officecells.rs). It only follows the grammar: an unknown name or
//! function is fine (Excel shows #NAME?), and what isn't clearly wrong passes.

/// Functions with how many values they take (0: any number): Excel won't open another count either.
const COUNTS: &[(&str, usize, usize)] = &[
    ("ABS", 1, 1),
    ("AND", 1, 0),
    ("AVERAGE", 1, 0),
    ("AVERAGEIF", 2, 3),
    ("AVERAGEIFS", 3, 0),
    ("COLUMNS", 1, 1),
    ("CONCAT", 1, 0),
    ("CONCATENATE", 1, 0),
    ("COUNT", 1, 0),
    ("COUNTA", 1, 0),
    ("COUNTBLANK", 1, 1),
    ("COUNTIF", 2, 2),
    ("COUNTIFS", 2, 0),
    ("DATE", 3, 3),
    ("DATEDIF", 3, 3),
    ("DAY", 1, 1),
    ("DAYS", 2, 2),
    ("EDATE", 2, 2),
    ("EOMONTH", 2, 2),
    ("EXACT", 2, 2),
    ("FILTER", 2, 3),
    ("HLOOKUP", 3, 4),
    ("IF", 2, 3),
    ("IFERROR", 2, 2),
    ("IFNA", 2, 2),
    ("INDEX", 2, 4),
    ("INT", 1, 1),
    ("ISBLANK", 1, 1),
    ("ISERROR", 1, 1),
    ("ISNA", 1, 1),
    ("ISNUMBER", 1, 1),
    ("ISTEXT", 1, 1),
    ("LEFT", 1, 2),
    ("LEN", 1, 1),
    ("LOWER", 1, 1),
    ("MATCH", 2, 3),
    ("MAX", 1, 0),
    ("MID", 3, 3),
    ("MIN", 1, 0),
    ("MOD", 2, 2),
    ("MONTH", 1, 1),
    ("NOT", 1, 1),
    ("OR", 1, 0),
    ("POWER", 2, 2),
    ("PRODUCT", 1, 0),
    ("RIGHT", 1, 2),
    ("ROUND", 2, 2),
    ("ROUNDDOWN", 2, 2),
    ("ROUNDUP", 2, 2),
    ("ROWS", 1, 1),
    ("SQRT", 1, 1),
    ("SUBTOTAL", 2, 0),
    ("SUM", 1, 0),
    ("SUMIF", 2, 3),
    ("SUMIFS", 3, 0),
    ("SUMPRODUCT", 1, 0),
    ("TEXT", 2, 2),
    ("TRIM", 1, 1),
    ("UPPER", 1, 1),
    ("VALUE", 1, 1),
    ("VLOOKUP", 3, 4),
    ("XLOOKUP", 3, 6),
    ("YEAR", 1, 1),
];

/// Deeper than Excel's own 64 levels.
const DEEP: usize = 80;

/// What's wrong with `f` (with or without its `=`), as a sentence; None when nothing is.
pub fn problem(f: &str) -> Option<String> {
    let mut p = Read { s: f.strip_prefix('=').unwrap_or(f).chars().collect(), i: 0, deep: 0 };
    match p.expr(false) {
        Err(e) => Some(e),
        Ok(()) => p.peek().map(|c| p.stray(c)),
    }
}

struct Read {
    s: Vec<char>,
    i: usize,
    deep: usize,
}

type Seen<T = ()> = Result<T, String>;

impl Read {
    fn at(&self, i: usize) -> Option<char> {
        self.s.get(i).copied()
    }
    /// The next character that isn't a space.
    fn peek(&mut self) -> Option<char> {
        while self.at(self.i).is_some_and(char::is_whitespace) {
            self.i += 1;
        }
        self.at(self.i)
    }
    fn eat(&mut self, c: char) -> bool {
        let is = self.peek() == Some(c);
        self.i += usize::from(is);
        is
    }
    fn stray(&self, c: char) -> String {
        match c {
            ';' => "In a formula here, separate values with a comma, not a semicolon".into(),
            ')' => "This formula has a ) too many".into(),
            _ => format!("This formula can't be read at “{c}”"),
        }
    }

    /// Values joined by operators. `union`: a comma joins ranges, as inside plain parentheses.
    fn expr(&mut self, union: bool) -> Seen {
        self.deep += 1;
        if self.deep > DEEP {
            return Err("This formula is nested too deep".into());
        }
        loop {
            self.value()?;
            let Some(c) = self.peek() else { break };
            match c {
                '+' | '-' | '*' | '/' | '^' | '&' | '=' | ':' => self.i += 1,
                '<' => self.i += if matches!(self.at(self.i + 1), Some('=' | '>')) { 2 } else { 1 },
                '>' => self.i += if self.at(self.i + 1) == Some('=') { 2 } else { 1 },
                ',' if union => self.i += 1,
                // Two values with only a space between: where ranges cross.
                _ if self.at(self.i - 1).is_some_and(char::is_whitespace) && starts(c) => {}
                _ => break,
            }
        }
        self.deep -= 1;
        Ok(())
    }

    fn value(&mut self) -> Seen {
        while matches!(self.peek(), Some('+' | '-' | '@')) {
            self.i += 1;
        }
        let Some(c) = self.peek() else { return Err("This formula isn't finished".into()) };
        match c {
            '(' => {
                self.i += 1;
                self.expr(true)?;
                self.close()?;
            }
            '"' => self.quoted('"')?,
            '{' => self.array()?,
            '#' => self.error()?,
            '0'..='9' | '.' => self.number()?,
            _ if starts(c) => self.name()?,
            _ => return Err(self.stray(c)),
        }
        while matches!(self.peek(), Some('%' | '#')) {
            self.i += 1;
        }
        Ok(())
    }

    fn close(&mut self) -> Seen {
        if self.eat(')') {
            return Ok(());
        }
        Err(self.peek().map_or("A ) is missing in this formula".into(), |c| self.stray(c)))
    }

    /// `"a ""b"""` or `'It''s'`.
    fn quoted(&mut self, q: char) -> Seen {
        self.i += 1;
        while let Some(c) = self.at(self.i) {
            self.i += 1;
            if c == q {
                if self.at(self.i) != Some(q) {
                    return Ok(());
                }
                self.i += 1;
            }
        }
        Err(format!("A {q} is missing in this formula"))
    }

    fn number(&mut self) -> Seen {
        let from = self.i;
        let digits = |p: &mut Self| {
            while p.at(p.i).is_some_and(|c| c.is_ascii_digit()) {
                p.i += 1;
            }
        };
        digits(self);
        if self.at(self.i) == Some('.') {
            self.i += 1;
            digits(self);
        }
        if matches!(self.at(self.i), Some('e' | 'E')) {
            let sign = usize::from(matches!(self.at(self.i + 1), Some('+' | '-')));
            if self.at(self.i + 1 + sign).is_some_and(|c| c.is_ascii_digit()) {
                self.i += 1 + sign;
                digits(self);
            }
        }
        // 12abc, 1.2.3, and a lone dot.
        let stuck = self.at(self.i).filter(|c| c.is_alphanumeric() || matches!(c, '.' | '_'));
        let word: String = self.s[from..(self.i + usize::from(stuck.is_some()))].iter().collect();
        if stuck.is_some() || word == "." { Err(format!("“{word}” isn't a number")) } else { Ok(()) }
    }

    /// `#N/A`, `#DIV/0!`, `#NAME?`…
    fn error(&mut self) -> Seen {
        let from = self.i;
        self.i += 1;
        while let Some(c) = self.at(self.i).filter(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_')) {
            let _ = c;
            self.i += 1;
        }
        if matches!(self.at(self.i), Some('!' | '?')) {
            self.i += 1;
        }
        if self.i == from + 1 { Err(self.stray('#')) } else { Ok(()) }
    }

    /// A cell, a range's end, a name, `Sheet!A1`, `'My sheet'!A1`, `[1]Sheet!A1`, `Table[[#All],[Qty]]`,
    /// or a function and its values.
    fn name(&mut self) -> Seen {
        let from = self.i;
        while let Some(c) = self.at(self.i) {
            match c {
                '\'' if self.i == from => {
                    self.quoted('\'')?;
                    if self.at(self.i) != Some('!') {
                        return Err("A ! is missing after the sheet's name".into());
                    }
                }
                '[' => self.brackets()?,
                '!' => {
                    self.i += 1;
                    match self.at(self.i) {
                        Some('#') => return self.error(),
                        Some(c) if starts(c) && c != '\'' || c.is_ascii_digit() => {}
                        _ => return Err("A cell is missing after the sheet's name".into()),
                    }
                }
                _ if c.is_alphanumeric() || matches!(c, '_' | '.' | '$' | '\\' | '?') => self.i += 1,
                _ => break,
            }
        }
        if self.at(self.i) != Some('(') {
            return Ok(());
        }
        let name: String = self.s[from..self.i].iter().collect();
        while self.at(self.i) == Some('(') {
            let n = self.values()?;
            let plain = name.to_uppercase();
            let plain = plain.trim_start_matches("_XLFN.").trim_start_matches("_XLWS.");
            if let Some((f, min, max)) = COUNTS.iter().find(|(f, ..)| *f == plain) {
                if n < *min {
                    return Err(if n == 0 {
                        format!("{f} needs a value between its parentheses")
                    } else {
                        format!("{f} needs at least {min} values")
                    });
                }
                if *max > 0 && n > *max {
                    return Err(format!("{f} takes at most {max} value{}", if *max > 1 { "s" } else { "" }));
                }
            }
        }
        Ok(())
    }

    /// A function's values, each of which may be left out; how many there are.
    fn values(&mut self) -> Seen<usize> {
        self.i += 1;
        if self.eat(')') {
            return Ok(0);
        }
        let mut n = 1;
        loop {
            if !matches!(self.peek(), Some(',' | ')')) {
                self.expr(false)?;
            }
            if !self.eat(',') {
                return self.close().map(|()| n);
            }
            n += 1;
        }
    }

    fn brackets(&mut self) -> Seen {
        let mut open = 0;
        while let Some(c) = self.at(self.i) {
            self.i += 1;
            match c {
                // Escapes the next one: Table['[a']].
                '\'' => self.i += 1,
                '[' => open += 1,
                ']' => {
                    open -= 1;
                    if open == 0 {
                        return Ok(());
                    }
                }
                _ => {}
            }
        }
        Err("A ] is missing in this formula".into())
    }

    /// `{1,2;3,4}`: plain values only.
    fn array(&mut self) -> Seen {
        self.i += 1;
        loop {
            while matches!(self.peek(), Some('+' | '-')) {
                self.i += 1;
            }
            match self.peek() {
                Some('"') => self.quoted('"')?,
                Some('#') => self.error()?,
                Some('0'..='9' | '.') => self.number()?,
                Some(c) if c.is_alphabetic() => {
                    let from = self.i;
                    while self.at(self.i).is_some_and(char::is_alphabetic) {
                        self.i += 1;
                    }
                    let w: String = self.s[from..self.i].iter().collect();
                    if !w.eq_ignore_ascii_case("true") && !w.eq_ignore_ascii_case("false") {
                        return Err("Between { } a formula takes plain values only".into());
                    }
                }
                _ => return Err("Between { } a formula takes plain values only".into()),
            }
            if self.eat('}') {
                return Ok(());
            }
            if !self.eat(',') && !self.eat(';') {
                return Err("A } is missing in this formula".into());
            }
        }
    }
}

/// Can start a value (after a space, the second range of two that cross).
fn starts(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '\\' | '$' | '\'' | '[' | '(' | '"' | '{' | '#')
}

#[cfg(test)]
mod tests {
    use super::problem;

    #[test]
    fn takes_what_excel_takes() {
        for f in [
            "=1+2",
            "=-A1^-2%",
            "=+-+1",
            "=\"a \"\"b\"\"\"&'It''s here'!$A$1:B$2",
            "=SUM(A1:A3,B:B,3:4,Sheet2!C1:C9)",
            "=IF(A1>=2,,\"no\")",
            "=NOW()+TODAY()-ROW()",
            "=SUM((A1:A2,C1:C2))",
            "=SUM(A1:C3 B2:D4)",
            "=[1]Sheet1!A1+'[2]My sheet'!B2",
            "=SUBTOTAL(109,Table1[Amount])+Table1[[#This Row],[Unit price]]*2",
            "=Table1['[odd']]+Table1[@Qty]",
            "=SUM({1,2;-3,\"x\"})+SUM({TRUE,#N/A})",
            "=#REF!+Sheet1!#REF!+#DIV/0!",
            "=A1#",
            "=SUM(@A1:A9)",
            "=LAMBDA(x,x+1)(2)",
            "=LET(a,1.5E-3,b,.5,a*b)",
            "=INDEX(A:A,2):INDEX(A:A,5)",
            "=Doanh_thu*Thuế.VAT",
            "=_xlfn.XLOOKUP(A1,B:B,C:C)",
            "=A1<>B1",
            "=ROUND(\n  A1 ,\n 2 )",
            "=hello",
        ] {
            assert_eq!(problem(f), None, "{f}");
        }
    }

    #[test]
    fn refuses_what_breaks_a_file() {
        for f in [
            "=1+*",
            "=1+",
            "=",
            "=SUM(",
            "=SUM(A1",
            "=SUM(A1))",
            "=SUM()",
            "=ROUND(1)",
            "=ABS(1,2)",
            "=SUM(A1;A2)",
            "=\"open",
            "='Sheet",
            "='Sheet'A1",
            "=Sheet1!",
            "=12abc",
            "=1.2.3",
            "=A1,B1",
            "={A1}",
            "={1,2",
            "=Table1[Qty",
            "=<2",
            "=A1!!B2",
            "=()",
            "=1 ~ 2",
        ] {
            assert!(problem(f).is_some(), "{f}");
        }
        assert!(problem(&format!("={}1{}", "(".repeat(5000), ")".repeat(5000))).is_some());
        assert_eq!(problem("=SUM()").unwrap(), "SUM needs a value between its parentheses");
    }
}
