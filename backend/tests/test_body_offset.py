from app.fs import read_file
from app.schema import AppConfig, RootConfig


def _read(tmp_path, raw: str):
    (tmp_path / "a.md").write_text(raw, encoding="utf-8")
    return read_file("v://a.md", AppConfig(roots=[RootConfig(name="v", path=tmp_path)]))


def test_offset_maps_body_line_to_source_line(tmp_path):
    raw = "---\na: 1\nb: 2\n---\n\n\n# 제목\n\n찾는 줄\n\n"
    f = _read(tmp_path, raw)
    body_line = f.body.split("\n").index("찾는 줄") + 1
    assert raw.split("\n")[body_line + f.body_offset - 1] == "찾는 줄"


def test_offset_is_zero_without_frontmatter(tmp_path):
    assert _read(tmp_path, "# 제목\n\n글\n").body_offset == 0


def test_offset_counts_leading_blank_lines(tmp_path):
    assert _read(tmp_path, "\n\n# 제목\n").body_offset == 2
