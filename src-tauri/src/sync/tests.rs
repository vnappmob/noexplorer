use super::*;

fn s(size: u64, tag: &str) -> (Stamp, i64) {
    (Stamp { size, tag: tag.into() }, tag.parse().unwrap_or(0))
}

fn seen(items: &[(&str, (Stamp, i64))]) -> Seen {
    items.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

#[test]
fn one_way_never_changes_the_source() {
    let acts = |d| {
        one_way(
            vec![
                ("d".into(), Act::Download),
                ("u".into(), Act::Upload),
                ("c".into(), Act::Conflict { local_newer: false }),
                ("dl".into(), Act::DeleteLocal),
                ("dr".into(), Act::DeleteRemote),
            ],
            d,
        )
        .into_iter()
        .map(|(_, a)| a)
        .collect::<Vec<_>>()
    };
    use Act::*;
    assert_eq!(acts(Direction::Up), vec![Ignore, Upload, Upload, Upload, DeleteRemote]);
    assert_eq!(acts(Direction::Down), vec![Download, Ignore, Download, DeleteLocal, Download]);
    assert_eq!(acts(Direction::Both)[2], Conflict { local_newer: false });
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
fn modes_choose_where_things_live() {
    let mut p = Pair::default();
    set_mode(&mut p, "Projects", Mode::Server);
    set_mode(&mut p, "Projects/2026", Mode::Sync);
    set_mode(&mut p, "secret.txt", Mode::Local);
    set_mode(&mut p, "Other", Mode::Sync); // already synced: nothing written
    assert_eq!(p.modes.len(), 3);
    assert_eq!(mode_of(&p, "Projects/old/a.psd"), Mode::Server);
    assert_eq!(mode_of(&p, "Projects/2026/a.psd"), Mode::Sync);
    assert_eq!(mode_of(&p, "Projects2/a"), Mode::Sync, "a prefix of a name isn't its folder");
    assert_eq!(mode_of(&p, "secret.txt"), Mode::Local);
    set_mode(&mut p, "Projects/2026", Mode::Server); // same as the parent: the entry goes
    assert!(!p.modes.contains_key("Projects/2026"));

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
    let got: BTreeMap<String, Act> = apply_modes(acts.clone(), &p, &local, &remote, 10_500).into_iter().collect();
    assert_eq!(got["Projects/a"], Act::FreeLocal);
    assert_eq!(got["Projects/edited"], Act::Upload, "edited here: up first, freed next run");
    assert_eq!(got["Projects/cloud"], Act::Forget, "only on the server: not downloaded");
    assert_eq!(got["Projects/old-here"], Act::Upload);
    assert_eq!(got["secret.txt"], Act::ShelveRemote);
    assert_eq!(got["busy.txt"], Act::Wait, "written 0.5 s ago");
    let later: BTreeMap<String, Act> = apply_modes(acts.clone(), &p, &local, &remote, 99_999).into_iter().collect();
    assert_eq!(later["busy.txt"], Act::Upload);
    // A download-only pair never changes the server; an upload-only one never this computer.
    p.direction = Direction::Down;
    let down: BTreeMap<String, Act> = apply_modes(acts.clone(), &p, &local, &remote, 99_999).into_iter().collect();
    assert_eq!(down["secret.txt"], Act::Forget);
    p.direction = Direction::Up;
    let up: BTreeMap<String, Act> = apply_modes(acts, &p, &local, &remote, 99_999).into_iter().collect();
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
#[tokio::test]
#[ignore]
async fn sync_roundtrip() {
    use crate::config::{Profile, ProviderKind};
    let env = |k: &str| std::env::var(k).unwrap();
    let work = std::env::temp_dir().join(format!("nx-sync-{}", uuid::Uuid::new_v4().simple()));
    let _ = DIR.set(work.join("config"));
    let profile = Profile {
        id: "dav".into(),
        kind: ProviderKind::Webdav,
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
            // Files written a moment ago count as "being written": let them settle first.
            tokio::time::sleep(Duration::from_millis(BUSY_MS as u64 + 100)).await;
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
    set_mode(&mut pair, "sub", Mode::Server);
    assert!(run(pair.clone(), None).await.contains("1 now only on the server"));
    assert!(!root.join("sub/b.txt").exists());
    assert!(read_remote("sub/b.txt").await.is_some(), "still on the server");
    assert!(load_state(&pair.id).cloud.contains_key("sub/b.txt"));
    assert!(run(pair.clone(), None).await.starts_with("Up to date"), "not downloaded again");
    // Synced again: it comes back.
    set_mode(&mut pair, "sub", Mode::Sync);
    run(pair.clone(), None).await;
    assert_eq!(std::fs::read(root.join("sub/b.txt")).unwrap(), b"local b");
    assert!(load_state(&pair.id).cloud.is_empty());

    // 8. "a.txt" only on this computer: the server copy is put aside, this one stays.
    set_mode(&mut pair, "a.txt", Mode::Local);
    run(pair.clone(), None).await;
    assert!(read_remote("a.txt").await.is_none());
    assert_eq!(std::fs::read(root.join("a.txt")).unwrap(), b"quick edit");
    assert!(versions(&pair).iter().any(|v| v.rel == "a.txt" && v.why == "only here"));
    tick().await;
    std::fs::write(root.join("a.txt"), b"private edit").unwrap();
    assert!(run(pair.clone(), None).await.starts_with("Up to date"), "never uploaded");

    let all: Vec<String> = remote.list_files("Files", &prefix).await.unwrap().into_iter().map(|e| e.key).collect();
    remote.delete("Files", all, None).await.unwrap();
    std::fs::remove_dir_all(&work).unwrap();
}
