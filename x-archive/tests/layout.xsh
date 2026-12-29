use layout

test move_only_daily_directories_once { |ctx|
  let root = test.temp_dir(ctx)?
  let dir = root / "downloads"
  assert layout.migrate(dir, "a_1")? == 0
  assert !dir.exists()?
  let names = ["bookmarks-2026-01-01", "likes-2026-02-03", "social-2026-04-05"]
  for name in names {
    (dir / name).mkdir()
    (dir / name / "inside").write(name)
  }
  (dir / "likes-2026-02-03.extra").mkdir()
  (dir / "social-2026-04-06").write("file")
  fs.symlink(dir / "likes-2026-02-03.extra", dir / "bookmarks-2026-04-05")
  assert layout.migrate(dir, "a_1")? == 3
  for name in names {
    assert !(dir / name).exists()?
    assert (dir / "a_1" / name / "inside").read_text()? == name
  }
  assert (dir / "likes-2026-02-03.extra").is_dir()?
  assert (dir / "social-2026-04-06").read_text()? == "file"
  assert (dir / "bookmarks-2026-04-05").is_symlink()?
  assert layout.migrate(dir, "a_1")? == 0
}

test check_all_destinations_before_moving { |ctx|
  let dir = test.temp_dir(ctx)?
  let first = dir / "bookmarks-2026-01-01"
  let last = dir / "social-2026-01-02"
  first.mkdir()
  last.mkdir()
  let account = dir / "alice"
  account.mkdir()
  let conflict = account / last.name()
  fs.symlink(dir / "missing", conflict)
  assert layout.migrate(dir, "alice") is Err(_)
  assert first.is_dir()? and last.is_dir()?
  assert conflict.is_symlink()?
  assert !(account / first.name()).exists()?
}

test account_and_output_must_stay_in_the_archive { |ctx|
  let root = test.temp_dir(ctx)?
  let dir = root / "downloads"
  let source = dir / "likes-1970-01-01"
  source.mkdir()
  let outside = root / "outside"
  outside.mkdir()
  fs.symlink(outside, dir / "bob")
  for handle in ["../outside", "bob", ".", ""] {
    assert layout.migrate(dir, handle) is Err(_)
    assert layout.folder(dir, handle, layout.Likes, 0) is Err(_)
  }
  assert source.is_dir()?
  assert !(outside / source.name()).exists()?
  (dir / "alice").mkdir()
  fs.symlink(outside, dir / "alice" / source.name())
  assert layout.folder(dir, "alice", layout.Likes, 0) is Err(_)
}

test date_rolls_over_at_utc_midnight { |ctx|
  let dir = test.temp_dir(ctx)?
  assert layout.folder(dir, "Alice_2", layout.Social, 0)? == "Alice_2/social-1970-01-01"
  assert !(dir / "Alice_2").exists()?
  let before = layout.folder(dir, "Alice_2", layout.Bookmarks, 86399999)?
  let after = layout.folder(dir, "Alice_2", layout.Likes, 86400000)?
  assert before == "Alice_2/bookmarks-1970-01-01"
  assert after == "Alice_2/likes-1970-01-02"
  assert (dir / before).is_dir()? and (dir / after).is_dir()?
  assert layout.folder(dir, "Alice_2", layout.Likes, 86400000)? == after
}
