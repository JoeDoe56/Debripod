from __future__ import annotations

from .data_dir import DataMoveError, prepare_data_dir


async def create_app():
    from .runtime import create_app as factory
    return await factory()


def main() -> None:
    # Importing the runtime opens the database, so the data has to be in place first.
    try:
        prepare_data_dir()
    except DataMoveError as exc:
        raise SystemExit(str(exc)) from exc
    from .runtime import main as run
    run()


if __name__ == "__main__":
    main()
