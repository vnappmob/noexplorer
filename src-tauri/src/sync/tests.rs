use super::*;
use std::sync::atomic::AtomicUsize;

/// Small files at once in `execute` (0 = the app's own choice), for `sync_bench`.
pub(super) static SMALL_N: AtomicUsize = AtomicUsize::new(0);

fn s(size: u64, tag: &str) -> (Stamp, i64) {
    (Stamp { size, tag: tag.into() }, tag.parse().unwrap_or(0))
}

fn seen(items: &[(&str, (Stamp, i64))]) -> Seen {
    items.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

#[test]
fn one_way_never_changes_the_source() {
    let acts = |d, keep| {
        one_way(
            vec![
                ("d".into(), Act::Download),
                ("u".into(), Act::Upload),
                ("c".into(), Act::Conflict { local_newer: false }),
                ("dl".into(), Act::DeleteLocal),
                ("dr".into(), Act::DeleteRemote),
            ],
            d,
            keep,
        )
        .into_iter()
        .map(|(_, a)| a)
        .collect::<Vec<_>>()
    };
    use Act::*;
    assert_eq!(acts(Direction::Up, false), vec![Ignore, Upload, Upload, Upload, DeleteRemote]);
    assert_eq!(acts(Direction::Down, false), vec![Download, Ignore, Download, DeleteLocal, Download]);
    assert_eq!(acts(Direction::Both, false)[2], Conflict { local_newer: false });
    // Keep on the server: an up pair never deletes there; other directions ignore the setting.
    assert_eq!(acts(Direction::Up, true), vec![Ignore, Upload, Upload, Upload, Ignore]);
    assert_eq!(acts(Direction::Down, true)[4], Download);
    assert_eq!(acts(Direction::Both, true)[4], DeleteRemote);
}

#[test]
fn skip_rules_match_names_and_paths() {
    let p =
        Pair { skip: vec!["*.TMP".into(), "node_modules".into(), "build/*".into(), " ".into()], ..Default::default() };
    let r = skip_rules(&p);
    assert!(skipped(&r, "a/x.tmp"));
    assert!(skipped(&r, "web/node_modules/react/index.js"));
    assert!(skipped(&r, "build/out.bin"));
    assert!(!skipped(&r, "src/build/out.bin"));
    assert!(!skipped(&r, "notes.txt"));
    assert!(!skipped(&[], "x.tmp"));
    assert!(ignored(&[], "a/.noexplorer-versions/x"));
    assert!(ignored(&[], "docs/~$report.docx"));
    let pend =
        |n: usize| (0..n).map(|i| Pending { rel: i.to_string(), side: "local".into(), size: 0 }).collect::<Vec<_>>();
    assert!(!mass_delete(&pend(20), 20, 0));
    assert!(mass_delete(&pend(21), 30, 0));
    assert!(!mass_delete(&pend(21), 100, 0));
}

#[test]
fn plans_follow_the_three_way_rules() {
    let b = |l: (Stamp, i64), r: (Stamp, i64)| Base { l: l.0, r: r.0 };
    let base: BTreeMap<String, Base> = [
        ("same", b(s(1, "10"), s(1, "a"))),
        ("local-edit", b(s(1, "10"), s(1, "a"))),
        ("remote-edit", b(s(1, "10"), s(1, "a"))),
        ("both-edit", b(s(1, "10"), s(1, "a"))),
        ("gone-local", b(s(1, "10"), s(1, "a"))),
        ("gone-remote", b(s(1, "10"), s(1, "a"))),
        ("gone-remote-but-edited", b(s(1, "10"), s(1, "a"))),
        ("gone-both", b(s(1, "10"), s(1, "a"))),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect();
    let local = seen(&[
        ("same", s(1, "10")),
        ("local-edit", s(2, "20")),
        ("remote-edit", s(1, "10")),
        ("both-edit", s(2, "30")),
        ("gone-remote", s(1, "10")),
        ("gone-remote-but-edited", s(3, "40")),
        ("new-local", s(5, "50")),
        ("new-both-same", s(7, "60")),
        ("new-both-differ", s(7, "60")),
    ]);
    let remote = seen(&[
        ("same", s(1, "a")),
        ("local-edit", s(1, "a")),
        ("remote-edit", s(2, "b")),
        ("both-edit", s(3, "c")),
        ("gone-local", s(1, "a")),
        ("new-remote", s(5, "d")),
        ("new-both-same", s(7, "e")),
        ("new-both-differ", s(8, "99")),
    ]);
    let got: BTreeMap<String, Act> = plan(&local, &remote, &base).into_iter().collect();
    assert_eq!(got["same"], Act::Keep);
    assert_eq!(got["local-edit"], Act::Upload);
    assert_eq!(got["remote-edit"], Act::Download);
    assert_eq!(got["both-edit"], Act::Conflict { local_newer: true });
    assert_eq!(got["gone-local"], Act::DeleteRemote);
    assert_eq!(got["gone-remote"], Act::DeleteLocal);
    assert_eq!(got["gone-remote-but-edited"], Act::Upload);
    assert_eq!(got["gone-both"], Act::Forget);
    assert_eq!(got["new-local"], Act::Upload);
    assert_eq!(got["new-remote"], Act::Download);
    assert_eq!(got["new-both-same"], Act::Keep);
    assert_eq!(got["new-both-differ"], Act::Conflict { local_newer: false });
}

#[test]
fn moves_pair_a_gone_file_with_its_twin() {
    let b = |l: (Stamp, i64), r: (Stamp, i64)| Base { l: l.0, r: r.0 };
    let base: BTreeMap<String, Base> = [
        ("old", b(s(5, "10"), s(5, "a"))),
        ("srv-old", b(s(6, "20"), s(6, "b"))),
        ("twin1", b(s(7, "30"), s(7, "c"))),
        ("twin2", b(s(7, "30"), s(7, "c"))),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect();
    let local =
        seen(&[("dir/new", s(5, "10")), ("srv-old", s(6, "20")), ("t-new1", s(7, "30")), ("t-new2", s(7, "30"))]);
    let remote = seen(&[("old", s(5, "a")), ("srv-new", s(6, "b")), ("twin1", s(7, "c")), ("twin2", s(7, "c"))]);
    let mut acts = plan(&local, &remote, &base);
    let moves = find_moves(&mut acts, &local, &remote, &base);
    let act = |k: &str| acts.iter().find(|(r, _)| r == k).unwrap().1;
    assert_eq!(moves.get("dir/new").map(String::as_str), Some("old"));
    assert_eq!((act("dir/new"), act("old")), (Act::MoveRemote, Act::Forget));
    assert_eq!(moves.get("srv-new").map(String::as_str), Some("srv-old"));
    assert_eq!((act("srv-new"), act("srv-old")), (Act::MoveLocal, Act::Forget));
    // Two files that look the same and both renamed: no guessing, an upload and a delete each.
    assert_eq!((act("t-new1"), act("twin1")), (Act::Upload, Act::DeleteRemote));

    // Same size and time, but each keeps its name in a moved folder: matched by name.
    let base: BTreeMap<String, Base> = [("d/a", b(s(5, "10"), s(5, "a"))), ("d/b", b(s(5, "10"), s(5, "a")))]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
    let local = seen(&[("e/a", s(5, "10")), ("e/b", s(5, "10"))]);
    let remote = seen(&[("d/a", s(5, "a")), ("d/b", s(5, "a"))]);
    let mut acts = plan(&local, &remote, &base);
    let moves = find_moves(&mut acts, &local, &remote, &base);
    assert_eq!((moves["e/a"].as_str(), moves["e/b"].as_str()), ("d/a", "d/b"));
}

#[test]
fn a_renamed_folder_is_one_move() {
    let mv = |pairs: &[(&str, &str)]| -> (HashMap<String, String>, Vec<(String, Act)>) {
        let m: HashMap<String, String> = pairs.iter().map(|(t, f)| (t.to_string(), f.to_string())).collect();
        let acts = m.keys().map(|k| (k.clone(), Act::MoveRemote)).collect();
        (m, acts)
    };
    // "docs" renamed to "papers" (one file deep down): one move of the folder.
    let (m, acts) = mv(&[("papers/a.txt", "docs/a.txt"), ("papers/x/b.txt", "docs/x/b.txt")]);
    let remote = seen(&[("docs/a.txt", s(1, "a")), ("docs/x/b.txt", s(1, "b")), ("other.txt", s(1, "c"))]);
    let g = folder_moves(&m, &acts, &remote);
    assert_eq!(g.len(), 1);
    assert_eq!((g[0].0.as_str(), g[0].1.as_str(), g[0].2.len()), ("docs/", "papers/", 2));
    // Something else still in the old server folder: file by file.
    let remote2 = seen(&[("docs/a.txt", s(1, "a")), ("docs/x/b.txt", s(1, "b")), ("docs/stay.txt", s(1, "d"))]);
    assert!(folder_moves(&m, &acts, &remote2).is_empty());
    // Renamed files and moves to the top folder stay file moves.
    let (m, acts) = mv(&[("b.txt", "a.txt"), ("top.txt", "dir/top.txt")]);
    assert!(folder_moves(&m, &acts, &seen(&[("a.txt", s(1, "a")), ("dir/top.txt", s(1, "b"))])).is_empty());
}

#[test]
fn modes_choose_where_things_live() {
    let mut p = Pair::default();
    // Choices inside a folder go when the folder itself chooses: the folder decides for all of it.
    set_mode(&mut p, "Projects/2026/raw", Mode::Local).unwrap();
    set_mode(&mut p, "Projects", Mode::Server).unwrap();
    assert!(!p.modes.contains_key("Projects/2026/raw"));
    assert!(set_mode(&mut p, "Projects/2026", Mode::Sync).is_err(), "the folder above decides");
    assert!(set_mode(&mut p, "Projects/2026", Mode::Local).is_err());
    set_mode(&mut p, "Projects/2026", Mode::Server).unwrap(); // what it is already: nothing written
    set_mode(&mut p, "secret.txt", Mode::Local).unwrap();
    set_mode(&mut p, "Other", Mode::Sync).unwrap(); // already synced: nothing written
    assert_eq!(p.modes.len(), 2);
    assert_eq!(mode_of(&p, "Projects/old/a.psd"), Mode::Server);
    assert_eq!(mode_of(&p, "Projects/2026/a.psd"), Mode::Server);
    assert_eq!(mode_of(&p, "Projects2/a"), Mode::Sync, "a prefix of a name isn't its folder");
    assert_eq!(mode_of(&p, "secret.txt"), Mode::Local);
    // An entry left below a folder by an older version doesn't count.
    p.modes.insert("Projects/keep".into(), Mode::Sync);
    assert_eq!(mode_of(&p, "Projects/keep/a"), Mode::Server);
    p.modes.remove("Projects/keep");

    let local = seen(&[
        ("Projects/a", s(1, "10")),
        ("Projects/edited", s(2, "10")),
        ("Projects/old-here", s(1, "10")),
        ("secret.txt", s(1, "10")),
        ("busy.txt", s(1, "10000")),
    ]);
    let remote = seen(&[
        ("Projects/a", s(1, "a")),
        ("Projects/edited", s(1, "a")),
        ("Projects/cloud", s(9, "a")),
        ("secret.txt", s(1, "a")),
    ]);
    let acts = vec![
        ("Projects/a".to_string(), Act::Keep),
        ("Projects/edited".into(), Act::Upload),
        ("Projects/cloud".into(), Act::Download),
        ("Projects/old-here".into(), Act::Upload),
        ("secret.txt".into(), Act::Keep),
        ("busy.txt".into(), Act::Upload),
    ];
    let got: BTreeMap<String, Act> = apply_modes(acts.clone(), &p, &local, &remote).into_iter().collect();
    assert_eq!(got["Projects/a"], Act::FreeLocal);
    assert_eq!(got["Projects/edited"], Act::Upload, "edited here: up first, freed next run");
    assert_eq!(got["Projects/cloud"], Act::Forget, "only on the server: not downloaded");
    assert_eq!(got["Projects/old-here"], Act::Upload);
    assert_eq!(got["secret.txt"], Act::ShelveRemote);
    let (held, again) = hold_back(acts.clone(), &local, 10_500, &HashMap::new(), &HashSet::new());
    let held: BTreeMap<String, Act> = held.into_iter().collect();
    assert_eq!(held["busy.txt"], Act::Wait, "written 0.5 s ago");
    assert_eq!(again, vec![("busy.txt".to_string(), 11_500)]);
    let (later, _) = hold_back(acts.clone(), &local, 99_999, &HashMap::new(), &HashSet::new());
    assert_eq!(later.iter().find(|(r, _)| r == "busy.txt").unwrap().1, Act::Upload);
    // A download-only pair never changes the server; an upload-only one never this computer.
    p.direction = Direction::Down;
    let down: BTreeMap<String, Act> = apply_modes(acts.clone(), &p, &local, &remote).into_iter().collect();
    assert_eq!(down["secret.txt"], Act::Forget);
    p.direction = Direction::Up;
    let up: BTreeMap<String, Act> = apply_modes(acts, &p, &local, &remote).into_iter().collect();
    assert_eq!(up["Projects/a"], Act::Keep);
}

#[test]
fn vault_keeps_versions_compressed_and_restores_them() {
    let work = std::env::temp_dir().join(format!("nx-vault-{}", uuid::Uuid::new_v4().simple()));
    let _ = DIR.set(work.join("config"));
    let root = work.join("local");
    std::fs::create_dir_all(root.join("a")).unwrap();
    let text = "line of text\n".repeat(2000);
    std::fs::write(root.join("a/notes.txt"), &text).unwrap();
    std::fs::write(root.join("a/photo.jpg"), b"\xff\xd8 not really a jpeg").unwrap();
    let id = format!("vault-{}", uuid::Uuid::new_v4().simple());

    let v = stash_local(&id, &root, "a/notes.txt", "replaced").unwrap();
    assert!(!root.join("a/notes.txt").exists(), "moved into the vault");
    assert!(v.file.starts_with("notes (") && v.file.ends_with(").txt.gz"), "{}", v.file);
    let stored = std::fs::metadata(vault_dir(&id).join(&v.file)).unwrap().len();
    assert!(stored < text.len() as u64 / 10, "compressed: {stored} bytes");
    assert_eq!(v.size, text.len() as u64);

    let j = stash_local(&id, &root, "a/photo.jpg", "deleted").unwrap();
    assert!(j.file.ends_with(").jpg"), "stored as it is: {}", j.file);

    let back = work.join("back.txt");
    unstash(&id, &v, &back).unwrap();
    assert_eq!(std::fs::read_to_string(&back).unwrap(), text);
    assert!(unstash(&id, &v, &back).is_err(), "never overwrites");
    std::fs::remove_dir_all(&work).unwrap();
}

#[test]
fn quiet_runs_fold_into_one_log_entry() {
    let mut st = PairState::default();
    let quiet = |at| RunLog { at, ok: true, text: "Up to date".into(), ..Default::default() };
    st.log(quiet(1));
    st.log(quiet(2));
    st.log(quiet(3));
    assert_eq!((st.runs.len(), st.runs[0].quiet, st.runs[0].quiet_at), (1, 2, 3));
    st.log(RunLog {
        at: 4,
        ok: true,
        items: vec![RunItem { rel: "a".into(), what: "uploaded".into(), ..Default::default() }],
        ..Default::default()
    });
    st.log(quiet(5));
    assert_eq!(st.runs.len(), 3);
    for i in 0..100 {
        st.log(RunLog { at: 10 + i, text: "failed".into(), ..Default::default() });
    }
    assert_eq!(st.runs.len(), LOG_RUNS);
    assert_eq!(st.runs.last().unwrap().at, 109);
}

#[test]
fn local_changes_scope_only_what_changed() {
    let root = std::env::temp_dir().join(format!("nx-scope-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(root.join("a")).unwrap();
    std::fs::write(root.join("a/synced.txt"), "same").unwrap();
    // A copied file keeps its old modification time (Finder does that).
    std::fs::write(root.join("a/copied.jpg"), "new").unwrap();
    let stamp = |rel: &str| local_stamp(&std::fs::metadata(root.join(rel)).unwrap()).0;
    let mut base = BTreeMap::new();
    let none = || s(0, "0").0;
    base.insert("a/synced.txt".to_string(), Base { l: stamp("a/synced.txt"), r: none() });
    base.insert("old/gone.txt".to_string(), Base { l: none(), r: none() });
    let paths = |xs: &[&str]| xs.iter().map(|x| root.join(x)).collect::<HashSet<PathBuf>>();
    let rules = Vec::new();
    let scope = |xs: &[&str]| scope_in(&root, &rules, &base, &paths(xs));

    // The new file counts; an unchanged one (our own download, a chmod) and junk don't.
    let got = scope(&["a/copied.jpg", "a/synced.txt", "a/.DS_Store"]).unwrap();
    assert_eq!(got, HashSet::from(["a/copied.jpg".to_string()]));
    // A folder the last run knew brings its files' own events; a gone file is a change.
    assert_eq!(scope(&["a", "a/gone.txt"]).unwrap(), HashSet::from(["a/gone.txt".to_string()]));
    // A new folder, a gone folder or the pair's own folder: only a full run can tell.
    std::fs::create_dir_all(root.join("b")).unwrap();
    assert!(scope(&["b"]).is_none());
    assert!(scope(&["old"]).is_none());
    assert!(scope(&[""]).is_none());
    // An edited file counts again.
    std::fs::write(root.join("a/synced.txt"), "changed!").unwrap();
    assert_eq!(scope(&["a/synced.txt"]).unwrap().len(), 1);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn names_compare_in_one_unicode_form() {
    let (nfd, composed) = ("h\u{0131}\u{0300}nh a\u{0309}nh".replace('\u{0131}', "i"), "hình ảnh");
    assert_ne!(nfd, composed);
    assert_eq!(nfc(&nfd), composed);
    // A server name in the other form: compared as NFC, reached by its own name.
    let p = Pair { id: "nfc-test".into(), prefix: "top/".into(), ..Default::default() };
    let e = Entry {
        key: format!("top/{nfd}/a.txt"),
        name: "a.txt".into(),
        size: 3,
        modified: None,
        dir: false,
        hash: None,
    };
    let mut seen = Seen::new();
    assert_eq!(add_remote(&mut seen, &p, &[], &e).as_deref(), Some(format!("{composed}/a.txt").as_str()));
    assert_eq!(rkey(&p, &format!("{composed}/a.txt")), format!("top/{nfd}/a.txt"));
    assert_eq!(rkey(&p, "plain.txt"), "top/plain.txt");
    // Choose-what-syncs settings made with either form apply.
    let mut q = Pair::default();
    q.modes.insert(nfd.clone(), Mode::Server);
    assert_eq!(mode_of(&q, &format!("{composed}/x.jpg")), Mode::Server);
}

#[test]
fn next_due_picks_the_earliest() {
    use chrono::TimeZone;
    let now = chrono::Local.with_ymd_and_hms(2026, 12, 2, 7, 30, 0).unwrap();
    let mut p = Pair { every_min: 0, at: vec!["08:00".into(), "06:00".into()], ..Default::default() };
    assert_eq!(next_due(&p, now).unwrap(), chrono::Local.with_ymd_and_hms(2026, 12, 2, 8, 0, 0).unwrap());
    p.every_min = 15;
    assert_eq!(next_due(&p, now).unwrap(), chrono::Local.with_ymd_and_hms(2026, 12, 2, 7, 45, 0).unwrap());
    p.at = vec!["07:00".into()];
    p.every_min = 0;
    assert_eq!(next_due(&p, now).unwrap(), chrono::Local.with_ymd_and_hms(2026, 12, 3, 7, 0, 0).unwrap());
    assert_eq!(next_due(&Pair::default(), now), None);
}

/// End to end against a WebDAV server (`rclone serve webdav <empty dir> --addr 127.0.0.1:8092`):
/// `NOEXPLORER_TEST_DAV_URL=http://127.0.0.1:8092 NOEXPLORER_TEST_DAV_USER=… NOEXPLORER_TEST_DAV_PASS=…
/// cargo test sync_roundtrip -- --ignored --nocapture`.
#[test]
#[ignore]
fn sync_roundtrip() {
    // Polling this one long async fn takes a big stack frame in debug builds (no slot reuse
    // across its steps): run it on a thread with room. The app's own futures are small.
    std::thread::Builder::new()
        .stack_size(32 << 20)
        .spawn(|| tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on(roundtrip()))
        .unwrap()
        .join()
        .unwrap();
}

async fn roundtrip() {
    use crate::config::{Profile, ProviderKind};
    let env = |k: &str| std::env::var(k).unwrap();
    let work = std::env::temp_dir().join(format!("nx-sync-{}", uuid::Uuid::new_v4().simple()));
    let _ = DIR.set(work.join("config"));
    let profile = Profile {
        id: "dav".into(),
        // NOEXPLORER_TEST_DAV_KIND=nextcloud: folder ETags skip unchanged folders.
        kind: match std::env::var("NOEXPLORER_TEST_DAV_KIND").as_deref() {
            Ok("nextcloud") => ProviderKind::Nextcloud,
            _ => ProviderKind::Webdav,
        },
        endpoint: env("NOEXPLORER_TEST_DAV_URL"),
        access_key: env("NOEXPLORER_TEST_DAV_USER"),
        secret_key: env("NOEXPLORER_TEST_DAV_PASS"),
        ..Default::default()
    };
    let remote = Arc::new(Remote::new(&profile));
    let prefix = format!("sync-{}/", uuid::Uuid::new_v4().simple());
    let root = work.join("local");
    std::fs::create_dir_all(root.join("sub")).unwrap();
    let mut pair = Pair {
        id: format!("t-{}", uuid::Uuid::new_v4().simple()),
        name: "t".into(),
        local: root.to_string_lossy().into(),
        account: "dav".into(),
        bucket: "Files".into(),
        prefix: prefix.clone(),
        enabled: true,
        ..Default::default()
    };
    let put_remote = |rel: &str, body: &[u8]| {
        let f = work.join(format!("up-{}", uuid::Uuid::new_v4().simple()));
        std::fs::write(&f, body).unwrap();
        let (remote, key, n) = (remote.clone(), format!("{prefix}{rel}"), body.len() as u64);
        let job = Job::untracked("t", "t".into(), "", "", "");
        async move { remote.upload_file("Files", &key, &f, n, &job).await.unwrap() }
    };
    let read_key = |key: String| {
        let f = work.join(format!("down-{}", uuid::Uuid::new_v4().simple()));
        let remote = remote.clone();
        let job = Job::untracked("t", "t".into(), "", "", "");
        async move {
            remote.download_file("Files", &key, &f, &job).await.ok()?;
            std::fs::read(&f).ok()
        }
    };
    let read_remote = |rel: &str| read_key(format!("{prefix}{rel}"));
    let run = |pair: Pair, scope: Option<HashSet<String>>| {
        let remote = remote.clone();
        async move {
            // Files written a moment ago count as "being written": let them settle first. Each step
            // here is an edit of its own, not an app autosaving.
            tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;
            UPLOADED.lock().unwrap().take();
            let start: StartJob =
                Box::new(|_| (Arc::new(Job::untracked("sync", "t".into(), "", "", "")), Box::new(|| ())));
            let r = execute(&remote, &pair, start, scope.as_ref()).await;
            println!("run: {r:?}");
            r.unwrap()
        }
    };
    let versions = |pair: &Pair| load_state(&pair.id).versions;
    let tick = || tokio::time::sleep(Duration::from_millis(1100)); // server times have 1 s steps

    // 1. First sync: new files on each side go across.
    std::fs::write(root.join("a.txt"), b"local a").unwrap();
    std::fs::write(root.join("sub/b.txt"), b"local b").unwrap();
    put_remote("r.txt", b"remote r").await;
    run(pair.clone(), None).await;
    assert_eq!(read_remote("a.txt").await.unwrap(), b"local a");
    assert_eq!(read_remote("sub/b.txt").await.unwrap(), b"local b");
    assert_eq!(std::fs::read(root.join("r.txt")).unwrap(), b"remote r");
    assert!(run(pair.clone(), None).await.starts_with("Up to date"));

    // 2. One edit on each side: each goes the other way; the replaced copy here goes into the vault.
    tick().await;
    std::fs::write(root.join("a.txt"), b"local a v2").unwrap();
    put_remote("r.txt", b"remote r v2!").await;
    run(pair.clone(), None).await;
    assert_eq!(read_remote("a.txt").await.unwrap(), b"local a v2");
    assert_eq!(std::fs::read(root.join("r.txt")).unwrap(), b"remote r v2!");
    let v = versions(&pair);
    assert_eq!((v.len(), v[0].rel.as_str(), v[0].why.as_str(), v[0].place.as_str()), (1, "r.txt", "replaced", "here"));

    // 3. Both edited, here last: this copy wins everywhere, the server's is put aside there.
    tick().await;
    put_remote("a.txt", b"server's a").await;
    tick().await;
    std::fs::write(root.join("a.txt"), b"newest a, here").unwrap();
    assert!(run(pair.clone(), None).await.contains("edited on both sides"));
    assert_eq!(std::fs::read(root.join("a.txt")).unwrap(), b"newest a, here");
    assert_eq!(read_remote("a.txt").await.unwrap(), b"newest a, here");
    let shelved = versions(&pair).into_iter().find(|v| v.place == "server").unwrap();
    assert_eq!((shelved.rel.as_str(), shelved.why.as_str()), ("a.txt", "conflict"));
    assert_eq!(read_key(shelved.file.clone()).await.unwrap(), b"server's a");
    assert!(std::fs::read_dir(&root).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().contains("conflict")));
    assert!(run(pair.clone(), None).await.starts_with("Up to date"), "the versions folder isn't synced");

    // 3b. Both edited, the server last: the server's wins, this copy goes into the vault.
    tick().await;
    std::fs::write(root.join("a.txt"), b"older edit here").unwrap();
    tick().await;
    put_remote("a.txt", b"latest from the server").await;
    run(pair.clone(), None).await;
    assert_eq!(std::fs::read(root.join("a.txt")).unwrap(), b"latest from the server");
    assert!(versions(&pair).iter().any(|v| v.rel == "a.txt" && v.why == "conflict" && v.place == "here"));

    // 3c. "Edited" on both sides to the same content: no conflict, no new version.
    tick().await;
    std::fs::write(root.join("r.txt"), b"same on both").unwrap();
    put_remote("r.txt", b"same on both").await;
    let before = versions(&pair).len();
    run(pair.clone(), None).await;
    assert_eq!(versions(&pair).len(), before);
    assert!(run(pair.clone(), None).await.starts_with("Up to date"));

    // 4. Deleted here: deleted on the server too, its copy put aside there.
    std::fs::remove_file(root.join("sub/b.txt")).unwrap();
    assert!(run(pair.clone(), None).await.contains("1 deleted"));
    assert!(read_remote("sub/b.txt").await.is_none());
    let b = versions(&pair).into_iter().find(|v| v.rel == "sub/b.txt").unwrap();
    assert_eq!(read_key(b.file.clone()).await.unwrap(), b"local b");

    // 5. Deleted on the server: the copy here goes into the vault; restoring brings it back everywhere.
    remote.delete("Files", vec![format!("{prefix}r.txt")], None).await.unwrap();
    assert!(run(pair.clone(), None).await.contains("1 deleted"));
    assert!(!root.join("r.txt").exists());
    let r = versions(&pair).into_iter().find(|v| v.rel == "r.txt" && v.why == "deleted").unwrap();
    restore(&remote, &pair, &r.id).await.unwrap();
    assert_eq!(std::fs::read(root.join("r.txt")).unwrap(), b"same on both");
    run(pair.clone(), None).await;
    assert_eq!(read_remote("r.txt").await.unwrap(), b"same on both");
    // A server version restores too.
    restore(&remote, &pair, &b.id).await.unwrap();
    assert_eq!(std::fs::read(root.join("sub/b.txt")).unwrap(), b"local b");
    run(pair.clone(), None).await;
    assert_eq!(read_remote("sub/b.txt").await.unwrap(), b"local b");

    // 6. A change here runs only that file.
    tick().await;
    std::fs::write(root.join("a.txt"), b"quick edit").unwrap();
    let scope: HashSet<String> = ["a.txt".to_string()].into();
    assert_eq!(run(pair.clone(), Some(scope)).await, "↑ 1");
    assert_eq!(read_remote("a.txt").await.unwrap(), b"quick edit");
    // A new folder here isn't on the server yet: the scoped run falls back to the full one.
    std::fs::create_dir_all(root.join("new")).unwrap();
    std::fs::write(root.join("new/n.txt"), b"n").unwrap();
    let scope: HashSet<String> = ["new/n.txt".to_string()].into();
    let start: StartJob = Box::new(|_| (Arc::new(Job::untracked("sync", "t".into(), "", "", "")), Box::new(|| ())));
    tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;
    assert_eq!(execute(&remote, &pair, start, Some(&scope)).await.unwrap_err(), FULL);

    // 7. "sub" only on the server: the copy here goes; it is listed as ☁.
    set_mode(&mut pair, "sub", Mode::Server).unwrap();
    assert!(run(pair.clone(), None).await.contains("1 now only on the server"));
    assert!(!root.join("sub/b.txt").exists());
    assert!(read_remote("sub/b.txt").await.is_some(), "still on the server");
    assert!(load_state(&pair.id).cloud.contains_key("sub/b.txt"));
    assert!(run(pair.clone(), None).await.starts_with("Up to date"), "not downloaded again");
    // Synced again: it comes back.
    set_mode(&mut pair, "sub", Mode::Sync).unwrap();
    run(pair.clone(), None).await;
    assert_eq!(std::fs::read(root.join("sub/b.txt")).unwrap(), b"local b");
    assert!(load_state(&pair.id).cloud.is_empty());

    // 8. "a.txt" only on this computer: the server copy is put aside, this one stays.
    set_mode(&mut pair, "a.txt", Mode::Local).unwrap();
    run(pair.clone(), None).await;
    assert!(read_remote("a.txt").await.is_none());
    assert_eq!(std::fs::read(root.join("a.txt")).unwrap(), b"quick edit");
    assert!(versions(&pair).iter().any(|v| v.rel == "a.txt" && v.why == "only here"));
    tick().await;
    std::fs::write(root.join("a.txt"), b"private edit").unwrap();
    assert!(run(pair.clone(), None).await.starts_with("Up to date"), "never uploaded");

    // 9. Renamed and moved here: moved on the server, nothing uploaded again or put aside.
    let before = versions(&pair).len();
    std::fs::create_dir_all(root.join("moved/deep")).unwrap();
    std::fs::rename(root.join("sub/b.txt"), root.join("moved/deep/b2.txt")).unwrap();
    assert_eq!(run(pair.clone(), None).await, "1 moved or renamed");
    assert!(read_remote("sub/b.txt").await.is_none());
    assert_eq!(read_remote("moved/deep/b2.txt").await.unwrap(), b"local b");
    assert_eq!(versions(&pair).len(), before);
    assert!(run(pair.clone(), None).await.starts_with("Up to date"));
    // Renamed on the server: renamed here the same way.
    let (from, to) = (format!("{prefix}r.txt"), format!("{prefix}r-renamed.txt"));
    remote.transfer_within("Files", &from, &to, false, None).await.unwrap();
    assert_eq!(run(pair.clone(), None).await, "1 moved or renamed");
    assert!(!root.join("r.txt").exists());
    assert_eq!(std::fs::read(root.join("r-renamed.txt")).unwrap(), b"same on both");
    assert_eq!(versions(&pair).len(), before);
    assert!(run(pair.clone(), None).await.starts_with("Up to date"));

    // 10. Many small files go up together; then a change deep down is found again.
    for i in 0..40 {
        std::fs::write(root.join(format!("moved/s{i}.txt")), format!("small {i}")).unwrap();
    }
    assert_eq!(run(pair.clone(), None).await, "↑ 40");
    assert!(run(pair.clone(), None).await.starts_with("Up to date"));
    tick().await;
    put_remote("moved/deep/b2.txt", b"changed deep on the server").await;
    assert_eq!(run(pair.clone(), None).await, "↓ 1");
    assert_eq!(std::fs::read(root.join("moved/deep/b2.txt")).unwrap(), b"changed deep on the server");

    // 11. The whole folder renamed here: one move on the server; nothing left behind.
    std::fs::rename(root.join("moved"), root.join("renamed")).unwrap();
    assert_eq!(run(pair.clone(), None).await, "41 moved or renamed");
    assert!(read_remote("moved/s1.txt").await.is_none());
    assert_eq!(read_remote("renamed/deep/b2.txt").await.unwrap(), b"changed deep on the server");
    assert!(run(pair.clone(), None).await.starts_with("Up to date"));

    // 11b. A name with Vietnamese marks written decomposed (as macOS does): synced once, then in step.
    let nfd = "h\u{0069}\u{0300}nh a\u{0309}nh"; // "hình ảnh"
    std::fs::create_dir_all(root.join(nfd)).unwrap();
    std::fs::write(root.join(nfd).join("a\u{0309}.txt"), b"marks").unwrap();
    assert_eq!(run(pair.clone(), None).await, "↑ 1");
    assert_eq!(read_remote("hình ảnh/ả.txt").await.unwrap(), b"marks");
    assert!(run(pair.clone(), None).await.starts_with("Up to date"), "not uploaded again, not downloaded twice");

    // 12. The log says what each run did, file by file; quiet runs fold into one entry.
    let runs = load_state(&pair.id).runs;
    let moved = runs.iter().rev().find(|r| r.text == "41 moved or renamed").unwrap();
    assert_eq!(moved.items.len(), 41);
    assert!(moved.items.iter().all(|i| i.what == "moved" && i.detail.starts_with("moved/")));
    assert!(runs.last().unwrap().quiet == 0 && runs.last().unwrap().items.is_empty());
    let job = Job::untracked("sync", "t".into(), "", "", "");

    // 13. Verify: everything in sync; a change here not synced yet is reported, nothing is changed.
    let c = verify(&remote, &pair, &job).await.unwrap();
    println!("check: {} in sync ({} by hash), {:?}", c.in_sync, c.by_hash, c.problems);
    assert!(c.problems.is_empty());
    assert_eq!(c.in_sync, load_state(&pair.id).base.len());
    assert_eq!(c.only_here, 1, "a.txt is kept only here");
    tick().await;
    std::fs::write(root.join("renamed/s1.txt"), b"edited, not synced").unwrap();
    tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;
    let c = verify(&remote, &pair, &job).await.unwrap();
    assert_eq!(c.problems.len(), 1);
    assert_eq!((c.problems[0].rel.as_str(), c.problems[0].kind.as_str()), ("renamed/s1.txt", "pending"));
    assert_eq!(read_remote("renamed/s1.txt").await.unwrap(), b"small 1", "a check changes nothing");

    // 14. A file that can't be read fails, is remembered with its error, and clears once it syncs.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let f = root.join("renamed/s1.txt");
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o000)).unwrap();
        tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;
        UPLOADED.lock().unwrap().take();
        let start: StartJob = Box::new(|_| (Arc::new(Job::untracked("sync", "t".into(), "", "", "")), Box::new(|| ())));
        let r = execute(&remote, &pair, start, None).await;
        assert_eq!(r.unwrap_err(), "1 file failed");
        let st = load_state(&pair.id);
        let i = &st.issues["renamed/s1.txt"];
        assert_eq!((i.what.as_str(), i.tries), ("upload", 1));
        assert!(st.runs.last().unwrap().items.iter().any(|x| x.what == "failed" && x.rel == "renamed/s1.txt"));
        let c = verify(&remote, &pair, &job).await.unwrap();
        assert_eq!(c.problems[0].kind, "failed");
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(run(pair.clone(), None).await, "↑ 1");
        assert!(load_state(&pair.id).issues.is_empty());
        assert!(verify(&remote, &pair, &job).await.unwrap().problems.is_empty());
    }

    let all: Vec<String> = remote.list_files("Files", &prefix).await.unwrap().into_iter().map(|e| e.key).collect();
    remote.delete("Files", all, None).await.unwrap();
    std::fs::remove_dir_all(&work).unwrap();
}

/// Timings against a real server (Nextcloud: `NOEXPLORER_TEST_DAV_KIND=nextcloud`), printed:
/// `cargo test --lib sync_bench -- --ignored --nocapture` with the `sync_roundtrip` variables.
#[tokio::test]
#[ignore]
async fn sync_bench() {
    use crate::config::{Profile, ProviderKind};
    use std::time::Instant;
    let env = |k: &str| std::env::var(k).unwrap();
    let work = std::env::temp_dir().join(format!("nx-bench-{}", uuid::Uuid::new_v4().simple()));
    let _ = DIR.set(work.join("config"));
    let profile = Profile {
        id: "dav".into(),
        kind: match std::env::var("NOEXPLORER_TEST_DAV_KIND").as_deref() {
            Ok("nextcloud") => ProviderKind::Nextcloud,
            _ => ProviderKind::Webdav,
        },
        endpoint: env("NOEXPLORER_TEST_DAV_URL"),
        access_key: env("NOEXPLORER_TEST_DAV_USER"),
        secret_key: env("NOEXPLORER_TEST_DAV_PASS"),
        ..Default::default()
    };
    let remote = Arc::new(Remote::new(&profile));
    let (folders, per) = (20, 50); // 1,000 files of 1–4 KB
    let pair_for = |tag: &str| {
        let root = work.join(tag);
        for f in 0..folders {
            std::fs::create_dir_all(root.join(format!("f{f:02}"))).unwrap();
            for i in 0..per {
                std::fs::write(root.join(format!("f{f:02}/file{i:03}.txt")), vec![b'x'; 1024 + (i * 61) % 3072])
                    .unwrap();
            }
        }
        Pair {
            id: format!("b-{}", uuid::Uuid::new_v4().simple()),
            name: tag.into(),
            local: root.to_string_lossy().into(),
            account: "dav".into(),
            bucket: "Files".into(),
            prefix: format!("bench-{}/", uuid::Uuid::new_v4().simple()),
            enabled: true,
            ..Default::default()
        }
    };
    let run = |pair: Pair| {
        let remote = remote.clone();
        async move {
            let start: StartJob =
                Box::new(|_| (Arc::new(Job::untracked("sync", "t".into(), "", "", "")), Box::new(|| ())));
            let t = Instant::now();
            let r = execute(&remote, &pair, start, None).await.unwrap();
            (t.elapsed().as_secs_f64(), r)
        }
    };
    tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;

    // First upload of 1,000 small files: the provider's count at once vs the small-file count.
    let a = pair_for("a");
    let b = pair_for("b");
    tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;
    SMALL_N.store(crate::transfer::FILE_CONCURRENCY, Ordering::Relaxed);
    let (t6, r) = run(a.clone()).await;
    println!("upload 1000 files, {} at once: {t6:.1} s ({r})", crate::transfer::FILE_CONCURRENCY);
    SMALL_N.store(0, Ordering::Relaxed);
    let (t12, r) = run(b.clone()).await;
    println!("upload 1000 files, {SMALL_CONCURRENCY} at once: {t12:.1} s ({r})");

    // Nothing changed: the saved listing + folder tags vs listing everything.
    let t = Instant::now();
    let n = remote.list_files("Files", &a.prefix).await.unwrap().len();
    println!("full server listing ({n} entries): {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
    for _ in 0..2 {
        let (t, r) = run(a.clone()).await;
        println!("run, nothing changed: {:.0} ms ({r})", t * 1000.0);
    }
    // One file changed on the server, deep down.
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let f = work.join("one.txt");
    std::fs::write(&f, b"changed on the server").unwrap();
    let job = Job::untracked("t", "t".into(), "", "", "");
    remote.upload_file("Files", &format!("{}f07/file010.txt", a.prefix), &f, 21, &job).await.unwrap();
    let (t, r) = run(a.clone()).await;
    println!("run, one file changed on the server: {:.0} ms ({r})", t * 1000.0);

    // A folder of 50 renamed here: moved on the server vs uploaded again.
    let root = PathBuf::from(&a.local);
    std::fs::rename(root.join("f03"), root.join("f03-renamed")).unwrap();
    tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;
    let (t, r) = run(a.clone()).await;
    println!("run, folder of {per} renamed here: {t:.1} s ({r})");

    for p in [&a, &b] {
        let all: Vec<String> =
            remote.list_files("Files", &p.prefix).await.unwrap().into_iter().map(|e| e.key).collect();
        remote.delete("Files", all, None).await.unwrap();
        let _ = remote.delete("Files", vec![p.prefix.clone()], None).await;
    }
    std::fs::remove_dir_all(&work).unwrap();
}

#[test]
fn autosaving_files_go_up_after_a_pause_or_a_limit() {
    let file = |m: i64| seen(&[("Book.xlsx", (Stamp { size: 1, tag: m.to_string() }, m))]);
    let up = vec![("Book.xlsx".to_string(), Act::Upload)];
    let none = HashSet::new();
    let uploaded = HashMap::from([("Book.xlsx".to_string(), 100_000)]);
    let go = |m: i64, now: i64, u: &HashMap<String, i64>| hold_back(up.clone(), &file(m), now, u, &none);

    // Saved once, long after its last upload: up right away.
    assert_eq!(go(500_000, 505_000, &uploaded).0[0].1, Act::Upload);
    // Never uploaded this session: up right away.
    assert_eq!(go(110_000, 115_000, &HashMap::new()).0[0].1, Act::Upload);
    // Saved 10 s after its upload: waits for 30 s of quiet.
    let (acts, again) = go(110_000, 115_000, &uploaded);
    assert_eq!(acts[0].1, Act::Wait);
    assert_eq!(again[0].1, 140_000);
    assert_eq!(go(110_000, 140_000, &uploaded).0[0].1, Act::Upload, "quiet for 30 s");
    // Still saving every few seconds: at most 5 minutes after the last upload.
    let (acts, again) = go(390_000, 392_000, &uploaded);
    assert_eq!(acts[0].1, Act::Wait);
    assert_eq!(again[0].1, 400_000);
    assert_eq!(go(398_000, 400_000, &uploaded).0[0].1, Act::Upload, "5 minutes since the last upload");
}

#[test]
fn files_open_in_an_app_are_not_replaced() {
    assert!(locks("~$Book.xlsx", "Book.xlsx"));
    assert!(locks("~$cument.docx", "Document.docx"), "Word shortens long names");
    assert!(locks("~$ocument.docx", "Document.docx"));
    assert!(locks(".~lock.Book.ods#", "Book.ods"));
    assert!(!locks("~$Book.xlsx", "TheBook.xlsx"), "more than two characters cut: another file");
    assert!(!locks("~$Book.xlsx", "Book.xlsm"));

    let dir = std::env::temp_dir().join(format!("nx-open-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("Sub")).unwrap();
    for f in ["Sub/Book.xlsx", "Sub/~$Book.xlsx", "Sub/Other.xlsx", "Report.docx"] {
        std::fs::write(dir.join(f), b"x").unwrap();
    }
    let rels: Vec<String> = ["Sub/Book.xlsx", "Sub/Other.xlsx", "Report.docx"].map(String::from).to_vec();
    let open = open_files(&dir, &rels);
    assert_eq!(open, HashSet::from(["Sub/Book.xlsx".to_string()]));

    let local = seen(&[("Sub/Book.xlsx", s(1, "1")), ("Sub/Other.xlsx", s(1, "1"))]);
    let acts = vec![("Sub/Book.xlsx".to_string(), Act::Download), ("Sub/Other.xlsx".to_string(), Act::Download)];
    assert_eq!(touch_here(&acts, &local).count(), 2);
    let (acts, again) = hold_back(acts, &local, 99_999, &HashMap::new(), &open);
    assert_eq!(acts[0].1, Act::Open, "Excel has it open: the server's copy waits");
    assert_eq!(acts[1].1, Act::Download);
    assert_eq!(again, vec![("Sub/Book.xlsx".to_string(), 99_999 + 20_000)]);
    // Saving an open file still goes up.
    let (acts, _) = hold_back(vec![("Sub/Book.xlsx".to_string(), Act::Upload)], &local, 99_999, &HashMap::new(), &open);
    assert_eq!(acts[0].1, Act::Upload);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn apps_temporary_files_are_skipped() {
    for n in [
        "~WRL0001.tmp",
        "~DF1A2B3C.TMP",
        "5B3A1C00",
        "Book.xlsx.sb-2c1f0a7e-AbC123",
        ".notes.txt.swp",
        ".goutputstream-XYZ123",
        "movie.mp4.crdownload",
    ] {
        assert!(skip_name(n), "{n}");
    }
    for n in ["20261203", "CAFEBABE", "deadbeef", "notes.tmp", "notes.txt~", "my.sb-file", "Book.xlsx", "swp"] {
        assert!(!skip_name(n), "{n}");
    }
}

#[test]
fn tray_lines_say_what_a_pair_needs() {
    let v = |enabled, running, issues, last: Option<Last>| PairView {
        pair: Pair { name: "Docs".into(), enabled, ..Default::default() },
        last,
        pending: vec![],
        running,
        versions: 0,
        cloud: 0,
        files: 0,
        issues,
        checked: None,
        check_problems: 0,
        changed: None,
    };
    assert_eq!(tray_text(&v(true, true, 0, None)), ("sync-run", "Docs — syncing…".into()));
    assert_eq!(tray_text(&v(false, false, 0, None)), ("sync-paused", "Docs — paused".into()));
    assert_eq!(tray_text(&v(true, false, 1, None)), ("sync-warn", "Docs — 1 file couldn't sync".into()));
    assert_eq!(tray_text(&v(true, false, 0, None)), ("sync-new", "Docs — not synced yet".into()));
    let failed = Last { at: 0, text: "x".into(), ok: false };
    assert_eq!(tray_text(&v(true, false, 0, Some(failed))), ("sync-fail", "Docs — last sync failed".into()));
    let ok = Last { at: 1_700_000_000_000, text: "x".into(), ok: true };
    assert!(tray_text(&v(true, false, 0, Some(ok))).1.starts_with("Docs — synced "));
}

#[test]
fn compare_step_counts_each_side_and_rolls_folders_up() {
    let f = |size: u64, m: i64| (Stamp { size, tag: m.to_string() }, m);
    let local: Seen = [
        ("a/only-here.txt".to_string(), f(10, 1)),
        ("a/same.txt".to_string(), f(5, 1)),
        ("a/b/newer-here.txt".to_string(), f(7, 9)),
        ("top.txt".to_string(), f(1, 1)),
    ]
    .into();
    let remote: Seen = [
        ("a/same.txt".to_string(), f(5, 2)),
        ("a/b/newer-here.txt".to_string(), f(8, 3)),
        ("c/only-server.txt".to_string(), f(20, 1)),
    ]
    .into();
    let p = Pair { modes: [("c".to_string(), Mode::Server)].into(), ..Default::default() };
    let s = Scan { key: String::new(), local, remote, base: BTreeMap::new() };
    let top = tree_rows(&p, &s, "");
    let names: Vec<(&str, bool)> = top.iter().map(|r| (r.name.as_str(), r.dir)).collect();
    assert_eq!(names, [("a", true), ("c", true), ("top.txt", false)]);
    let a = &top[0].diff;
    assert_eq!((a.here, a.server, a.differ, a.same, a.here_newer, a.here_bytes), (1, 0, 1, 1, 1, 10));
    assert_eq!((top[1].diff.server, top[1].diff.server_bytes, top[1].mode, top[1].set), (1, 20, Mode::Server, true));
    let inside = tree_rows(&p, &s, "a/b");
    assert_eq!(inside.len(), 1);
    assert_eq!((inside[0].rel.as_str(), inside[0].diff.differ), ("a/b/newer-here.txt", 1));
    // With a saved base, a side that changed since the last sync makes a same-size file different.
    let b = Base { l: f(5, 0).0, r: f(5, 2).0 };
    assert_eq!(Diff::of(Some(&f(5, 1)), Some(&f(5, 2)), Some(&b)).differ, 1);
    assert_eq!(Diff::of(Some(&f(5, 0)), Some(&f(5, 2)), Some(&b)).same, 1);
}
