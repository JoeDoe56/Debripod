from __future__ import annotations

from debripod.Services import push_notifications as pn


def test_vapid_public_row_written_only_on_first_key_creation(monkeypatch):
    writes = []

    class FakeConn:
        def execute(self, sql, params=()):
            writes.append(params)

    class FakeDb:
        def __enter__(self):
            return FakeConn()

        def __exit__(self, *exc):
            return False

    import debripod.storage.database as database_module

    monkeypatch.setattr(database_module, "database", lambda: FakeDb())
    store = {}
    monkeypatch.setattr("debripod.secrets.get_secret", lambda scope, key: store.get((scope, key), ""))
    monkeypatch.setattr("debripod.secrets.set_secret", lambda scope, key, value, **kw: store.__setitem__((scope, key), value))

    pn.vapid_keys()
    assert len(writes) == 1
    pn.vapid_keys()
    assert len(writes) == 1
