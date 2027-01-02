from wc.intel import parse_feed


def test_feed_links_keep_only_http():
    xml = b"""<rss><channel>
      <item><title>Good</title><link>https://www.bbc.co.uk/sport/x</link></item>
      <item><title>Bad</title><link>javascript:alert(1)</link></item>
    </channel></rss>"""
    items = parse_feed(xml, "test", "high")
    assert [i["url"] for i in items] == ["https://www.bbc.co.uk/sport/x", ""]
