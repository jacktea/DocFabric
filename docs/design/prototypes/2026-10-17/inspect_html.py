"""Read-only evidence text extractor; never executes exported HTML."""
from pathlib import Path
from html.parser import HTMLParser
import sys

class Visible(HTMLParser):
    def __init__(self):
        super().__init__()
        self.skip = 0
        self.parts = []
    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.skip += 1
        if not self.skip and tag in ('input', 'textarea'):
            a = dict(attrs)
            for key in ('placeholder', 'value', 'aria-label'):
                if a.get(key):
                    self.parts.append(f'[{key}: {a[key]}]')
    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self.skip = max(0, self.skip - 1)
    def handle_data(self, data):
        if not self.skip and data.strip():
            self.parts.append(data.strip())

for ident in sys.argv[1:]:
    p = Path(__file__).parent / (ident + '.html')
    if not p.exists():
        print(f'MISSING {ident}')
        continue
    v = Visible()
    v.feed(p.read_text())
    # Exclude shared chrome while retaining title and native page workspace.
    parts = v.parts
    idx = next((i for i, t in enumerate(parts) if t in ('logout', 'more_vert') and i > 30), -1)
    print('\nSCREEN ' + ident)
    print(' | '.join(parts[idx + 1:] if idx >= 0 else parts))
