from pathlib import Path


REPO = Path(__file__).resolve().parents[1]


def test_search_controls_end_with_one_results_summary_row():
    source = (REPO / "debripod" / "static" / "js" / "settings-ui.js").read_text(encoding="utf-8")
    unified = source[source.index("function libResultsToItems") : source.index("const q = state.libSearch.q")]
    assert unified.count('kind:"libsearch_results_summary"') == 1
    assert 'row_layout_key:"search-sources"' not in unified
    assert "search-status-fixed" not in unified
    assert unified.index('label:"Search history"') < unified.index('label:"Enter filters"')
    assert unified.index('label:"Enter filters"') < unified.index('label:"Clear"')
    assert unified.index('label:"Clear"') < unified.index('kind:"libsearch_results_summary"')


def test_search_history_does_not_render_the_redundant_engine_pill():
    source = (REPO / "debripod" / "static" / "js" / "settings-ui.js").read_text(encoding="utf-8")
    history = source[source.index("async function viewLibSearchHistory") : source.index("async function viewLibInfo")]
    assert "if(engine) pills.push(engine)" not in history
    assert "if(when) pills.push(String(when))" in history
