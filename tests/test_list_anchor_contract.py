from pathlib import Path


REPO = Path(__file__).resolve().parents[1]


def test_new_pages_start_at_the_top_and_back_restores_the_saved_place():
    source = (REPO / "debripod" / "static" / "js" / "list-view.js").read_text(encoding="utf-8")
    assert "function selectedRowViewportY()" in source
    assert "view.entryAnchorY = entryAnchorY" in source
    assert "appendPageAnchorSpacer(itemsLayer)" in source
    assert "state.pageAnchorOffset = 0;" in source
    assert "state.pageAnchorOffset = Math.max(0, requestedAnchorY" not in source
    assert "state.pageAnchorOffset = savedPosition.savedPageAnchorOffset" in source
    assert "!renderOptions.preserveEntryAnchor" in source
    assert "savedAnchorY" in source
    assert 'getElementById("libListSelectedGlass")' in source
    assert "restoreAnchorY" in source


def test_library_root_drops_the_general_selected_row_top_clearance():
    css = (REPO / "debripod" / "static" / "debripod.css").read_text(encoding="utf-8")
    source = (REPO / "debripod" / "static" / "js" / "list-view.js").read_text(encoding="utf-8")
    assert ".ipodList.dpLibraryRoot" in css
    assert "padding-top:var(--screenFrame)" in css
    assert 'state.current.kind === "roots"' in source
