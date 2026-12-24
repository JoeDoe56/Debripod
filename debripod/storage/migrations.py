from __future__ import annotations

import sqlite3
import time
from typing import Callable

from .backups import create_backup

# The complete schema of version 19, the first one released. Never edit it:
# later changes go into a new step in MIGRATIONS.
BASELINE_VERSION = 19
_BASELINE_SCHEMA: tuple[str, ...] = (
    """CREATE TABLE app_settings (
      user_id TEXT NOT NULL DEFAULT '', key TEXT NOT NULL, value_json TEXT NOT NULL,
      updated_at REAL NOT NULL, PRIMARY KEY(user_id, key)
    )""",
    """CREATE TABLE art_palette_cache(cache_key TEXT PRIMARY KEY,root_id TEXT NOT NULL DEFAULT '',rel TEXT NOT NULL DEFAULT '',source_kind TEXT NOT NULL DEFAULT '',source_identity TEXT NOT NULL DEFAULT '',size INTEGER NOT NULL DEFAULT 0,mtime_ns INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,saved_at REAL NOT NULL,palette_json TEXT NOT NULL)""",
    """CREATE TABLE auth_sessions(
      token_hash BLOB PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      csrf_token TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      created_unix INTEGER NOT NULL,
      last_seen_unix INTEGER NOT NULL,
      expires_unix INTEGER NOT NULL
    )""",
    """CREATE TABLE database_backup_events(
      backup_path TEXT PRIMARY KEY,
      automatic INTEGER NOT NULL,
      reason TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      created_at REAL NOT NULL
    )""",
    """CREATE TABLE folder_entries(root_id TEXT NOT NULL,rel TEXT NOT NULL DEFAULT '',root_version INTEGER NOT NULL DEFAULT 0,dir_mtime_ns INTEGER NOT NULL DEFAULT 0,saved_at REAL NOT NULL,entries_json TEXT NOT NULL, entries_blob BLOB, entries_codec TEXT NOT NULL DEFAULT 'raw', entries_uncompressed_bytes INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(root_id,rel))""",
    """CREATE TABLE lastfm_loved_tracks (
      user_id TEXT NOT NULL DEFAULT '', track_key TEXT NOT NULL, loved INTEGER NOT NULL DEFAULT 1,
      metadata_json TEXT NOT NULL DEFAULT '{}', updated_at REAL NOT NULL, PRIMARY KEY(user_id, track_key)
    )""",
    """CREATE TABLE legacy_imports (
      source_path TEXT PRIMARY KEY, source_kind TEXT NOT NULL, imported_at REAL NOT NULL,
      row_counts_json TEXT NOT NULL DEFAULT '{}', backup_path TEXT NOT NULL DEFAULT ''
    )""",
    """CREATE TABLE library_facets(root_id TEXT NOT NULL,facet TEXT NOT NULL,root_version INTEGER NOT NULL DEFAULT 0,saved_at REAL NOT NULL,data_json TEXT NOT NULL, data_blob BLOB, data_codec TEXT NOT NULL DEFAULT 'raw', data_uncompressed_bytes INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(root_id,facet))""",
    """CREATE TABLE library_items(root_id TEXT NOT NULL,rel TEXT NOT NULL,abs_path TEXT NOT NULL,kind TEXT NOT NULL DEFAULT '',ext TEXT NOT NULL DEFAULT '',size INTEGER NOT NULL DEFAULT 0,mtime_ns INTEGER NOT NULL DEFAULT 0,deleted INTEGER NOT NULL DEFAULT 0,changed_at_version INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(root_id,rel))""",
    """CREATE TABLE library_roots(root_id TEXT PRIMARY KEY,root_abs TEXT NOT NULL,mode TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 0,last_scan_started_at REAL,last_scan_finished_at REAL)""",
    """CREATE TABLE login_tokens(
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at REAL NOT NULL,
      expires_at REAL NOT NULL
    )""",
    """CREATE TABLE media_files(media_id TEXT PRIMARY KEY,root_id TEXT NOT NULL DEFAULT '',root_abs TEXT NOT NULL DEFAULT '',rel_path TEXT NOT NULL DEFAULT '',abs_path TEXT NOT NULL,media_type TEXT NOT NULL DEFAULT '',size INTEGER NOT NULL DEFAULT 0,mtime_ns INTEGER NOT NULL DEFAULT 0,duration REAL,title TEXT NOT NULL DEFAULT '',artist TEXT NOT NULL DEFAULT '',album_artist TEXT NOT NULL DEFAULT '',album TEXT NOT NULL DEFAULT '',genre TEXT NOT NULL DEFAULT '',track TEXT NOT NULL DEFAULT '',tech TEXT NOT NULL DEFAULT '',folder TEXT NOT NULL DEFAULT '',indexed_at REAL NOT NULL,metadata_json TEXT NOT NULL DEFAULT '{}',UNIQUE(root_id,rel_path))""",
    """CREATE TABLE media_likes(
      username TEXT NOT NULL,
      media_key TEXT NOT NULL,
      media_type TEXT NOT NULL,
      root_id TEXT,
      rel TEXT,
      source TEXT NOT NULL,
      source_id TEXT,
      title TEXT,
      artist TEXT,
      album TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      liked INTEGER NOT NULL,
      updated_at REAL NOT NULL, user_id TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(username,media_key)
    )""",
    """CREATE TABLE media_metadata(root_id TEXT NOT NULL,rel TEXT NOT NULL,title TEXT NOT NULL DEFAULT '',artist TEXT NOT NULL DEFAULT '',album_artist TEXT NOT NULL DEFAULT '',album TEXT NOT NULL DEFAULT '',genre TEXT NOT NULL DEFAULT '',track TEXT NOT NULL DEFAULT '',duration REAL,tech TEXT NOT NULL DEFAULT '',codec TEXT NOT NULL DEFAULT '',bit_depth INTEGER,sample_rate INTEGER,bitrate INTEGER,size INTEGER NOT NULL DEFAULT 0,mtime_ns INTEGER NOT NULL DEFAULT 0,saved_at REAL NOT NULL,PRIMARY KEY(root_id,rel))""",
    """CREATE TABLE media_palettes (
      palette_key TEXT PRIMARY KEY, root_id TEXT NOT NULL DEFAULT '', rel TEXT NOT NULL DEFAULT '',
      source_kind TEXT NOT NULL DEFAULT '', source_identity TEXT NOT NULL DEFAULT '', color_count INTEGER NOT NULL,
      colors_blob BLOB NOT NULL, encoding_version INTEGER NOT NULL, compression TEXT NOT NULL DEFAULT 'raw',
      uncompressed_bytes INTEGER NOT NULL, saved_at REAL NOT NULL
    )""",
    """CREATE TABLE metadata_cache(abs_path TEXT PRIMARY KEY,size INTEGER NOT NULL DEFAULT 0,mtime_ns INTEGER NOT NULL DEFAULT 0,saved_at REAL NOT NULL,meta_json TEXT NOT NULL)""",
    """CREATE TABLE notification_deliveries(
      task_id TEXT NOT NULL,
      username TEXT NOT NULL,
      client_id TEXT NOT NULL,
      event TEXT NOT NULL,
      delivered_at REAL NOT NULL,
      status TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '',
      UNIQUE(task_id,username,client_id,event)
    )""",
    """CREATE TABLE passkey_challenges(id TEXT PRIMARY KEY,username TEXT NOT NULL DEFAULT '',action TEXT NOT NULL,challenge_json TEXT NOT NULL,created_at REAL NOT NULL,expires_at REAL NOT NULL, user_id TEXT NOT NULL DEFAULT '')""",
    """CREATE TABLE playback_state (
      user_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at REAL NOT NULL
    )""",
    """CREATE TABLE push_subscriptions(
      username TEXT NOT NULL,
      client_id TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      expiration_time REAL,
      created_at REAL NOT NULL,
      updated_at REAL NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0, user_id TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(username,client_id,endpoint)
    )""",
    """CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at REAL NOT NULL
    )""",
    """CREATE TABLE search_cache(cache_key TEXT PRIMARY KEY,source TEXT NOT NULL DEFAULT '',query TEXT NOT NULL DEFAULT '',extra_json TEXT NOT NULL DEFAULT '{}',saved_at REAL NOT NULL,expires_at REAL,payload_json TEXT NOT NULL, payload_blob BLOB, payload_codec TEXT NOT NULL DEFAULT 'raw', payload_uncompressed_bytes INTEGER NOT NULL DEFAULT 0)""",
    """CREATE TABLE search_history(id INTEGER PRIMARY KEY AUTOINCREMENT,query TEXT NOT NULL DEFAULT '',engine TEXT NOT NULL DEFAULT '',cache_key TEXT NOT NULL DEFAULT '',ts REAL NOT NULL, user_id TEXT NOT NULL DEFAULT '')""",
    """CREATE TABLE service_status (
      user_id TEXT NOT NULL DEFAULT '', service TEXT NOT NULL, saved INTEGER NOT NULL DEFAULT 0,
      keyring_ref TEXT NOT NULL DEFAULT '', provider_identity TEXT NOT NULL DEFAULT '', updated_at REAL NOT NULL,
      PRIMARY KEY(user_id, service)
    )""",
    """CREATE TABLE show_aliases(root_id TEXT NOT NULL,alias_key TEXT NOT NULL,show_key TEXT NOT NULL,updated_at REAL NOT NULL,PRIMARY KEY(root_id,alias_key))""",
    """CREATE TABLE task_files (
      task_id TEXT NOT NULL, file_id TEXT NOT NULL, remote_name TEXT NOT NULL DEFAULT '', local_path TEXT NOT NULL DEFAULT '',
      selected INTEGER NOT NULL DEFAULT 0, state_json TEXT NOT NULL DEFAULT '{}', updated_at REAL NOT NULL,
      PRIMARY KEY(task_id, file_id), FOREIGN KEY(task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
    )""",
    """CREATE TABLE tasks (
      task_id TEXT PRIMARY KEY, owner TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'debrid',
      title TEXT NOT NULL DEFAULT '', original_result_title TEXT NOT NULL DEFAULT '', task_dir TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT '', remote_task_id TEXT NOT NULL DEFAULT '', source_blob BLOB,
      source_codec TEXT NOT NULL DEFAULT 'raw', source_uncompressed_bytes INTEGER NOT NULL DEFAULT 0,
      state_json TEXT NOT NULL DEFAULT '{}', created_at REAL NOT NULL, updated_at REAL NOT NULL, version TEXT NOT NULL DEFAULT ''
    , origin_client_id TEXT NOT NULL DEFAULT '', owner_user_id TEXT NOT NULL DEFAULT '')""",
    """CREATE TABLE user_library_roots(
      user_id TEXT NOT NULL,
      root_id TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'metadata',
      source TEXT NOT NULL DEFAULT 'library',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at REAL NOT NULL,
      updated_at REAL NOT NULL,
      PRIMARY KEY(user_id,root_id)
    )""",
    """CREATE TABLE user_passkeys(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT NOT NULL,credential_id TEXT NOT NULL UNIQUE,public_key TEXT NOT NULL,sign_count INTEGER NOT NULL DEFAULT 0,transports TEXT NOT NULL DEFAULT '[]',aaguid TEXT NOT NULL DEFAULT '',device_label TEXT NOT NULL DEFAULT '',created_at REAL NOT NULL,last_used_at REAL,revoked_at REAL,user_verified_required INTEGER NOT NULL DEFAULT 0, user_id TEXT NOT NULL DEFAULT '')""",
    """CREATE TABLE users (
      user_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      created_at REAL NOT NULL, updated_at REAL NOT NULL
    , role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('owner','user')))""",
    """CREATE TABLE visualizer_analysis(analysis_key TEXT PRIMARY KEY,media_id TEXT NOT NULL DEFAULT '',root_id TEXT NOT NULL DEFAULT '',rel TEXT NOT NULL DEFAULT '',abs_path TEXT NOT NULL,size INTEGER NOT NULL DEFAULT 0,mtime_ns INTEGER NOT NULL DEFAULT 0,duration REAL,analysis_rate_hz INTEGER NOT NULL DEFAULT 30,band_count INTEGER NOT NULL DEFAULT 7,compression TEXT NOT NULL DEFAULT 'raw',decoder_settings_hash TEXT NOT NULL DEFAULT '',algorithm_version INTEGER NOT NULL DEFAULT 1,saved_at REAL NOT NULL,frame_count INTEGER NOT NULL DEFAULT 0,feature_blob BLOB NOT NULL,metadata_json TEXT NOT NULL DEFAULT '{}')""",
    """CREATE INDEX idx_auth_sessions_expiry ON auth_sessions(expires_unix)""",
    """CREATE INDEX idx_auth_sessions_user ON auth_sessions(user_id,expires_unix)""",
    """CREATE INDEX idx_library_items_abs_identity ON library_items(abs_path,size,mtime_ns)""",
    """CREATE INDEX idx_library_items_root_deleted ON library_items(root_id,deleted,kind)""",
    """CREATE INDEX idx_login_tokens_user ON login_tokens(user_id)""",
    """CREATE INDEX idx_media_files_abs_identity ON media_files(abs_path,size,mtime_ns)""",
    """CREATE INDEX idx_media_files_root_type ON media_files(root_id,media_type)""",
    """CREATE INDEX idx_media_likes_user_id_type_liked_updated ON media_likes(user_id,media_type,liked,updated_at)""",
    """CREATE INDEX idx_media_likes_user_type_liked_updated
      ON media_likes(username,media_type,liked,updated_at)""",
    """CREATE INDEX idx_media_palettes_media ON media_palettes(root_id, rel)""",
    """CREATE INDEX idx_notification_deliveries_user_task ON notification_deliveries(user_id,task_id)""",
    """CREATE INDEX idx_passkey_challenges_user_id ON passkey_challenges(user_id,expires_at)""",
    """CREATE INDEX idx_push_subscriptions_client
      ON push_subscriptions(username,client_id,revoked)""",
    """CREATE INDEX idx_push_subscriptions_user_client ON push_subscriptions(user_id,client_id,revoked)""",
    """CREATE INDEX idx_search_history_recent ON search_history(ts DESC)""",
    """CREATE INDEX idx_search_history_user_recent ON search_history(user_id,ts DESC)""",
    """CREATE INDEX idx_task_files_local_path ON task_files(local_path)""",
    """CREATE INDEX idx_tasks_dir ON tasks(task_dir)""",
    """CREATE INDEX idx_tasks_owner_user_id_updated ON tasks(owner_user_id,updated_at DESC)""",
    """CREATE INDEX idx_user_library_roots_root ON user_library_roots(root_id,user_id)""",
    """CREATE INDEX idx_user_library_roots_user_order ON user_library_roots(user_id,sort_order,root_id)""",
    """CREATE INDEX idx_user_passkeys_user_id ON user_passkeys(user_id,revoked_at)""",
    """CREATE INDEX idx_user_passkeys_username ON user_passkeys(username,revoked_at)""",
)


class UnsupportedDatabaseError(RuntimeError):
    """The database is older than the oldest schema this version can open."""


def check_supported(version: int) -> None:
    if version < BASELINE_VERSION:
        raise UnsupportedDatabaseError(
            f"This database has schema version {version}, but DebriPod needs {BASELINE_VERSION} or newer. "
            "It comes from a build before 1.0 and cannot be opened by this one."
        )


def _baseline(conn: sqlite3.Connection) -> None:
    for statement in _BASELINE_SCHEMA:
        conn.execute(statement)


MIGRATIONS: tuple[tuple[int, str, Callable[[sqlite3.Connection], None]], ...] = (
    (BASELINE_VERSION, "baseline", _baseline),
)


def migrate(conn: sqlite3.Connection) -> int:
    current = int(conn.execute("PRAGMA user_version").fetchone()[0])
    if current:
        check_supported(current)
    if current >= MIGRATIONS[-1][0]:
        return current
    backup: dict[str, object] | None = None
    if current > 0:
        backup = create_backup(conn, reason=f"before migration {current} to {MIGRATIONS[-1][0]}", automatic=True)
    for version, name, migration in MIGRATIONS:
        with conn:
            # Take the write lock first, so a second process starting now cannot run the same step.
            conn.execute("BEGIN IMMEDIATE")
            current = int(conn.execute("PRAGMA user_version").fetchone()[0])
            if version <= current:
                continue
            migration(conn)
            conn.execute(
                "INSERT OR REPLACE INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)",
                (version, name, time.time()),
            )
            conn.execute(f"PRAGMA user_version={version}")
        current = version
    if backup is not None:
        with conn:
            conn.execute(
                "INSERT OR REPLACE INTO database_backup_events(backup_path,automatic,reason,schema_version,bytes,created_at) VALUES(?,?,?,?,?,?)",
                (str(backup["path"]), 1, str(backup["reason"]), int(backup["schema_version"]), int(backup["bytes"]), float(backup["created_at"])),
            )
    return current
