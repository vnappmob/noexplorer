//! Reading ahead for big videos (ADR-090): the file is fetched in pieces over several connections and
//! kept in memory some way past the point being played, so a slow moment on the network is bridged by
//! what's already here. stream.rs serves the player from it.
//!
//! A player opens and drops connections as it likes (the index at the end of the file, a seek), so the
//! pieces belong to the file ([`Film`]), not to a connection. One film is kept: opening another one, or
//! nobody reading for [`LINGER`], gives the memory back.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::future::BoxFuture;
use tokio::sync::Notify;
use tokio::task::AbortHandle;

/// One request's worth. The player gets nothing of a piece before all of it is here, so not bigger.
const PIECE: u64 = 1 << 20;
/// Pieces kept past the point being read (112 MB).
const WINDOW: u64 = 112;
/// Pieces kept behind it (48 MB). WebKit reads some way ahead, hangs up and comes back for what it let go.
const BEHIND: u64 = 48;
/// Requests at once. A new position starts with one and adds one per piece that arrives, so the piece
/// the player waits for doesn't share a slow line with five others.
const PARALLEL: usize = 6;
/// With no reader for this long, nothing more is fetched (the time between two requests of a player).
const GRACE: Duration = Duration::from_secs(2);
/// With no reader for this long, the memory is given back.
const LINGER: Duration = Duration::from_secs(20);
const TRIES: u32 = 3;
/// Arrivals remembered to tell the line's speed.
const REMEMBERED: usize = 24;

/// Reads `first..=last` of the file.
pub type Fetch = Arc<dyn Fn(u64, u64) -> BoxFuture<'static, Result<Vec<u8>, String>> + Send + Sync>;

enum Slot {
    Loading(AbortHandle),
    Ready(Arc<Vec<u8>>),
    Failed(String),
}

#[derive(Default)]
struct Inner {
    slots: BTreeMap<u64, Slot>,
    /// Open connections and the piece each one is at.
    readers: HashMap<u64, u64>,
    next_reader: u64,
    /// The piece asked for last.
    at: u64,
    /// Requests allowed at once now.
    par: usize,
    /// When the last reader left.
    left: Option<Instant>,
    /// Arrivals while the line was kept busy: when, bytes.
    arrivals: VecDeque<(Instant, u64)>,
    /// When the line got busy; `None` while there's nothing to fetch.
    busy: Option<Instant>,
    bps: Option<f64>,
    /// Every piece that has arrived, also those given back since.
    seen: HashSet<u64>,
}

pub struct Film {
    pub total: u64,
    fetch: Fetch,
    inner: Mutex<Inner>,
    wake: Notify,
}

/// How reading ahead is going, for the player's wait (pace.ts).
#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Flow {
    /// Bytes fetched without a gap from the moment being played on, whether they're still here or the
    /// player has them. What a web view says it has buffered can't be used: WebKit's is seconds late.
    pub ahead: u64,
    /// The most that's kept ahead of the player's reading.
    pub window: u64,
    /// Bytes a second from the server, once measured.
    pub bps: Option<f64>,
    /// Nothing more to wait for: the window is full, or the file's end is here.
    pub full: bool,
}

impl Film {
    pub fn new(total: u64, fetch: Fetch) -> Arc<Film> {
        Arc::new(Film { total, fetch, inner: Mutex::default(), wake: Notify::new() })
    }

    fn pieces(&self) -> u64 {
        self.total.div_ceil(PIECE)
    }

    /// Where reading goes on: the readers' places, without those that lie in the window of one before them.
    fn places(&self, g: &Inner) -> Vec<u64> {
        let mut at: Vec<u64> = match g.left {
            _ if !g.readers.is_empty() => g.readers.values().copied().collect(),
            Some(t) if t.elapsed() < GRACE => vec![g.at],
            _ => vec![],
        };
        at.sort_unstable();
        at.dedup_by(|p, before| *p < *before + WINDOW / 2);
        at
    }

    /// The pieces wanted now: the one asked for last and the next few, then a window after each place
    /// (they share its size), nearest first.
    fn wanted(&self, g: &Inner) -> Vec<u64> {
        let from = self.places(g);
        if from.is_empty() {
            return vec![];
        }
        let each = WINDOW / from.len() as u64;
        let first = g.at..g.at + PARALLEL as u64;
        let rest = (0..each).flat_map(|n| from.iter().map(move |p| p + n));
        first.chain(rest).filter(|p| *p < self.pieces()).collect()
    }

    /// Starts what's missing, drops what's too far away.
    fn pump(self: &Arc<Self>, g: &mut Inner) {
        let wanted = self.wanted(g);
        let places: Vec<u64> = self.places(g).into_iter().chain([g.at]).collect();
        // How far a piece is from being needed; behind a place counts for more, there's less kept of it.
        let far = |p: u64| {
            let of = |m: &u64| if p >= *m { p - m } else { (m - p) * WINDOW / BEHIND };
            places.iter().map(of).min().unwrap_or(0)
        };
        g.slots.retain(|p, s| match s {
            Slot::Loading(task) if far(*p) > WINDOW => {
                task.abort();
                false
            }
            Slot::Failed(_) => far(*p) <= WINDOW,
            _ => true,
        });
        // Over the room: the furthest go first.
        let over = g.slots.len().saturating_sub((WINDOW + BEHIND) as usize);
        if over > 0 {
            let keep: HashSet<u64> = wanted.iter().copied().collect();
            let mut out: Vec<u64> = g
                .slots
                .iter()
                .filter(|(p, s)| matches!(s, Slot::Ready(_)) && !keep.contains(p))
                .map(|s| *s.0)
                .collect();
            out.sort_by_key(|p| std::cmp::Reverse(far(*p)));
            for p in out.into_iter().take(over) {
                g.slots.remove(&p);
            }
        }
        let mut busy = g.slots.values().filter(|s| matches!(s, Slot::Loading(_))).count();
        for p in wanted {
            if busy >= g.par.max(1) {
                return;
            }
            if g.slots.contains_key(&p) {
                continue;
            }
            busy += 1;
            g.busy.get_or_insert_with(Instant::now);
            let film = self.clone();
            let task = tokio::spawn(async move { film.load(p).await });
            g.slots.insert(p, Slot::Loading(task.abort_handle()));
        }
        // Nothing left to start: the next arrivals say nothing about how fast the line is.
        g.arrivals.clear();
        g.busy = None;
    }

    async fn load(self: Arc<Self>, p: u64) {
        let (first, last) = (p * PIECE, ((p + 1) * PIECE).min(self.total) - 1);
        let mut res = Err(String::new());
        for n in 0..TRIES {
            if n > 0 {
                tokio::time::sleep(Duration::from_millis(300 << n)).await;
            }
            res = (self.fetch)(first, last).await.and_then(|b| {
                if b.len() as u64 == last - first + 1 { Ok(b) } else { Err("The file ended early".into()) }
            });
            if res.is_ok() {
                break;
            }
        }
        let mut g = self.inner.lock().unwrap();
        match res {
            Ok(b) => {
                g.par = (g.par + 1).min(PARALLEL);
                g.arrivals.push_back((Instant::now(), b.len() as u64));
                if g.arrivals.len() > REMEMBERED {
                    g.arrivals.pop_front();
                }
                // Three pieces at least, they arrive in bunches. The better of the last few and all that's
                // remembered: a line that just came back from a slow moment counts as what it is now.
                let n = g.arrivals.len();
                if n >= 3 {
                    let speed = |from: usize, since: Instant| {
                        let secs = g.arrivals[n - 1].0.duration_since(since).as_secs_f64();
                        g.arrivals.iter().skip(from).map(|a| a.1).sum::<u64>() as f64 / secs.max(0.001)
                    };
                    let all = match g.busy {
                        Some(t) if n < REMEMBERED => speed(0, t),
                        _ => speed(1, g.arrivals[0].0),
                    };
                    let few = PARALLEL + 2;
                    let now = if n > few { speed(n - few, g.arrivals[n - few - 1].0) } else { 0.0 };
                    g.bps = Some(all.max(now));
                }
                g.seen.insert(p);
                g.slots.insert(p, Slot::Ready(Arc::new(b)));
            }
            Err(e) => {
                g.par = 1;
                g.slots.insert(p, Slot::Failed(e));
            }
        }
        self.pump(&mut g);
        drop(g);
        self.wake.notify_waiters();
    }

    pub fn reader(self: &Arc<Self>, start: u64) -> Reader {
        let mut g = self.inner.lock().unwrap();
        let id = g.next_reader;
        g.next_reader += 1;
        g.readers.insert(id, start / PIECE);
        Reader { film: self.clone(), id }
    }

    /// `at`: the moment being played, as a share of the video (0 to 1).
    pub fn flow(&self, at: f64) -> Flow {
        let g = self.inner.lock().unwrap();
        let from = (at.clamp(0.0, 1.0) * self.total as f64) as u64 / PIECE;
        let n = (from..self.pieces()).take_while(|p| g.seen.contains(p)).count() as u64;
        let end = from + n >= self.pieces();
        let full = end || (g.busy.is_none() && !g.seen.is_empty());
        Flow { ahead: n * PIECE, window: WINDOW * PIECE, bps: g.bps, full }
    }

    /// Stops everything and forgets the pieces.
    fn close(&self) {
        let mut g = self.inner.lock().unwrap();
        for s in std::mem::take(&mut g.slots).into_values() {
            if let Slot::Loading(t) = s {
                t.abort();
            }
        }
    }

    fn unread_for(&self) -> Duration {
        let g = self.inner.lock().unwrap();
        if g.readers.is_empty() { g.left.map_or(Duration::ZERO, |t| t.elapsed()) } else { Duration::ZERO }
    }
}

/// One connection's place in the film.
pub struct Reader {
    film: Arc<Film>,
    id: u64,
}

impl Reader {
    /// The bytes from `pos` to the end of its piece, waiting until they're here.
    pub async fn read(&self, pos: u64) -> Result<Vec<u8>, String> {
        let (p, off) = (pos / PIECE, (pos % PIECE) as usize);
        loop {
            let woken = self.film.wake.notified();
            tokio::pin!(woken);
            woken.as_mut().enable(); // from here on no arrival is missed
            {
                let mut g = self.film.inner.lock().unwrap();
                if let Some(Slot::Failed(_)) = g.slots.get(&p) {
                    let Some(Slot::Failed(e)) = g.slots.remove(&p) else { unreachable!() };
                    return Err(e); // asked for again, it's tried again
                }
                if !g.slots.contains_key(&p) && !(g.at..g.at + 2).contains(&p) {
                    g.par = 1; // somewhere else: this piece first, alone
                    g.arrivals.clear();
                    g.busy = None;
                }
                g.at = p;
                g.readers.insert(self.id, p);
                self.film.pump(&mut g);
                if let Some(Slot::Ready(b)) = g.slots.get(&p) {
                    let b = b.clone();
                    drop(g);
                    return Ok(b[off.min(b.len())..].to_vec());
                }
            }
            woken.await;
        }
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        let mut g = self.film.inner.lock().unwrap();
        g.readers.remove(&self.id);
        if g.readers.is_empty() {
            g.left = Some(Instant::now());
        }
    }
}

/// The film being watched, by its path in the stream's URL.
static FILM: Mutex<Option<(String, Arc<Film>)>> = Mutex::new(None);

pub fn current(id: &str) -> Option<Arc<Film>> {
    FILM.lock().unwrap().as_ref().filter(|f| f.0 == id).map(|f| f.1.clone())
}

/// Makes `film` the one that's kept; the one before gives its memory back.
pub fn keep(id: &str, film: &Arc<Film>) {
    if let Some((_, old)) = FILM.lock().unwrap().replace((id.to_string(), film.clone())) {
        old.close();
    }
    let film = film.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let mut kept = FILM.lock().unwrap();
            if !kept.as_ref().is_some_and(|k| Arc::ptr_eq(&k.1, &film)) {
                return;
            }
            if film.unread_for() > LINGER {
                *kept = None;
                film.close();
                return;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn byte(i: u64) -> u8 {
        (i % 251) as u8
    }

    /// A server that takes `ms` per piece and counts requests at once (the most, and all).
    fn film(total: u64, ms: u64) -> (Arc<Film>, Arc<AtomicUsize>, Arc<AtomicUsize>) {
        let (now, most, all) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)), Arc::default());
        let (m, a): (_, Arc<AtomicUsize>) = (most.clone(), all);
        let count = a.clone();
        let fetch: Fetch = Arc::new(move |first, last| {
            let (now, m, a) = (now.clone(), m.clone(), a.clone());
            Box::pin(async move {
                a.fetch_add(1, Ordering::SeqCst);
                m.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(ms)).await;
                now.fetch_sub(1, Ordering::SeqCst);
                Ok((first..=last).map(byte).collect())
            })
        });
        (Film::new(total, fetch), most, count)
    }

    #[tokio::test]
    async fn bytes_come_back_in_order_over_several_requests() {
        let total = 20 * PIECE + 12345;
        let (f, most, _) = film(total, 5);
        let r = f.reader(777);
        let mut pos = 777;
        while pos < total {
            let b = r.read(pos).await.unwrap();
            assert!(!b.is_empty() && b.iter().enumerate().all(|(i, x)| *x == byte(pos + i as u64)));
            pos += b.len() as u64;
        }
        assert_eq!(pos, total);
        assert!((2..=PARALLEL).contains(&most.load(Ordering::SeqCst)));
        assert_eq!(f.flow(0.0).ahead, 21 * PIECE);
        assert!(f.flow(0.5).full);
    }

    #[tokio::test]
    async fn stops_at_the_window_and_after_the_reader_left() {
        let (f, _, all) = film(1000 * PIECE, 0);
        let r = f.reader(0);
        r.read(0).await.unwrap();
        while !f.flow(0.0).full {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(all.load(Ordering::SeqCst) as u64, WINDOW);
        // A seek far away: the old pieces make room.
        r.read(600 * PIECE).await.unwrap();
        while !f.flow(0.0).full {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(f.inner.lock().unwrap().slots.len() as u64 <= WINDOW + BEHIND + PARALLEL as u64);
        drop(r);
        assert!(f.inner.lock().unwrap().left.is_some());
        f.close();
        assert!(f.inner.lock().unwrap().slots.is_empty());
    }

    #[tokio::test]
    async fn a_failing_piece_is_an_error_and_can_be_asked_for_again() {
        let n = Arc::new(AtomicUsize::new(0));
        let c = n.clone();
        let f = Film::new(
            10,
            Arc::new(move |a, b| {
                let bad = c.fetch_add(1, Ordering::SeqCst) < TRIES as usize;
                Box::pin(async move { if bad { Err("no".into()) } else { Ok((a..=b).map(byte).collect()) } })
            }),
        );
        let r = f.reader(0);
        assert_eq!(r.read(0).await.unwrap_err(), "no");
        assert_eq!(r.read(3).await.unwrap(), (3..10).map(byte).collect::<Vec<_>>());
    }
}
