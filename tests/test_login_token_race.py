from __future__ import annotations

import threading

from debripod.storage import database, login_tokens


def test_concurrent_consume_spends_a_token_exactly_once(monkeypatch, tmp_path):
    monkeypatch.setenv("DEBRIPOD_DATABASE", str(tmp_path / "token-race.sqlite3"))
    database.initialize_database()
    raw = login_tokens.issue("u-race")
    results: list[str | None] = []
    lock = threading.Lock()
    barrier = threading.Barrier(8)

    def worker():
        barrier.wait()
        value = login_tokens.consume(raw)
        with lock:
            results.append(value)

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert results.count("u-race") == 1
    assert results.count(None) == 7
