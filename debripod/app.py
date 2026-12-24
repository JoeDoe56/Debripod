from __future__ import annotations

from .storage.migrations import UnsupportedDatabaseError


async def create_app():
    from .runtime import create_app as factory
    return await factory()


def main() -> None:
    try:
        # Importing the runtime opens the database.
        from .runtime import main as run
        run()
    except UnsupportedDatabaseError as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
