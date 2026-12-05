import unittest
from fractions import Fraction
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree

from transfer_phase.viewer import DataTable, Timeline, TimelineEvent, View, render_viewer, topology_svg


class _Markup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))


class ViewerTests(unittest.TestCase):
    def test_report_keeps_user_text_literal_and_event_table_readable(self):
        label = '<img src="external" onerror="test()">'
        report = render_viewer((View(
            "connection", "A < B", "单站接续",
            (Timeline('时序 "示例"', (
                TimelineEvent(0, "S1", "A+", label),
                TimelineEvent(Fraction(3, 2), "S1", "B+", "结束步行"),
                TimelineEvent(10, "S1", "B+", "发车"),
            )),),
            (DataTable("等待", ("时刻", "数值"), ((10, 3),)),),
        ),))
        markup = _Markup()
        markup.feed(report)
        self.assertIn("A &lt; B", report)
        self.assertIn("&lt;img", report)
        self.assertEqual(sum(tag == "script" for tag, _ in markup.tags), 1)
        self.assertFalse(any(tag == "img" or "onerror" in attrs for tag, attrs in markup.tags))
        self.assertIn(("table", {"data-events": "", "data-unit": "分钟"}), markup.tags)
        self.assertIn(("tr", {"data-position": "0.15000000"}), markup.tags)
        self.assertIn(("th", {"scope": "row"}), markup.tags)

    def test_standalone_svgs_match_the_viewer_topologies(self):
        figures = Path(__file__).resolve().parent.parent / "docs" / "figures"
        namespace = {"svg": "http://www.w3.org/2000/svg"}
        for name in ("dispatch", "connection", "corridor", "choice", "chain"):
            with self.subTest(topology=name):
                diagram = topology_svg(name)
                self.assertEqual((figures / f"topology-{name}.svg").read_text(encoding="utf-8"), diagram)
                root = ElementTree.fromstring(diagram)
                title = root.find("svg:title", namespace)
                desc = root.find("svg:desc", namespace)
                self.assertEqual(root.attrib["aria-labelledby"].split(), [title.attrib["id"], desc.attrib["id"]])
                self.assertIn("A+", desc.text)
